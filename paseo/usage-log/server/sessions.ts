import { open, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CTX_EDGES, type SessionDay, type SessionRow } from "../shared/session-cost";
import { isInside } from "./core/system";
import { localDay as dayKey } from "./day";
import { paseoDir } from "./paths";

// Claude Code transcript(~/.claude/projects/<폴더>/<세션>.jsonl, 하위 에이전트는 <세션>/subagents/*.jsonl)를 읽어
// 세션마다 날짜별 비용·토큰·컨텍스트를 모은다. transcript 는 덧붙기만 하므로 파일마다 읽은 위치를 기억해 새 줄만 읽는다.
const PROJECTS = join(homedir(), ".claude", "projects");
// 보통 핑(「캐시 유지용」)과 마지막 핑(「캐시 유지가 이번이 마지막입니다」)을 함께 잡는 공통 앞부분.
const KEEPER = "[session-keeper] 캐시 유지";
// 이 간격보다 짧게 이어진 기록 사이만 작업 시간으로 친다.
const ACTIVE_GAP_MS = 5 * 60_000;
const OVER = 250_000;

// 토큰 종류별 단가 비율(입력 1 기준). cost-state 의 모델별 비용으로 Opus·Sonnet 단가를 역산하면 오차 없이 이 비율이다
// (출력은 thinking 포함, 2026-12 transcript 471·244건). 모델별 입력 단가는 cost-state 에서 배운다.
const W = { input: 1, output: 5, read: 0.05, write5m: 1.25, write1h: 2 };

type Usage = {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
};

type ModelUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationEphemeral5mInputTokens: number;
  cacheCreationEphemeral1hInputTokens: number;
  costUSD: number;
};

/** 날짜·모델 하나의 합. 비용은 「입력 토큰 환산 단위」로 모으고 내보낼 때 모델 단가를 곱한다. */
type Agg = { units: number; input: number; read: number; write: number; output: number; uInput: number; uRead: number; uWrite: number; uOutput: number; calls: number; overUnits: number; keeperUnits: number; ctxUnits: number[] };
/** 날짜 하나의 본 대화(하위 에이전트 제외) 값 */
type Main = { keeperTurns: number; activeMs: number; peak: number; ctxSum: number; mainCalls: number };

type FileState = {
  size: number;
  offset: number;
  seen: Set<string>;
  keeper: boolean;
  lastTs: number;
  first: number;
  last: number;
  title: string | null;
  cwd: string | null;
  compacts: { t: number; trigger: string; pre: number }[];
  aggs: Map<string, Agg>;
  mains: Map<string, Main>;
};

const files = new Map<string, FileState>();
/** message.id → 처음 센 파일. 포크·재개는 앞 대화를 같은 id·usage 로 새 파일에 복사하므로, 다른 파일이 이미 센 응답은 건너뛴다. */
const owner = new Map<string, string>();
/** 모델 → 입력 토큰 1개 값(USD) */
const prices = new Map<string, number>();

function fresh(): FileState {
  return { size: 0, offset: 0, seen: new Set(), keeper: false, lastTs: 0, first: 0, last: 0, title: null, cwd: null, compacts: [], aggs: new Map(), mains: new Map() };
}

function agg(s: FileState, day: string, model: string): Agg {
  const key = `${day}|${model}`;
  let a = s.aggs.get(key);
  if (!a) s.aggs.set(key, (a = { units: 0, input: 0, read: 0, write: 0, output: 0, uInput: 0, uRead: 0, uWrite: 0, uOutput: 0, calls: 0, overUnits: 0, keeperUnits: 0, ctxUnits: CTX_EDGES.map(() => 0) }));
  return a;
}

function main(s: FileState, day: string): Main {
  let m = s.mains.get(day);
  if (!m) s.mains.set(day, (m = { keeperTurns: 0, activeMs: 0, peak: 0, ctxSum: 0, mainCalls: 0 }));
  return m;
}

function bucket(ctx: number): number {
  let i = CTX_EDGES.length - 1;
  while (i > 0 && ctx < CTX_EDGES[i]) i--;
  return i;
}

function touch(s: FileState, t: number) {
  if (!Number.isFinite(t)) return;
  if (s.lastTs && t > s.lastTs && t - s.lastTs < ACTIVE_GAP_MS) main(s, dayKey(t)).activeMs += t - s.lastTs;
  if (t > s.lastTs) s.lastTs = t;
  if (!s.first || t < s.first) s.first = t;
  if (t > s.last) s.last = t;
}

