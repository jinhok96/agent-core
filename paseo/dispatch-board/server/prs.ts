import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { PaseoApi } from "./paseo-api";
import { prUrlsOf, type PrInfo } from "../shared/contracts";
import { cli, groupByOwner } from "./exec";
import { notifyChange } from "./file-changes";
import { isForwarded } from "./pr-webhook";
import { listAllAgents } from "./list-all";
import type { Linked } from "./extension";
import { dataFile } from "./paths";

const TTL = 90_000;
const MAX_PER_CALL = 40;
type Entry = { at: number; info: PrInfo | null };

/** 플러그인 reload 직후에도 캐시를 먼저 돌려주도록 읽은 PR 상태를 디스크에 남긴다. 열린 PR 은 오래된 값이라 뒤에서 다시 읽는다. */
const cachePath = () => dataFile("prs.json");
/** 이만큼 다시 읽지 않은 머지·닫힌 PR 은 디스크 캐시에서 뺀다(다시 보이면 한 번 더 읽는다). */
const KEEP_CLOSED_MS = 60 * 24 * 60 * 60_000;

function loadCache(): Map<string, Entry> {
  try {
    const saved = JSON.parse(readFileSync(cachePath(), "utf8")) as Record<string, Entry>;
    const now = Date.now();
    return new Map(Object.entries(saved).filter(([, e]) => e.info && (e.info.state === "OPEN" || now - e.at < KEEP_CLOSED_MS)));
  } catch {
    return new Map();
  }
}

/** 데이터 자리는 플러그인이 뜬 뒤에야 알 수 있어 처음 쓸 때 읽는다. */
let loaded: Map<string, Entry> | null = null;
const cache = () => (loaded ??= loadCache());
// biome-ignore lint/correctness/noUnusedVariables: 이 줄 아래의 ??= 가 예약이 걸려 있는지 읽는다.
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function saveSoon() {
  saveTimer ??= setTimeout(() => {
    saveTimer = null;
    try {
      mkdirSync(dirname(cachePath()), { recursive: true });
      const tmp = `${cachePath()}.tmp`;
      writeFileSync(tmp, JSON.stringify(Object.fromEntries([...cache()].filter(([, e]) => e.info))));
      renameSync(tmp, cachePath());
    } catch (error) {
      console.error("[dispatch-board] PR 캐시 저장 실패", error instanceof Error ? error.message : error);
    }
  }, 1_000);
}

/** 보드의 카드마다 따로 부르므로 같은 틈에 들어온 조회를 GraphQL 한 번(BATCH 개씩)으로 묶고, gh 는 동시에 4개까지만 돌린다. */
const MAX_GH = 4;
const BATCH = 25;
let running = 0;
const waiting: (() => void)[] = [];
const inflight = new Map<string, Promise<PrInfo | null>>();
const queued = new Map<string, (info: PrInfo | null) => void>();
// biome-ignore lint/correctness/noUnusedVariables: 이 줄 아래의 ??= 가 예약이 걸려 있는지 읽는다.
let flushTimer: ReturnType<typeof setTimeout> | null = null;
/** 점검할 PR 이 생겼을 수 있을 때(새 PR, Paseo 추적 해제) 부른다. */
let kickPoll = () => {};
/** 뒤에서 다시 읽다가 state(머지·닫힘 등)가 바뀐 PR 수. 다음 점검이 카드를 맞추게 한다. */
let moved = 0;
export function onPollNeeded(listener: () => void) {
  kickPoll = listener;
  // 디스크에서 읽은 열린 PR 은 reload 사이에 바뀌었을 수 있어 한 번 점검한다.
  if (openUrls().length) listener();
}

