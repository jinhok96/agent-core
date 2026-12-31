import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PaseoApi } from "./paseo-api";
import { RUNNING_SUBAGENTS_KEY } from "../shared/contracts";
import { claudeSessionId } from "./agent-store";
import { listAllAgents } from "./list-all";

/*
 * Claude 세션이 백그라운드로 띄운 서브에이전트(Agent 도구) 수를 세션 metadata 에 적는다.
 * Paseo 는 이 수를 backgroundWork·waitingOn 에서 빼고 플러그인에도 주지 않아, 턴이 끝난 세션이 서브에이전트를 기다려도
 * 사이드바가 「대기」로 보였다. transcript 의 <세션>/subagents/*.meta.json 은 서브에이전트가 끝나면 finished 가 붙는다.
 * 서브에이전트가 끝나면 상위 세션이 알림을 받아 턴을 다시 돌리므로, 턴이 끝날 때마다 다시 센다.
 */

const CLAUDE_PROJECTS = join(homedir(), ".claude", "projects");
/** 이 시간 넘게 기록이 없는 서브에이전트는 죽은 것으로 본다(끝 표시 없이 프로세스째 꺼진 경우). */
const STALE_MS = 30 * 60_000;

interface AgentLike {
  id: string;
  status?: string;
  provider?: string;
  background?: boolean;
  metadata?: Record<string, unknown> | null;
}

/** 쓰는 도중의 파일처럼 깨진 JSON 은 null(그 파일만 건너뛰고 다음 이벤트 때 다시 읽는다). */
function parseJson<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export interface RunningSubagent {
  id: string;
  title: string;
  toolUseId: string | null;
  background: boolean;
  /** 대화 기록 파일. */
  path: string;
  /** 이때까지 기록이 없으면 죽은 것으로 본다. */
  staleAt: number;
}

/** <세션>/subagents 폴더에서 돌고 있는 서브에이전트. 폴더가 없으면 null. */
export async function runningIn(dir: string, now: number): Promise<RunningSubagent[] | null> {
  const names = await readdir(dir).catch(() => null);
  if (!names) return null;
  const found: RunningSubagent[] = [];
  for (const name of names) {
    if (!name.endsWith(".meta.json")) continue;
    const meta = parseJson<{ requestShape?: string; finished?: boolean; description?: string; agentType?: string; toolUseId?: string }>(await readFile(join(dir, name), "utf8").catch(() => "{}"));
    if (!meta?.requestShape || meta.finished) continue;
    const path = join(dir, name.replace(/\.meta\.json$/, ".jsonl"));
    // 막 띄운 서브에이전트는 기록 파일이 아직 없을 수 있어 meta 파일 시각과 견준다.
    const times = await Promise.all([join(dir, name), path].map((file) => stat(file).then((s) => s.mtimeMs, () => 0)));
    const staleAt = Math.max(...times) + STALE_MS;
    if (staleAt <= now) continue;
    // 설명 앞의 「[code-reviewer] 」 는 종류 표시라 뗀다.
    const title = meta.description?.replace(/^\[[^\]]*\]\s*/, "").trim() || meta.agentType || "서브에이전트";
    found.push({ id: name.slice(0, -".meta.json".length), title, toolUseId: meta.toolUseId ?? null, background: meta.requestShape === "background", path, staleAt });
  }
  return found;
}

/** 돌고 있는 백그라운드 서브에이전트 수와, 그중 가장 먼저 오래된 것으로 넘어갈 시각. */
async function countRunning(agentId: string, now: number): Promise<{ count: number; staleAt: number | null }> {
  const sid = claudeSessionId(agentId);
  if (!sid) return { count: 0, staleAt: null };
  for (const project of await readdir(CLAUDE_PROJECTS).catch(() => [] as string[])) {
    const found = (await runningIn(join(CLAUDE_PROJECTS, project, sid, "subagents"), now))?.filter((s) => s.background);
    if (found) return { count: found.length, staleAt: found.length ? Math.min(...found.map((s) => s.staleAt)) : null };
  }
  return { count: 0, staleAt: null };
}