function isPrompt(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const text = content.find((b) => b?.type === "text");
  return typeof text?.text === "string" ? text.text : null;
}

function line(s: FileState, raw: string, sub: boolean, path: string) {
  if (raw.includes('"type":"assistant"')) {
    const e = JSON.parse(raw);
    if (e.type !== "assistant") return;
    const m = e.message ?? {};
    const u: Usage | undefined = m.usage;
    const t = Date.parse(e.timestamp);
    if (!u || !m.id || s.seen.has(m.id) || !Number.isFinite(t)) return;
    s.seen.add(m.id);
    const first = owner.get(m.id);
    if (first && first !== path) return;
    owner.set(m.id, path);
    touch(s, t);
    const w5 = u.cache_creation ? (u.cache_creation.ephemeral_5m_input_tokens ?? 0) : (u.cache_creation_input_tokens ?? 0);
    const w1 = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    const input = u.input_tokens ?? 0;
    const read = u.cache_read_input_tokens ?? 0;
    const output = u.output_tokens ?? 0;
    const ctx = input + read + w5 + w1;
    if (ctx + output === 0) return;
    const units = input * W.input + output * W.output + read * W.read + w5 * W.write5m + w1 * W.write1h;
    const day = dayKey(t);
    const a = agg(s, day, String(m.model ?? "unknown"));
    a.units += units;
    a.input += input;
    a.read += read;
    a.write += w5 + w1;
    a.output += output;
    a.uInput += input * W.input;
    a.uRead += read * W.read;
    a.uWrite += w5 * W.write5m + w1 * W.write1h;
    a.uOutput += output * W.output;
    a.calls += 1;
    a.ctxUnits[bucket(ctx)] += units;
    if (ctx > OVER) a.overUnits += units;
    if (s.keeper) a.keeperUnits += units;
    if (!sub && !e.isSidechain) {
      const mm = main(s, day);
      mm.mainCalls += 1;
      mm.ctxSum += ctx;
      if (ctx > mm.peak) mm.peak = ctx;
    }
    return;
  }
  if (raw.includes('"compact_boundary"')) {
    const e = JSON.parse(raw);
    const t = Date.parse(e.timestamp);
    if (e.subtype === "compact_boundary" && Number.isFinite(t)) s.compacts.push({ t, trigger: String(e.compactMetadata?.trigger ?? "unknown"), pre: Number(e.compactMetadata?.preTokens ?? 0) });
    return;
  }
  if (raw.includes('"type":"cost-state"')) {
    const e = JSON.parse(raw);
    for (const [model, mu] of Object.entries((e.modelUsage ?? {}) as Record<string, ModelUsage>)) {
      const units = mu.inputTokens * W.input + mu.outputTokens * W.output + mu.cacheReadInputTokens * W.read + mu.cacheCreationEphemeral5mInputTokens * W.write5m + mu.cacheCreationEphemeral1hInputTokens * W.write1h;
      if (units > 100_000 && mu.costUSD > 0) prices.set(model, mu.costUSD / units);
    }
    return;
  }
  if (raw.includes('"type":"ai-title"')) {
    const e = JSON.parse(raw);
    if (typeof e.aiTitle === "string") s.title = e.aiTitle;
    return;
  }
  if (raw.includes('"type":"user"') && !raw.includes('"tool_result"')) {
    const e = JSON.parse(raw);
    if (e.type !== "user" || e.isMeta || e.isCompactSummary || e.isSidechain) return;
    const text = isPrompt(e.message?.content);
    if (text === null) return;
    const t = Date.parse(e.timestamp);
    if (!s.cwd && typeof e.cwd === "string") s.cwd = e.cwd;
    touch(s, t);
    s.keeper = text.startsWith(KEEPER);
    if (s.keeper && Number.isFinite(t)) main(s, dayKey(t)).keeperTurns += 1;
  }
}

const CHUNK = 4 * 1024 * 1024;