async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (running >= MAX_GH) await new Promise<void>((resolve) => waiting.push(resolve));
  running += 1;
  try {
    return await task();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

function flush() {
  flushTimer = null;
  const batch = [...queued];
  queued.clear();
  for (const group of groupByOwner(batch, ([url]) => ownerOf(url))) {
    for (let i = 0; i < group.length; i += BATCH) {
      const chunk = group.slice(i, i + BATCH);
      void limited(() => fetchPrs(chunk.map(([url]) => url))).then((infos) => chunk.forEach(([, resolve], j) => resolve(infos[j])));
    }
  }
}

function fetchOnce(url: string): Promise<PrInfo | null> {
  const existing = inflight.get(url);
  if (existing) return existing;
  const job = new Promise<PrInfo | null>((resolve) => {
    queued.set(url, resolve);
    flushTimer ??= setTimeout(flush, 0);
  })
    .then((fetched) => {
      const before = cache().get(url);
      // gh 가 잠깐 실패해도 이미 읽은 상태는 지우지 않는다(배지가 사라졌다 나타나지 않게).
      const info = fetched ?? before?.info ?? null;
      cache().set(url, { at: Date.now(), info });
      if (fetched) saveSoon();
      if (!before) kickPoll();
      // 캐시를 먼저 돌려준 뒤 머지·닫힘을 알게 되면 점검을 돌려 카드도 옮기게 한다.
      else if (before.info && info && before.info.state !== info.state) {
        moved += 1;
        kickPoll();
      }
      // 캐시를 먼저 돌려준 화면이 새 상태를 바로 다시 읽게 한다.
      if (before && JSON.stringify(before.info) !== JSON.stringify(info)) notifyChange("prs", url);
      return info;
    })
    .finally(() => inflight.delete(url));
  inflight.set(url, job);
  return job;
}

interface Check {
  status?: string;
  conclusion?: string;
  state?: string;
}

const FAILED = ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"];
const RUNNING = ["", "PENDING", "IN_PROGRESS", "QUEUED", "EXPECTED", "WAITING", "REQUESTED"];

function summarize(checks: Check[]): Pick<PrInfo, "checks" | "checkCounts"> {
  const states = checks.map((c) => (c.conclusion || c.state || c.status || "").toUpperCase());
  const failed = states.filter((s) => FAILED.includes(s)).length;
  const pending = states.filter((s) => RUNNING.includes(s)).length;
  // 건너뜀(SKIPPED·NEUTRAL)은 통과로 센다.
  const checkCounts = { total: states.length, failed, pending, passed: states.length - failed - pending };
  const overall: PrInfo["checks"] = states.length === 0 ? "none" : failed > 0 ? "fail" : pending > 0 ? "pending" : "pass";
  return { checks: overall, checkCounts };
}

const REVIEW: Record<string, PrInfo["review"]> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes",
  REVIEW_REQUIRED: "required",
};

const PR_URL = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/;

const ownerOf = (url: string) => url.match(PR_URL)?.[1].toLowerCase() ?? "";
const repoOf = (url: string) => {
  const m = url.match(PR_URL);
  return m ? `${m[1]}/${m[2]}` : null;
};

/** 소유자가 같은 PR 들을 GraphQL 한 번으로 읽는다(결과의 p<순서>). 읽을 수 없는 PR 이 하나 섞이면 gh 가 실패로 끝나도 나머지 결과는 stdout 에 온다. */
async function queryPrs<T>(urls: string[], select: string, timeout: number) {
  const fields = urls.flatMap((url, i) => {
    const m = url.match(PR_URL);
    return m ? [`p${i}: repository(owner: ${JSON.stringify(m[1])}, name: ${JSON.stringify(m[2])}) { pullRequest(number: ${m[3]}) { ${select} } }`] : [];
  });
  const repo = urls.map(repoOf).find(Boolean) ?? undefined;
  const out = await cli("gh", ["api", "graphql", "-f", `query=query { ${fields.join(" ")} }`], { timeout, repo }).catch(
    (error: { stdout?: string }) => error.stdout || Promise.reject(error),
  );
  const { data, errors } = JSON.parse(out) as { data?: Record<string, { pullRequest?: T | null } | null>; errors?: { message: string }[] };
  return { prs: urls.map((_, i) => data?.[`p${i}`]?.pullRequest ?? null), errors };
}

/** `gh pr view --json …,statusCheckRollup` 과 같은 필드를 GraphQL 로 읽는다. */
const PR_FIELDS =
  "number title url state isDraft mergeable reviewDecision baseRefName headRefName commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes { ... on CheckRun { status conclusion } ... on StatusContext { state } } } } } } }";

interface GqlPr {
  number: number;
  title: string;
  url: string;
  state: string;
  isDraft: boolean;
  mergeable: string;
  reviewDecision: string | null;
  baseRefName: string;
  headRefName: string;
  commits: { nodes: { commit: { statusCheckRollup: { contexts: { nodes: Check[] } } | null } }[] };
}

/** 소유자가 같은 PR 들을 읽는다. 읽지 못한 PR 은 null(같은 순서). */
async function fetchPrs(urls: string[]): Promise<(PrInfo | null)[]> {
  if (!urls.some(repoOf)) return urls.map(() => null);
  try {
    const { prs, errors } = await queryPrs<GqlPr>(urls, PR_FIELDS, 30_000);
    if (errors?.length) console.error("[dispatch-board] PR 묶음 조회 일부 실패", errors.map((e) => e.message).join(" / "));
    return prs.map((pr) => {
      if (!pr) return null;
      return {
        number: pr.number,
        title: pr.title,
        url: pr.url,
        state: pr.state,
        draft: pr.isDraft,
        mergeable: pr.mergeable,
        review: REVIEW[pr.reviewDecision ?? ""] ?? "none",
        base: pr.baseRefName,
        head: pr.headRefName,
        ...summarize(pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? []),
      };
    });
  } catch (error) {
    console.error(`[dispatch-board] PR 묶음 조회 실패 (${urls.length}개)`, error instanceof Error ? error.message : error);
    return urls.map(() => null);
  }
}