/** 세션 업데이트를 받아 턴이 끝난 Claude 세션의 서브에이전트 수를 metadata 에 맞춘다. 끝내는 함수를 돌려준다. */
export function watchSubagents(paseo: PaseoApi): () => void {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const busy = new Set<string>();
  // 세는 동안 들어온 최신 상태(예: closed 전이). 끝나면 그것으로 한 번 더 센다.
  const again = new Map<string, AgentLike>();
  // 마지막으로 쓴 수. 이벤트가 들고 온 metadata 는 세는 동안 쓴 값보다 옛것일 수 있다.
  const written = new Map<string, number>();
  let stopped = false;
  const recount = async (agent: AgentLike) => {
    if (busy.has(agent.id)) return void again.set(agent.id, agent);
    busy.add(agent.id);
    try {
      const before = written.get(agent.id) ?? (agent.metadata?.[RUNNING_SUBAGENTS_KEY] as number | undefined) ?? 0;
      // 세션이 닫혔으면(Paseo 재시작 등) 프로세스와 함께 서브에이전트도 끝났다.
      const { count, staleAt } =
        agent.status === "closed" ? { count: 0, staleAt: null } : await countRunning(agent.id, Date.now());
      if (stopped) return;
      if (count !== before) await paseo.agents.ref(agent.id).setMetadata({ [RUNNING_SUBAGENTS_KEY]: count || null }).then(() => written.set(agent.id, count), () => undefined);
      clearTimeout(timers.get(agent.id));
      timers.delete(agent.id);
      if (staleAt !== null) {
        timers.set(agent.id, setTimeout(() => {
          timers.delete(agent.id);
          void paseo.agents.ref(agent.id).refresh().then((a) => a && check(a as unknown as AgentLike)).catch(() => undefined);
        }, staleAt - Date.now()));
      }
    } catch {
      // 파일 읽기·메타데이터 쓰기 실패는 다음 이벤트나 stale 타이머 때 다시 센다.
    } finally {
      busy.delete(agent.id);
      const next = again.get(agent.id);
      again.delete(agent.id);
      if (next && !stopped) void recount(next);
    }
  };
  const check = (agent: AgentLike) => {
    if (agent.background || !agent.provider?.startsWith("claude")) return;
    const marked = Boolean(agent.metadata?.[RUNNING_SUBAGENTS_KEY]);
    // 턴 중에는 아이콘이 「진행 중」이라 세지 않는다. 턴이 끝났을 때 세고, 끝난 뒤 남은 표시는 바뀔 때마다 다시 본다.
    if (agent.status === "running" || agent.status === "initializing") return;
    if (agent.status === "closed" && !marked) return;
    void recount(agent);
  };
  const lastStatus = new Map<string, string | undefined>();
  const off = paseo.agents.subscribe((update) => {
    if (update.kind === "remove") {
      clearTimeout(timers.get(update.agentId));
      timers.delete(update.agentId);
      lastStatus.delete(update.agentId);
      written.delete(update.agentId);
      return;
    }
    if (update.kind !== "upsert") return;
    const agent = update.agent as unknown as AgentLike;
    const previous = lastStatus.get(agent.id);
    lastStatus.set(agent.id, agent.status);
    if (previous !== agent.status) check(agent);
  });
  // 플러그인이 다시 올라온 직후에는 업데이트가 오지 않은 세션도 한 번 맞춘다.
  void listAllAgents(paseo).then(({ entries }) => {
    for (const { agent } of entries) {
      const a = agent as unknown as AgentLike;
      if (!lastStatus.has(a.id)) lastStatus.set(a.id, a.status);
      check(a);
    }
  }).catch(() => undefined);
  return () => {
    stopped = true;
    off();
    for (const timer of timers.values()) clearTimeout(timer);
  };
}
