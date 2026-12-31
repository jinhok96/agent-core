import { watch, type FSWatcher } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PaseoApi } from "./paseo-api";
import { activityOf, type Activity } from "../shared/activity";
import { notifyChange } from "./file-changes";
import { listAllAgents } from "./list-all";
import { claudeSessionId } from "./agent-store";

/*
 * 도는 세션이 지금 하는 일을 대화 기록 끝에서 읽는다. Paseo 타임라인에는 명령 설명이 없고 도구 호출 훅도 없어,
 * Claude 가 쓰는 기록 파일(~/.claude/projects/<폴더>/<세션>.jsonl)을 도는 동안만 지켜본다.
 */

const CLAUDE_PROJECTS = join(homedir(), ".claude", "projects");
/** 바뀐 기록을 모아 읽는 간격. 줄이 너무 자주 바뀌면 읽기 어렵다. */
const READ_MS = 4_000;
/** 새 세션은 기록 파일이 늦게 생긴다. 이만큼 다시 찾아본다. */
const FIND_TRIES = 10;
/** 처음에는 기록 끝에서 이만큼 읽는다. */
const FIRST_READ = 1024 * 1024;
/** 그 뒤로는 늘어난 만큼 읽는다. 큰 도구 결과가 붙어도 바로 앞의 도구 호출을 놓치지 않을 크기다. */
const MAX_READ = 8 * 1024 * 1024;
/** 턴 시작 시각과 기록 시각의 차이로 이번 턴의 첫 줄을 놓치지 않게 둔 여유. */
const CLOCK_SLACK_MS = 2_000;

interface AgentLike {
  id: string;
  status?: string;
  activeTurn?: { turnId?: string; startedAt?: string } | null;
}

interface Tail {
  turn: string;
  since: string;
  text: string | null;
  path: string | null;
  /** 다음에 읽을 자리. 줄이 끝난 곳까지만 옮긴다. null 이면 아직 읽지 않았다. */
  offset: number | null;
  watcher: FSWatcher | null;
  dirty: boolean;
  tries: number;
}

const tails = new Map<string, Tail>();

export function getActivity(): Record<string, Activity> {
  return Object.fromEntries([...tails].map(([id, { text, since }]) => [id, { text, since }]));
}

export async function findTranscript(agentId: string): Promise<string | null> {
  const sessionId = claudeSessionId(agentId);
  if (!sessionId) return null;
  for (const dir of await readdir(CLAUDE_PROJECTS).catch(() => [] as string[])) {
    const path = join(CLAUDE_PROJECTS, dir, `${sessionId}.jsonl`);
    if (await stat(path).then((s) => s.isFile(), () => false)) return path;
  }
  return null;
}

/** 늘어난 기록을 읽어 하는 일을 고친다. 바뀌었으면 true. */
export async function readTail(tail: Pick<Tail, "path" | "offset" | "since" | "text">, sidechain = false): Promise<boolean> {
  if (!tail.path) return false;
  const file = await open(tail.path, "r");
  try {
    const { size } = await file.stat();
    const from = Math.max(tail.offset ?? 0, size - (tail.offset === null ? FIRST_READ : MAX_READ));
    if (size <= from) return false;
    const { buffer, bytesRead } = await file.read(Buffer.alloc(size - from), 0, size - from, from);
    const end = buffer.lastIndexOf(10, bytesRead - 1) + 1;
    // 쓰는 중인 줄은 다음에 읽는다.
    tail.offset = from + end;
    const after = Date.parse(tail.since) - CLOCK_SLACK_MS;
    for (const line of buffer.toString("utf8", 0, end).split("\n").reverse()) {
      const found = activityOf(line, sidechain);
      if (!found) continue;
      if (found.at < after || found.text === tail.text) return false;
      tail.text = found.text;
      return true;
    }
    return false;
  } finally {
    await file.close();
  }
}

/** 도는 세션의 기록을 지켜본다. 기록이 늘면 onGrow 를 부른다(READ_MS 에 한 번까지). 끝내는 함수를 돌려준다. */
export function watchActivity(paseo: PaseoApi, onGrow: (agentId: string, turnId: string) => void): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const schedule = () => {
    if (!timer && !stopped) timer = setTimeout(() => void flush(), READ_MS);
  };
  const flush = async () => {
    let changed = false;
    for (const [id, tail] of [...tails]) {
      if (!tail.path && tail.tries < FIND_TRIES) await find(id, tail);
      if (!tail.dirty) continue;
      tail.dirty = false;
      onGrow(id, tail.turn);
      if (await readTail(tail).catch(() => false)) changed = true;
    }
    timer = null;
    if (changed) notifyChange("activity");
    if ([...tails.values()].some((t) => t.dirty || (!t.path && t.tries < FIND_TRIES))) schedule();
  };
  const find = async (id: string, tail: Tail) => {
    tail.tries++;
    const path = await findTranscript(id).catch(() => null);
    if (!path || stopped || tails.get(id) !== tail) return;
    tail.path = path;
    tail.dirty = true;
    try {
      tail.watcher = watch(path, () => {
        tail.dirty = true;
        schedule();
      });
      tail.watcher.on("error", () => tail.watcher?.close());
    } catch {
      // 지켜보지 못하면 이번에 읽은 줄까지만 보인다.
    }
  };
  const drop = (id: string) => {
    const tail = tails.get(id);
    if (!tail) return;
    tail.watcher?.close();
    tails.delete(id);
    notifyChange("activity");
  };
  const check = (agent: AgentLike) => {
    if (stopped) return;
    if (agent.status !== "running") return drop(agent.id);
    const turn = agent.activeTurn?.turnId ?? "";
    if (tails.get(agent.id)?.turn === turn) return;
    drop(agent.id);
    tails.set(agent.id, { turn, since: agent.activeTurn?.startedAt ?? new Date().toISOString(), text: null, path: null, offset: null, watcher: null, dirty: false, tries: 0 });
    notifyChange("activity");
    schedule();
  };

  const seen = new Set<string>();
  const off = paseo.agents.subscribe((update) => {
    if (update.kind === "remove") return drop(update.agentId);
    if (update.kind !== "upsert") return;
    const agent = update.agent as unknown as AgentLike;
    seen.add(agent.id);
    check(agent);
  });
  // 플러그인이 다시 올라올 때 이미 돌던 세션.
  void listAllAgents(paseo)
    .then(({ entries }) => entries.forEach(({ agent }) => seen.has(agent.id) || check(agent as unknown as AgentLike)))
    .catch(() => undefined);
  return () => {
    stopped = true;
    off();
    if (timer) clearTimeout(timer);
    for (const tail of tails.values()) tail.watcher?.close();
    tails.clear();
  };
}