/** 열린 PR 마다 마지막으로 본 상태 요약(state·초안·리뷰·체크·머지 가능). 바뀐 PR 만 gh pr view 로 다시 읽는다. */
const lastSeen = new Map<string, string>();

/**
 * Paseo 가 워크스페이스 PR 로 추적하지 않는(그래서 변화 알림이 오지 않는) 열린 PR 의 상태 요약만 GraphQL 한 번으로 묶어 읽고, 요약이 바뀐 PR 만 전체를 다시 읽는다.
 * 다시 읽은 상태가 달라지면 fetchOnce 가 화면에 푸시한다. 다시 읽은 PR 수를 돌려준다.
 */
/** Paseo 가 워크스페이스 PR 로 추적 중인 PR(url → 추적하는 워크스페이스 수). 상태 변화는 Paseo 알림으로 받아 점검하지 않는다. */
const tracked = new Map<string, number>();

/** Paseo 워크스페이스 PR 추적 알림을 반영한다. 상태가 바뀌었으면 다시 읽고(바뀌면 화면에 푸시), 카드를 맞춰야 하는지 돌려준다. */
export async function onPaseoPr({ type, url }: { type: "track" | "untrack" | "changed"; url: string }) {
  if (type !== "changed") {
    const count = (tracked.get(url) ?? 0) + (type === "track" ? 1 : -1);
    if (count > 0) tracked.set(url, count);
    else tracked.delete(url);
    if (count <= 0) kickPoll();
    // 추적 중인 PR 은 바뀔 때만 알림이 온다. 디스크에서 읽은 오래된 상태면 한 번 다시 읽어 머지·닫힘을 놓치지 않는다.
    const entry = cache().get(url);
    if (type !== "track" || !entry || fresh(entry, Date.now())) return false;
    return (await fetchOnce(url))?.state !== entry.info?.state;
  }
  if (!cache().has(url)) return false;
  await fetchOnce(url);
  return true;
}

const openUrls = () => [...cache()].filter(([, e]) => e.info?.state === "OPEN").map(([url]) => url);

/** 웹훅으로 받은 PR 이벤트. 보드가 보는 PR 이면 다시 읽고, 머지·닫힘처럼 상태(state)가 바뀌었는지 돌려준다. */
export async function onWebhookPr(url: string) {
  const before = cache().get(url);
  if (!before) return false;
  const info = await fetchOnce(url);
  return info?.state !== before.info?.state;
}

/** 웹훅 전달기가 (다시) 붙은 레포의 열린 PR 을 다시 읽는다(끊긴 사이 놓친 변화). 상태가 바뀐 PR 이 있었는지 돌려준다. */
export async function refetchRepo(repo: string) {
  const results = await Promise.all(openUrls().filter((url) => repoOf(url) === repo).map(onWebhookPr));
  return results.some(Boolean);
}

const POLL_FIELDS = "state isDraft reviewDecision mergeable commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }";

/** 점검이 실패한 소유자를 다시 볼 시각. 인증 만료·오프라인·한도 초과가 이어지면 간격을 두 배씩 늘린다(최대 5분). 한 계정의 실패가 다른 계정의 점검을 늦추지 않게 따로 센다. */
const paused = new Map<string, { wait: number; until: number }>();
const FIRST_WAIT_MS = 10_000;
const MAX_WAIT_MS = 5 * 60_000;