/** 파일의 새 줄만 읽어 상태에 더한다. 줄어든 파일(다시 쓴 파일)은 처음부터 읽는다. */
async function update(path: string, size: number, sub: boolean): Promise<FileState> {
  let s = files.get(path);
  if (!s || size < s.size) files.set(path, (s = fresh()));
  if (size === s.size) return s;
  const fh = await open(path, "r");
  try {
    let pos = s.offset;
    let rest = Buffer.alloc(0);
    while (pos < size) {
      const buf = Buffer.alloc(Math.min(CHUNK, size - pos));
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (bytesRead === 0) break;
      pos += bytesRead;
      const data = rest.length ? Buffer.concat([rest, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
      const end = data.lastIndexOf(10);
      if (end < 0) {
        rest = Buffer.from(data);
        continue;
      }
      for (const raw of data.subarray(0, end).toString("utf8").split("\n")) {
        if (!raw) continue;
        try {
          line(s, raw, sub, path);
        } catch {
          // 쓰는 중이던 줄이나 깨진 줄은 건너뛴다.
        }
      }
      rest = Buffer.from(data.subarray(end + 1));
    }
    // 끝나지 않은 마지막 줄은 다음에 다시 읽는다.
    s.offset = pos - rest.length;
    s.size = s.offset;
  } finally {
    await fh.close();
  }
  return s;
}

type AgentInfo = { agentId: string; title: string; kind: SessionRow["kind"]; workspaceId: string | null };

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function paseoIndex() {
  const agents = new Map<string, AgentInfo>();
  // 세션·워크스페이스 기록은 데몬 저장소(Paseo 0.23 부터 PASEO_HOME/paseo.db)에서 읽기 전용으로 읽는다.
  const db = new DatabaseSync(join(paseoDir, "paseo.db"), { readOnly: true });
  let workspaces: { workspaceId: string; projectId: string }[];
  try {
    const rows = db
      .prepare(
        `SELECT id, title, workspace_id AS workspaceId, json_extract(record_json, '$.persistence.sessionId') AS sid,
                json_extract(record_json, '$.labels."paseo.schedule-id"') AS schedule, json_extract(record_json, '$.labels."paseo.parent-agent-id"') AS parent
         FROM agents`,
      )
      .all() as { id: string; title: string | null; workspaceId: string | null; sid: string | null; schedule: string | null; parent: string | null }[];
    for (const a of rows) {
      if (typeof a.sid !== "string") continue;
      agents.set(a.sid, { agentId: a.id, title: a.title ?? "", kind: a.schedule ? "auto" : a.parent ? "child" : "top", workspaceId: a.workspaceId });
    }
    workspaces = db.prepare("SELECT workspace_id AS workspaceId, project_id AS projectId FROM workspaces").all() as typeof workspaces;
  } finally {
    db.close();
  }
  const projects = await readJson<{ projectId: string; rootPath: string; displayName: string; customName: string | null }[]>(join(paseoDir, "projects", "projects.json"), []);
  const projectName = new Map(projects.map((p) => [p.projectId, p.customName || p.displayName]));
  const workspaceProject = new Map(workspaces.map((w) => [w.workspaceId, projectName.get(w.projectId)]));
  // 긴 경로부터 맞춰 보아 레포 안 워크트리(<레포>/.claude/worktrees/…)도 그 레포로 묶는다.
  const roots = projects.map((p) => ({ root: p.rootPath, name: p.customName || p.displayName })).sort((a, b) => b.root.length - a.root.length);
  const projectOfCwd = (cwd: string | null) => {
    if (!cwd) return "알 수 없음";
    const hit = roots.find((r) => isInside(cwd, r.root));
    return hit ? hit.name : basename(cwd);
  };
  return { agents, workspaceProject, projectOfCwd };
}

async function listFiles(from: number): Promise<{ path: string; size: number; parent: string; sub: boolean }[]> {
  const out: { path: string; size: number; parent: string; sub: boolean; born: number }[] = [];
  for (const dir of await readdir(PROJECTS).catch(() => [] as string[])) {
    const base = join(PROJECTS, dir);
    for (const name of await readdir(base).catch(() => [] as string[])) {
      if (!name.endsWith(".jsonl")) continue;
      const path = join(base, name);
      const st = await stat(path).catch(() => null);
      if (!st || st.mtimeMs < from) continue;
      const sid = name.slice(0, -6);
      out.push({ path, size: st.size, parent: sid, sub: false, born: st.birthtimeMs });
      const subDir = join(base, sid, "subagents");
      for (const subName of await readdir(subDir).catch(() => [] as string[])) {
        if (!subName.endsWith(".jsonl")) continue;
        const subPath = join(subDir, subName);
        const subSt = await stat(subPath).catch(() => null);
        if (subSt && subSt.mtimeMs >= from) out.push({ path: subPath, size: subSt.size, parent: sid, sub: true, born: subSt.birthtimeMs });
      }
    }
  }
  // 원래 대화(먼저 만든 파일)가 응답을 먼저 차지하게 만든 순서로 읽는다.
  return out.sort((a, b) => a.born - b.born);
}

function emptyDay(): SessionDay {
  return { cost: 0, tokens: { input: 0, read: 0, write: 0, output: 0 }, costByType: { input: 0, read: 0, write: 0, output: 0 }, calls: 0, over250Cost: 0, keeperCost: 0, keeperTurns: 0, activeMs: 0, peak: 0, ctxSum: 0, mainCalls: 0, ctxCost: CTX_EDGES.map(() => 0) };
}

/** 오늘까지 n일의 날짜, 오래된 것부터 */
function rangeDays(n: number): string[] {
  const now = new Date();
  return Array.from({ length: n }, (_, i) => dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (n - 1 - i)).getTime()));
}

