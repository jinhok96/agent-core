import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { Tokens, UsageStats } from "../shared/contracts";
import { claudeFirstDay, claudeTokens } from "./claude-tokens";
import { SETTINGS } from "./core/config";
import { localDay } from "./day";
import { eventsDir } from "./paths";

/*
 * 사용 기록(YYYY-MM-DD.jsonl)을 사용 통계 화면용으로 집계한다.
 * 파일마다 필요한 값만 뽑아 크기·수정 시각으로 메모리에 캐시하고, 기간이 바뀌면 뽑아 둔 값만 다시 합친다.
 */

const ACTIVITY_MIN = 0.5;

/** 프로필의 플러그인·확장 화면 이름은 설정(screenTitles)으로 받는다. */
const settings = z.object({ screenTitles: z.record(z.string(), z.string()).default({}) }).parse(SETTINGS);

/** 플러그인 화면 경로(`plugin/<플러그인>/surface/<화면>`)의 이름. 없는 화면은 `플러그인/화면` 으로 보인다. */
const SCREEN_TITLES: Record<string, string> = {
  "dispatch-board/work": "작업 보드",
  "dispatch-board/automations": "자동 작업",
  "dispatch-board/routines": "루틴 보드",
  "dispatch-board/projects": "프로젝트",
  "dispatch-board/deploy": "배포 상태",
  "dispatch-board/usage-review": "Paseo 사용 리뷰",
  "notes/notes": "메모장",
  "secret-manager/secrets": "시크릿",
  "usage-log/stats": "사용 통계",
};

function screenOf(path: unknown): string {
  if (typeof path !== "string") return "기타";
  const p = path.split("?")[0].split("/");
  if (p[1] === "h" && p[3] === "workspace") return "워크스페이스";
  if (p[1] === "h" && p[3] === "plugin") return settings.screenTitles[`${p[4]}/${p[6]}`] ?? SCREEN_TITLES[`${p[4]}/${p[6]}`] ?? `${p[4]}/${p[6]}`;
  if (p[1] === "new") return "새 워크스페이스";
  if (p[1] === "settings") return "설정";
  return "기타";
}

const LIMIT = /hit your .*limit/i;