/** 다시 읽은 PR 수(changed)와 이벤트로 받지 못해 계속 점검해야 하는 열린 PR 수(pending). */
export async function pollOpenPrs(): Promise<{ changed: number; pending: number }> {
  // 웹훅으로 받는 레포는 빼고, 전달기가 없거나 끊긴 레포만 점검한다.
  const open = openUrls().filter((url) => !tracked.has(url) && !isForwarded(repoOf(url) ?? ""));
  for (const url of lastSeen.keys()) if (!open.includes(url)) lastSeen.delete(url);
  const movedNow = moved;
  if (!open.length) {
    moved -= movedNow;
    return { changed: movedNow, pending: 0 };
  }
  const groups = groupByOwner(open, ownerOf).filter(([url]) => (paused.get(ownerOf(url))?.until ?? 0) <= Date.now());
  const results = await Promise.allSettled(groups.map((urls) => queryPrs(urls, POLL_FIELDS, 20_000)));
  const now = Date.now();
  const changed = groups.flatMap((urls, g) => {
    const result = results[g];
    const owner = ownerOf(urls[0]);
    if (result.status === "rejected") {
      const wait = Math.min((paused.get(owner)?.wait ?? FIRST_WAIT_MS / 2) * 2, MAX_WAIT_MS);
      paused.set(owner, { wait, until: now + wait });
      console.error(`[dispatch-board] PR 상태 점검 실패(${owner})`, result.reason instanceof Error ? result.reason.message : result.reason);
      return [];
    }
    paused.delete(owner);
    return urls.filter((url, i) => {
      const pr = result.value.prs[i];
      if (!pr) return false;
      const seen = JSON.stringify(pr);
      const before = lastSeen.get(url);
      lastSeen.set(url, seen);
      // 처음 보는 요약은 비교할 것이 없다. 디스크에서 읽은 오래된 상태면 다시 읽는다.
      if (before === undefined) return !fresh(cache().get(url)!, now);
      return before !== seen;
    });
  });
  await Promise.all(changed.map(fetchOnce));
  moved -= movedNow;
  return { changed: changed.length + movedNow, pending: open.length };
}

/** 머지·닫힌 PR 은 다시 바뀌지 않으므로 캐시를 오래 둔다. */
function fresh(entry: { at: number; info: PrInfo | null }, now: number) {
  if (entry.info && entry.info.state !== "OPEN") return true;
  return now - entry.at < TTL;
}

/**
 * 처음 보는 PR 만 gh 를 기다리고, 캐시가 오래된 PR 은 캐시를 바로 돌려주며 뒤에서 다시 읽는다.
 * 다시 읽은 상태가 달라지면 화면에 prs 변경을 푸시한다.
 */
export async function prStatus({ urls }: { urls: string[] }) {
  const now = Date.now();
  const unique = [...new Set(urls)];
  const missing: string[] = [];
  for (const url of unique) {
    const entry = cache().get(url);
    if (!entry) missing.push(url);
    else if (!fresh(entry, now)) void fetchOnce(url);
  }
  await Promise.all(missing.map(fetchOnce));
  const items: Record<string, PrInfo> = {};
  for (const url of unique) {
    const info = cache().get(url)?.info;
    if (info) items[url] = info;
  }
  return { items };
}

/**
 * 화면 RPC 용: 한 번에 MAX_PER_CALL 개까지만 읽는다. 서버 안 호출(보드 동기화 등)은 prStatus 로 전부 읽는다.
 * 잘리면 보드 동기화가 라벨 순서에 따라 매번 다른 PR 상태를 못 읽어, 쌓인 PR 을 넣었다 뺐다 하며 라벨이 깜빡인다.
 */
export function prStatusRpc({ urls }: { urls: string[] }) {
  return prStatus({ urls: [...new Set(urls)].slice(0, MAX_PER_CALL) });
}

/** 워크스페이스마다 가장 최근에 움직인 세션의 `pr` 라벨 PR 들(라벨 순서대로)과 확장이 세션에 이은 것. 보관·백그라운드 세션은 뺀다. */
export async function workspacePrs(paseo: PaseoApi, linked: Linked | undefined) {
  const { entries } = await listAllAgents(paseo);
  const latest = new Map<string, { agentId: string; urls: string[]; at: string }>();
  const links = new Map<string, { agentId: string; key: string; at: string }>();
  for (const { agent } of entries) {
    if (!agent.workspaceId || agent.archivedAt || agent.background) continue;
    const at = agent.updatedAt;
    const key = linked?.keyOf(agent.labels ?? {});
    if (key && at > (links.get(agent.workspaceId)?.at ?? "")) links.set(agent.workspaceId, { agentId: agent.id, key, at });
    const urls = prUrlsOf(agent.labels?.pr);
    if (!urls.length) continue;
    const seen = latest.get(agent.workspaceId);
    if (!seen || at > seen.at) latest.set(agent.workspaceId, { agentId: agent.id, urls, at });
  }
  const { items } = await prStatus({ urls: [...latest.values()].flatMap((v) => v.urls) });
  return {
    items: [...latest].flatMap(([workspaceId, { agentId, urls }]) => urls.flatMap((url) => (items[url] ? [{ workspaceId, agentId, pr: items[url] }] : []))),
    linked: await Promise.all([...links].map(async ([workspaceId, { agentId, key }]) => ({ workspaceId, agentId, key, data: (await linked?.read(agentId, key).catch(() => null)) ?? null }))),
  };
}