let running: Promise<unknown> = Promise.resolve();

export function sessionStats(days: number) {
  // 같은 파일 상태를 두 요청이 함께 고치지 않게 한 줄로 세운다.
  const job = running.then(() => collect(days));
  running = job.catch(() => undefined);
  return job;
}

async function collect(nDays: number) {
  const dayList = rangeDays(nDays);
  const from = new Date(`${dayList[0]}T00:00:00`).getTime();
  const inRange = new Set(dayList);
  const list = await listFiles(from);
  const states: { parent: string; sub: boolean; s: FileState }[] = [];
  for (const f of list) states.push({ parent: f.parent, sub: f.sub, s: await update(f.path, f.size, f.sub) });
  const { agents, workspaceProject, projectOfCwd } = await paseoIndex();
  const unpriced = new Set<string>();
  const rows = new Map<string, SessionRow>();
  for (const { parent, sub, s } of states) {
    let row = rows.get(parent);
    if (!row) {
      const a = agents.get(parent);
      row = {
        id: parent,
        agentId: a?.agentId ?? null,
        title: a?.title || s.title || "(제목 없음)",
        project: (a?.workspaceId && workspaceProject.get(a.workspaceId)) || projectOfCwd(s.cwd),
        kind: a?.kind ?? "outside",
        start: 0,
        end: 0,
        compacts: [],
        byDay: {},
        byModel: {},
      };
      rows.set(parent, row);
    }
    if (!sub) {
      if (!row.title || row.title === "(제목 없음)") row.title = s.title ?? row.title;
      row.compacts.push(...s.compacts.filter((c) => c.t >= from));
    }
    for (const [key, a] of s.aggs) {
      const [day, model] = key.split("|");
      if (!inRange.has(day)) continue;
      // 단가를 모르는 모델은 토큰만 세고 비용은 0 으로 둔다(화면에 따로 알린다).
      const price = prices.get(model) ?? 0;
      if (!prices.has(model)) unpriced.add(model);
      const d = (row.byDay[day] ??= emptyDay());
      d.cost += a.units * price;
      d.tokens.input += a.input;
      d.tokens.read += a.read;
      d.tokens.write += a.write;
      d.tokens.output += a.output;
      d.costByType.input += a.uInput * price;
      d.costByType.read += a.uRead * price;
      d.costByType.write += a.uWrite * price;
      d.costByType.output += a.uOutput * price;
      d.calls += a.calls;
      d.over250Cost += a.overUnits * price;
      d.keeperCost += a.keeperUnits * price;
      a.ctxUnits.forEach((u, i) => (d.ctxCost[i] += u * price));
      row.byModel[model] = (row.byModel[model] ?? 0) + a.units * price;
    }
    if (sub) continue;
    for (const [day, m] of s.mains) {
      if (!inRange.has(day)) continue;
      const d = (row.byDay[day] ??= emptyDay());
      d.keeperTurns += m.keeperTurns;
      d.activeMs += m.activeMs;
      d.ctxSum += m.ctxSum;
      d.mainCalls += m.mainCalls;
      if (m.peak > d.peak) d.peak = m.peak;
    }
    const first = Math.max(s.first, from);
    if (s.last >= from) {
      row.start = row.start ? Math.min(row.start, first) : first;
      row.end = Math.max(row.end, s.last);
    }
  }
  const sessions = [...rows.values()].filter((r) => Object.values(r.byDay).some((d) => d.calls > 0));
  sessions.sort((a, b) => b.end - a.end);
  // 단가를 모르는 모델이라도 실제 토큰이 없는 것(<synthetic> 등)은 알리지 않는다.
  return { days: dayList, sessions, unpriced: [...unpriced].filter((m) => !m.startsWith("<")) };
}