/** 같은 꼴 오류를 한 줄로 묶는다(초기화 시각·id·숫자를 지운다). */
function errorKey(message: string): string {
  return message
    .split(" · ")[0]
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "…")
    .replace(/\d{3,}/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

type Agent = { id: string; t: number };
type FileRows = {
  day: string;
  active: Map<string, number>;
  visits: Map<string, number>;
  errors: { app: number; console: number; turnLimit: number; turnOther: number; longtask: number };
  messages: { source: string; key: string; t: number }[];
  creates: (Agent & { sub: boolean })[];
  ends: Agent[];
  turnStarts: Agent[];
  turnEnds: Agent[];
  rate: UsageStats["claude"]["rate"];
};

const files = new Map<string, { size: number; mtimeMs: number; rows: FileRows }>();

const inc = (m: Map<string, number>, k: string, by = 1) => m.set(k, (m.get(k) ?? 0) + by);

function extract(day: string, text: string): FileRows {
  const rows: FileRows = {
    day,
    active: new Map(),
    visits: new Map(),
    errors: { app: 0, console: 0, turnLimit: 0, turnOther: 0, longtask: 0 },
    messages: [],
    creates: [],
    ends: [],
    turnStarts: [],
    turnEnds: [],
    rate: [],
  };
  for (const line of text.split("\n")) {
    if (!line) continue;
    let e: Record<string, any>;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const t = e.t as number;
    switch (e.type) {
      case "activity":
        inc(rows.active, screenOf(e.path), ACTIVITY_MIN);
        break;
      case "route": {
        const to = screenOf(e.path);
        if (!e.from || screenOf(e.from) !== to) inc(rows.visits, to);
        break;
      }
      case "error":
        rows.errors.app++;
        if (typeof e.message === "string") rows.messages.push({ source: "앱 JS 오류", key: errorKey(e.message), t });
        break;
      case "error.rejection":
        rows.errors.app++;
        if (typeof e.message === "string") rows.messages.push({ source: "처리 안 된 rejection", key: errorKey(e.message), t });
        break;
      case "error.console":
        rows.errors.console++;
        if (typeof e.message === "string") rows.messages.push({ source: "console.error", key: errorKey(e.message), t });
        break;
      case "longtask":
        rows.errors.longtask++;
        break;
      case "agent.create":
        rows.creates.push({ id: e.agentId, t, sub: Boolean(e.parentAgentId) });
        break;
      case "agent.close":
      case "agent.archive":
        rows.ends.push({ id: e.agentId, t });
        break;
      case "agent.turn.start":
        rows.turnStarts.push({ id: e.turnId, t });
        break;
      case "agent.turn.end": {
        rows.turnEnds.push({ id: e.turnId, t });
        if (e.outcome !== "failed") break;
        const message = String(e.error?.message ?? e.error?.code ?? "알 수 없음");
        if (LIMIT.test(message)) rows.errors.turnLimit++;
        else rows.errors.turnOther++;
        rows.messages.push({ source: "턴 실패", key: errorKey(message), t });
        break;
      }
      case "claude.usage":
        rows.rate.push({ t, fiveHour: e.fiveHour ?? null, weekly: e.weekly ?? null });
        break;
    }
  }
  return rows;
}

async function logFiles(): Promise<string[]> {
  try {
    return (await readdir(eventsDir)).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort();
  } catch {
    return [];
  }
}

async function rowsOf(name: string): Promise<FileRows> {
  const path = join(eventsDir, name);
  const s = await stat(path);
  const hit = files.get(name);
  if (hit && hit.size === s.size && hit.mtimeMs === s.mtimeMs) return hit.rows;
  const rows = extract(name.slice(0, 10), await readFile(path, "utf8"));
  files.set(name, { size: s.size, mtimeMs: s.mtimeMs, rows });
  return rows;
}

function dayRange(from: string, to: string): string[] {
  const out: string[] = [];
  const [y, m, d] = from.split("-").map(Number);
  for (let date = new Date(y, m - 1, d); localDay(date.getTime()) <= to; date.setDate(date.getDate() + 1)) out.push(localDay(date.getTime()));
  return out;
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

function bucketOf<T extends { max: number }>(buckets: T[], value: number): T {
  return buckets.find((b) => value < b.max) ?? buckets[buckets.length - 1];
}

const MIN = 60_000;
const SESSION_BUCKETS = [
  { bucket: "5분 미만", max: 5 * MIN },
  { bucket: "5–30분", max: 30 * MIN },
  { bucket: "30분–2시간", max: 120 * MIN },
  { bucket: "2–8시간", max: 480 * MIN },
  { bucket: "8–24시간", max: 1440 * MIN },
  { bucket: "1–3일", max: 4320 * MIN },
  { bucket: "3일 이상", max: Infinity },
];
const TURN_BUCKETS = [
  { bucket: "10초 미만", max: 10_000 },
  { bucket: "10–30초", max: 30_000 },
  { bucket: "30초–1분", max: MIN },
  { bucket: "1–3분", max: 3 * MIN },
  { bucket: "3–10분", max: 10 * MIN },
  { bucket: "10–30분", max: 30 * MIN },
  { bucket: "30분 이상", max: Infinity },
];

export async function buildStats(days: number): Promise<UsageStats> {
  const today = localDay(Date.now());
  const names = await logFiles();
  const logFrom = names[0]?.slice(0, 10) ?? null;
  let from: string;
  if (days > 0) {
    const d = new Date();
    d.setDate(d.getDate() - (days - 1));
    from = localDay(d.getTime());
  } else {
    const claudeFrom = await claudeFirstDay();
    from = [logFrom, claudeFrom, today].filter((v): v is string => Boolean(v)).sort()[0];
  }
  const dayList = dayRange(from, today);
  const index = new Map(dayList.map((d, i) => [d, i]));
  // 범위 직전 날 파일도 읽어 자정을 넘긴 턴·세션의 시작을 찾는다.
  const all = await Promise.all(names.filter((n) => n.slice(0, 10) >= localDay(new Date(from).getTime() - 1440 * MIN)).map(rowsOf));
  const inRange = all.filter((r) => index.has(r.day));

  const active = new Map<string, number>();
  const visits = new Map<string, number>();
  for (const r of inRange) {
    for (const [k, v] of r.active) inc(active, k, v);
    for (const [k, v] of r.visits) inc(visits, k, v);
  }
  const screens = [...new Set([...active.keys(), ...visits.keys()])]
    .map((label) => ({ label, activeMin: active.get(label) ?? 0, visits: visits.get(label) ?? 0 }))
    .sort((a, b) => b.activeMin - a.activeMin || b.visits - a.visits);

  const daily = dayList.map(() => ({ app: 0, console: 0, turnLimit: 0, turnOther: 0, longtask: 0 }));
  const grouped = new Map<string, { source: string; message: string; count: number; last: number }>();
  for (const r of inRange) {
    const d = daily[index.get(r.day)!];
    for (const k of Object.keys(d) as (keyof typeof d)[]) d[k] += r.errors[k];
    for (const m of r.messages) {
      const g = grouped.get(`${m.source}\n${m.key}`) ?? { source: m.source, message: m.key, count: 0, last: 0 };
      g.count++;
      g.last = Math.max(g.last, m.t);
      grouped.set(`${m.source}\n${m.key}`, g);
    }
  }
  const top = [...grouped.values()].sort((a, b) => b.count - a.count || b.last - a.last).slice(0, 12);

  const sessionDaily = dayList.map(() => ({ top: 0, sub: 0, turns: 0 }));
  const ended = new Map<string, number>();
  const turnStart = new Map<string, number>();
  for (const r of all) {
    for (const e of r.ends) if (!ended.has(e.id)) ended.set(e.id, e.t);
    for (const s of r.turnStarts) turnStart.set(s.id, s.t);
  }
  const length = SESSION_BUCKETS.map((b) => ({ ...b, top: 0, sub: 0 }));
  const lengths: number[] = [];
  let open = 0;
  const turnLength = TURN_BUCKETS.map((b) => ({ ...b, count: 0 }));
  const turnMs: number[] = [];
  for (const r of inRange) {
    const d = sessionDaily[index.get(r.day)!];
    d.turns += r.turnStarts.length;
    for (const c of r.creates) {
      if (c.sub) d.sub++;
      else d.top++;
      const end = ended.get(c.id);
      if (end === undefined || end < c.t) {
        open++;
        continue;
      }
      lengths.push(end - c.t);
      bucketOf(length, end - c.t)[c.sub ? "sub" : "top"]++;
    }
    for (const e of r.turnEnds) {
      const start = turnStart.get(e.id);
      if (start === undefined || e.t < start) continue;
      turnMs.push(e.t - start);
      bucketOf(turnLength, e.t - start).count++;
    }
  }
  lengths.sort((a, b) => a - b);
  turnMs.sort((a, b) => a - b);
  const median = percentile(lengths, 0.5);
  const turnMedian = percentile(turnMs, 0.5);
  const turnP90 = percentile(turnMs, 0.9);

  const tokens = await claudeTokens(from, today);
  const totals = new Map<string, number>();
  for (const byModel of Object.values(tokens)) for (const [model, t] of Object.entries(byModel)) inc(totals, model, t.input + t.cacheWrite + t.output);
  const models = [...totals.keys()].sort((a, b) => totals.get(b)! - totals.get(a)!);
  const claudeDaily = dayList.map((day) => {
    const out: Record<string, Tokens> = {};
    for (const [model, t] of Object.entries(tokens[day] ?? {})) out[model] = { input: t.input, cacheWrite: t.cacheWrite, cacheRead: t.cacheRead, output: t.output };
    return out;
  });

  return {
    days: dayList,
    logFrom,
    logDir: eventsDir.replace(homedir(), "~"),
    screens,
    errors: { daily, top },
    sessions: {
      daily: sessionDaily,
      length: length.map(({ bucket, top, sub }) => ({ bucket, top, sub })),
      open,
      medianMin: median === null ? null : Math.round(median / MIN),
      turnLength: turnLength.map(({ bucket, count }) => ({ bucket, count })),
      turnMedianSec: turnMedian === null ? null : Math.round(turnMedian / 1000),
      turnP90Sec: turnP90 === null ? null : Math.round(turnP90 / 1000),
    },
    claude: { models, daily: claudeDaily, rate: inRange.flatMap((r) => r.rate) },
  };
}
