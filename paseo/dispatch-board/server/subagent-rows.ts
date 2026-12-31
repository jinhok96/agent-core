import { watch, type FSWatcher } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { PaseoApi } from "./paseo-api";
import type { Subagent } from "../shared/activity";
import { findTranscript, readTail } from "./activity";
import { claudeSessionId } from "./agent-store";
import { WINDOWS } from "./core/system";
import { notifyChange } from "./file-changes";
import { listAllAgents } from "./list-all";
import { runningIn } from "./subagents";

/*
 * 도는 서브에이전트(Agent 도구)의 이름과 하는 일. 사이드바가 상위 세션 줄 아래에 보인다.
 * Paseo 는 서브에이전트를 플러그인에 주지 않아, Claude 가 쓰는 <세션>/subagents/ 의 파일이 바뀔 때마다 읽는다.
 */

const CLAUDE_PROJECTS = join(homedir(), ".claude", "projects");
/** 하는 일은 모아 읽고(activity.ts 와 같은 간격), 시작과 끝은 곧바로 보인다. */
const READ_MS = 4_000;
const SOON_MS = 300;

interface Row extends Subagent {
  path: string;
  offset: number | null;
}

interface AgentLike {
  id: string;
  status?: string;
  provider?: string;
}

const rows = new Map<string, Row[]>();

export function getSubagents(): Record<string, Subagent[]> {
  return Object.fromEntries([...rows].map(([parent, list]) => [parent, list.map(({ id, title, toolUseId, text, since }) => ({ id, title, toolUseId, text, since }))]));
}

/** 서브에이전트 기록을 지켜본다. 끝내는 함수를 돌려준다. */
export function watchSubagentRows(paseo: PaseoApi): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timerAt = 0;
  let flushing = false;
  let staleTimer: ReturnType<typeof setTimeout> | null = null;
  const statuses = new Map<string, string | undefined>();
  /** Claude 세션 id → Paseo 세션 id. */
  const owners = new Map<string, string>();
  /** 상위 세션 → 서브에이전트 폴더와 그중 가장 먼저 오래된 것으로 넘어갈 시각. */
  const dirs = new Map<string, { dir: string; staleAt: number | null }>();
  /** 다시 읽을 폴더. */
  const dirty = new Set<string>();

  const schedule = (ms: number) => {
    const at = Date.now() + ms;
    if (stopped || (timer && timerAt <= at)) return;
    if (timer) clearTimeout(timer);
    timerAt = at;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, ms);
  };
  const ownerOf = (sid: string): string | null => {
    const known = owners.get(sid);
    if (known) return known;
    // 새 세션은 Claude 세션 id 가 늦게 저장되므로, 모르는 id 가 오면 도는 세션을 다시 본다.
    for (const [id, status] of statuses) {
      if (status !== "running") continue;
      const own = claudeSessionId(id);
      if (own) owners.set(own, id);
    }
    return owners.get(sid) ?? null;
  };
  const refresh = async (dir: string): Promise<boolean> => {
    const parent = ownerOf(basename(dirname(dir)));
    if (!parent) return false;
    const status = statuses.get(parent);
    const found = status === undefined || status === "closed" ? [] : ((await runningIn(dir, Date.now())) ?? []);
    // 상위 턴이 멈췄으면 그 턴이 기다리던 서브에이전트도 끝났다(중단하면 끝 표시가 남지 않는다).
    const live = found.filter((s) => s.background || status === "running");
    const before = rows.get(parent) ?? [];
    let changed = live.length !== before.length;
    const next: Row[] = [];
    for (const { id, title, toolUseId, path } of live) {
      let row = before.find((r) => r.id === id);
      if (!row) {
        const born = await stat(path).then((s) => s.birthtime, () => new Date());
        row = { id, title, toolUseId, path, text: null, since: born.toISOString(), offset: null };
        changed = true;
      }
      if (await readTail(row, true).catch(() => false)) changed = true;
      next.push(row);
    }
    if (stopped) return false;
    next.sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id));
    if (next.length) rows.set(parent, next);
    else rows.delete(parent);
    dirs.set(parent, { dir, staleAt: live.length ? Math.min(...live.map((s) => s.staleAt)) : null });
    return changed;
  };
  const flush = async () => {
    if (flushing) return schedule(SOON_MS);
    flushing = true;
    let changed = false;
    const batch = [...dirty];
    dirty.clear();
    for (const dir of batch) if (await refresh(dir).catch(() => false)) changed = true;
    flushing = false;
    if (stopped) return;
    if (changed) notifyChange("activity");
    if (staleTimer) clearTimeout(staleTimer);
    const next = Math.min(...[...dirs.values()].map((d) => d.staleAt ?? Infinity));
    staleTimer = Number.isFinite(next)
      ? setTimeout(() => {
          for (const { dir, staleAt } of dirs.values()) if (staleAt !== null && staleAt <= Date.now()) dirty.add(dir);
          schedule(0);
        }, Math.max(0, next - Date.now()) + SOON_MS)
      : null;
  };

  let watcher: FSWatcher | null = null;
  try {
    watcher = watch(CLAUDE_PROJECTS, { recursive: true }, (_event, name) => {
      const hit = name && /^(.+\/subagents)\/agent-[^/]+?(\.meta\.json|\.jsonl)$/.exec(WINDOWS ? name.replaceAll("\\", "/") : name);
      if (!hit) return;
      dirty.add(join(CLAUDE_PROJECTS, hit[1]!));
      schedule(hit[2] === ".meta.json" ? SOON_MS : READ_MS);
    });
    watcher.on("error", (error) => console.error("[dispatch-board] 서브에이전트 기록을 지켜보지 못함", error.message));
  } catch (error) {
    console.error("[dispatch-board] 서브에이전트 기록을 지켜보지 못함", error instanceof Error ? error.message : error);
  }

  const check = (agent: AgentLike) => {
    if (!agent.provider?.startsWith("claude") || statuses.get(agent.id) === agent.status) return;
    statuses.set(agent.id, agent.status);
    const known = dirs.get(agent.id);
    if (!known) return;
    dirty.add(known.dir);
    schedule(SOON_MS);
  };
  const seen = new Set<string>();
  const off = paseo.agents.subscribe((update) => {
    if (update.kind === "remove") {
      statuses.delete(update.agentId);
      dirs.delete(update.agentId);
      for (const [sid, id] of owners) if (id === update.agentId) owners.delete(sid);
      if (rows.delete(update.agentId)) notifyChange("activity");
      return;
    }
    if (update.kind !== "upsert") return;
    const agent = update.agent as unknown as AgentLike;
    seen.add(agent.id);
    check(agent);
  });
  // 플러그인이 다시 올라올 때 이미 돌던 서브에이전트.
  void listAllAgents(paseo)
    .then(async ({ entries }) => {
      for (const { agent } of entries) {
        const it = agent as unknown as AgentLike;
        if (!seen.has(it.id)) check(it);
        if (!it.provider?.startsWith("claude") || it.status === "closed") continue;
        const sid = claudeSessionId(it.id);
        const path = sid && (await findTranscript(it.id));
        if (!path || stopped) continue;
        owners.set(sid, it.id);
        dirty.add(join(dirname(path), sid, "subagents"));
      }
      schedule(0);
    })
    .catch(() => undefined);
  return () => {
    stopped = true;
    off();
    watcher?.close();
    if (timer) clearTimeout(timer);
    if (staleTimer) clearTimeout(staleTimer);
    rows.clear();
  };
}
