import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { PaseoApi } from "./paseo-api";
import { addMissingSessionCards, clearArchivePending, getBoard, PARENT_METADATA_KEY, removeRoutineCards, syncSessionCards, type SessionFacts } from "./board";
import { subscriptionRows } from "./agent-store";
import { expandHome, WINDOWS } from "./core/system";
import { cli } from "./exec";
import { awaitingTurnEnd, DELETED_COLUMN, isRoutineLabels, prUrlsOf, scheduledResumeAt, type PrInfo } from "../shared/contracts";
import { keepGoingOf } from "../shared/keep-going";
import { repoName } from "../shared/paths";
import { notifyPrChanges } from "./notify";
import { setPrLabel } from "./pr-link";
import { limitStopped, type ListedAgent } from "./auto-resume";
import { findPlanRow } from "./plans";
import { prStatus } from "./prs";
import { loadProjects, resolveProject } from "./projects";
import { ARCHIVE_INTENT_KEY, archiveSession, descendantsOf, isArchivedIn, liveIdsOf, noteAllAgents, parentOf, workspaceGone, type TreeAgent } from "./sessions";
import { listAllAgents, listAllWorkspaces } from "./list-all";
import { dataFile, paseoFile } from "./paths";

/** 워크스페이스 보관이 에이전트 보관을 먼저 알리고 워크스페이스 상태를 나중에 바꿀 수 있어 잠깐 기다린다. */
const SETTLE_MS = 1_500;
/** 보관 뒤 이 시간이 지나야 카드 동기화가 그 세션을 「보관됨」으로 본다. */
export const ARCHIVE_GRACE_MS = 60_000;

interface ArchivedAgent {
  id: string;
  workspaceId: string | null;
  parentAgentId: string | null;
  background: boolean;
  metadata?: Record<string, unknown>;
}

/**
 * 탭을 닫아 보관된 세션을 되살린다. Paseo 앱은 하위 세션이 아닌 세션의 탭을 닫으면 보관하는데,
 * 보관 알림에는 이유가 없어 아래만 남기고 나머지 세션 단위 보관은 모두 되돌린다.
 * - 워크스페이스째 보관(사이드바, Paseo 머지 후 자동 보관)
 * - 플러그인 「세션 보관」(archive-intent 표시)
 * - PR 이 머지된 세션
 */
export async function restoreIfTabClosed(paseo: PaseoApi, agent: ArchivedAgent) {
  if (agent.background || agent.parentAgentId) return;
  const handle = paseo.agents.ref(agent.id);
  if (agent.metadata?.[ARCHIVE_INTENT_KEY]) {
    // 표시는 한 번만 쓴다. 나중에 보관을 풀고 다시 탭을 닫으면 되살아나야 한다.
    await handle.setMetadata({ [ARCHIVE_INTENT_KEY]: null }).catch(() => undefined);
    return;
  }
  // 상위 세션 보관 때 떼어진 하위 세션도 하위 세션이다.
  if (agent.metadata?.[PARENT_METADATA_KEY]) return;
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  if (agent.workspaceId) {
    const workspace = await paseo.workspaces
      .ref(agent.workspaceId)
      .refresh()
      .catch(() => null);
    if (!workspace || workspace.archivingAt) return;
  }
  const current = (await handle.refresh())?.agent;
  if (!current?.archivedAt) return;
  // 보관 알림의 metadata 는 「세션 보관」이 방금 붙인 표시를 아직 못 담았을 수 있어 최신 값으로 다시 본다.
  if (current.metadata?.[ARCHIVE_INTENT_KEY]) {
    await handle.setMetadata({ [ARCHIVE_INTENT_KEY]: null }).catch(() => undefined);
    return;
  }
  // session-keeper 와 같은 기준으로, pr 라벨이 없으면 작업 폴더 브랜치로 PR 을 찾는다.
  // PR 이 머지됐거나, PR 여부를 확인하지 못하면(gh 실패) 되살리지 않는다(보관·복원이 되풀이되지 않게).
  const pr = await prStateOf(prUrlsOf(current.labels?.pr), current.cwd);
  if (pr !== "none" && pr !== "open") return;
  // 위 확인(최대 수십 초) 동안 사용자가 이미 보관을 풀었을 수 있다.
  if (!(await handle.refresh())?.agent.archivedAt) return;
  await handle.unarchive();
  console.log(`[dispatch-board] 탭 닫기 보관 되살림: ${agent.id} ${current.title ?? ""}`);
}

/**
 * 세션의 PR 상태. pr 라벨 우선, 없으면 작업 폴더 브랜치로 찾는다(session-keeper 와 같은 기준).
 * PR 이 여럿이면 하나라도 열려 있으면 open, 남은 게 머지·닫힘뿐이고 머지가 하나라도 있으면 merged.
 */
async function prStateOf(urls: string[], cwd: string): Promise<"none" | "open" | "merged" | "closed" | "unknown"> {
  if (urls.length) {
    const { items } = await prStatus({ urls });
    const infos = urls.map((url) => items[url]);
    if (infos.some((info) => !info)) return "unknown";
    return combinedState(infos.map((info) => info.state)) ?? "closed";
  }
  const dir = expandHome(cwd);
  let branch = "";
  try {
    branch = (await cli("git", ["-C", dir, "branch", "--show-current"])).trim();
  } catch {
    return "none"; // git 이 아니면 PR 도 없다.
  }
  if (!branch || /^(main|master|dev|develop|release\/.*)$/.test(branch)) return "none";
  try {
    const out = await cli("gh", ["pr", "view", branch, "--json", "state"], { cwd: dir });
    const state = (JSON.parse(out) as { state: string }).state;
    return state === "MERGED" ? "merged" : state === "OPEN" ? "open" : "closed";
  } catch (error) {
    const message = String((error as { stderr?: string }).stderr ?? (error as Error).message ?? "");
    return /no pull requests found/i.test(message) ? "none" : "unknown";
  }
}

/** 여러 PR 상태를 하나로: 하나라도 열려 있으면 open, 아니면 머지가 하나라도 있으면 merged, 모두 닫힘이면 closed. */
function combinedState(states: string[]): "open" | "merged" | "closed" | null {
  if (!states.length) return null;
  if (states.includes("OPEN")) return "open";
  return states.includes("MERGED") ? "merged" : "closed";
}

/** 최상위 세션 id 별 하위 세션(손자 포함). 카드는 최상위 세션에만 있다. */
export function descendantsByRoot<T extends TreeAgent>(agents: T[]) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const out = new Map<string, T[]>();
  for (const agent of agents) {
    let root = agent;
    const seen = new Set<string>();
    for (let id = parentOf(root); id && byId.has(id) && !seen.has(id); id = parentOf(root)) {
      seen.add(id);
      root = byId.get(id) as T;
    }
    if (root !== agent) out.set(root.id, [...(out.get(root.id) ?? []), agent]);
  }
  return out;
}

/**
 * 다른 PR 의 브랜치로 들어가는 PR(예: 상위 세션 PR 브랜치로 들어가는 하위 세션 PR)을 뺀다.
 * 그 PR 은 바깥 PR 이 머지돼야 배포 코드에 들어가므로 표시·칸 판정은 바깥 PR 로 한다. 상태를 못 읽은 PR 은 남긴다.
 */
function withoutStacked(urls: string[], prs: Record<string, PrInfo>) {
  const repoOf = (url: string) => url.replace(/\/pull\/\d+$/, "");
  const heads = new Set(urls.flatMap((url) => (prs[url] ? [`${repoOf(url)}:${prs[url].head}`] : [])));
  return urls.filter((url) => !prs[url] || !heads.has(`${repoOf(url)}:${prs[url].base}`));
}

/** 돌고 있거나 답을 기다리는(질문·권한) 세션. */
function isBusy(agent: TreeAgent) {
  return !agent.archivedAt && (agent.status === "running" || (agent.pendingPermissions?.length ?? 0) > 0);
}

/** 띄워 두고 잊기 쉬운 개발 서버 명령. 이것만 남은 세션은 일하는 중으로 치지 않고, 보관하면서 끈다(사용자 결정 2026-12-09, leftover-servers.ts). */
const DEV_SERVER_COMMAND = /^(?:(?:pnpm|npm|yarn|bun)\s+(?:run\s+|exec\s+|--filter\s+\S+\s+|-F\s+\S+\s+|-C\s+\S+\s+)*(?:dev|start|serve|preview|storybook)\b|(?:npx\s+|pnpm\s+exec\s+)?(?:next\s+(?:dev|start)|vite|storybook\s+dev)\b|python3?\s+-m\s+http\.server\b|node\s+\S*serve\S*\.m?js\b)/;
/** 반복·대기가 있는 명령은 개발 서버를 함께 띄워도 감시 루프로 본다. */
const LOOP_COMMAND = /^(?:while|until|for|sleep|watch)\b/;

/**
 * 백그라운드 명령이 개발 서버 실행뿐인지. 따옴표 안 글자(echo 문구 등)는 빼고 ; && || | 줄바꿈으로 나눈 각 구간의 첫 명령을 본다.
 * 앞의 cd·환경 변수 대입·출력 돌리기는 건너뛴다.
 */
function isDevServerCommand(command: string) {
  const segments = command
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''")
    .split(/&&|\|\||[;|\n&]/)
    .map((part) => part.replace(/^\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*/, "").replace(/^(?:exec|nohup)\s+/, "").trim())
    .filter((part) => part && !/^(?:cd|export)\b/.test(part) && !/^\d*>/.test(part));
  return segments.some((part) => DEV_SERVER_COMMAND.test(part)) && !segments.some((part) => LOOP_COMMAND.test(part));
}

/** 이번 동기화에서 개발 서버가 아닌 백그라운드 작업(감시 루프 등)을 두고 있는 세션 id. syncBoard 첫머리에 채운다. */
let watchingIds = new Set<string>();

/** 백그라운드 작업이 있는 세션의 목록을 읽어, 개발 서버가 아닌 작업이 하나라도 있는 세션을 고른다. 못 읽으면 있는 것으로 본다. */
export async function findWatchingIds(paseo: PaseoApi, agents: TreeAgent[]) {
  const out = new Set<string>();
  for (const agent of agents) {
    if (agent.archivedAt || !(agent.backgroundWork?.count ?? 0)) continue;
    const items = await paseo.agents
      .ref(agent.id)
      .backgroundWork.list()
      .catch(() => null);
    if (!items || items.some((item) => !isDevServerCommand(item.command ?? ""))) out.add(agent.id);
  }
  // 아직 돌고 있는 세션을 구독해 끝 알림을 기다리는 세션도 일하는 중으로 본다. 보관하면 Paseo 가 구독을 지워 알림이 오지 않는다
  // (2026-12-22 알림을 기다리던 세션이 자동으로 「완료」·보관됨).
  const byId = new Map(agents.map((a) => [a.id, a]));
  for (const [subscriber, target] of await agentSubscriptions()) {
    const t = byId.get(target);
    if (t && !t.archivedAt && (t.status === "running" || t.status === "initializing" || (t.pendingPermissions?.length ?? 0) > 0)) out.add(subscriber);
  }
  return out;
}

/** 이 호스트 세션끼리의 구독(subscribe_agent)을 [구독한 세션, 대상 세션] 으로 읽는다. SDK 에 목록이 없어 데몬 DB 를 읽기 전용으로 본다. 못 읽으면 빈 목록. */
async function agentSubscriptions(): Promise<[string, string][]> {
  try {
    if (WINDOWS) return subscriptionRows(); // Windows 에는 sqlite3 명령이 없다.
    const out = await cli("sqlite3", [
      "-readonly",
      "-separator", "\t",
      paseoFile("paseo.db"),
      "select subscriber_agent_id, target_agent_id from agent_subscriptions where target_server_id is null",
    ]);
    return out.split("\n").flatMap((line) => {
      const [subscriber, target] = line.trim().split("\t");
      return subscriber && target ? [[subscriber, target] as [string, string]] : [];
    });
  } catch (error) {
    console.error("[dispatch-board] 세션 구독 목록 읽기 실패", error instanceof Error ? error.message : error);
    return [];
  }
}

/**
 * 돌고 있거나, 턴이 끝난 뒤에도 백그라운드 셸·모니터(배포·API 감시 루프 등)를 두고 있는 세션. 자동 보관·자동 「완료」는
 * 이 작업을 끊으므로 기다린다(백엔드를 감시하던 세션이 보관된 적이 있다). 개발 서버만 남았으면 기다리지 않는다
 * (보관 뒤 leftover-servers.ts 가 끈다). 사용자가 직접 「완료」로 옮긴 것은 isBusy 로만 미룬다.
 */
/**
 * 자동 보관 판정은 동기화 첫머리 목록(gh 조회 등으로 수십 초 전 것일 수 있음)으로 한다. 그사이 사용자가 메시지를 보내
 * 돌기 시작한 세션을 보관해 턴을 끊지 않게, 보관 직전에 다시 보고 돌고 있으면 건너뛴다.
 */
export async function archiveIfStillIdle(paseo: PaseoApi, agentId: string) {
  const latest = (await paseo.agents.ref(agentId).refresh())?.agent;
  if (latest && (latest.status === "running" || latest.status === "initializing" || (latest.pendingPermissions?.length ?? 0) > 0)) return false;
  await archiveSession(paseo, { agentId });
  return true;
}

function isWorking(agent: TreeAgent) {
  return isBusy(agent) || watchingIds.has(agent.id);
}

/** 보드 밖 세션을 카드로 올리고, 작업 보드 세션 카드의 제목·프로젝트·칸을 세션 상태에 맞춘다. */
/**
 * 카드 동기화. light 면 보관 기록 전체 대신 가벼운 목록(lightAgents)으로 한다. 끝난 칸 카드의 세션 삭제처럼
 * 가벼운 목록에 안 보이는 것은 다음 전체 동기화가 맞춘다. 전체 동기화는 가벼운 경로와 판단을 견줘 기록한다(shadowCompare).
 * 가벼운 목록은 지난 동기화가 본 목록(seenAgents)을 바탕으로 하므로, 데몬을 띄운 뒤 첫 동기화는 늘 전체로 한다.
 */
export async function syncBoard(paseo: PaseoApi, light = false) {
  // 워크스페이스는 세션 뒤에 읽는다(liveWorkspaceIds 와 같은 이유).
  const lightList = light && seenAgents ? await lightAgents(paseo, await getBoard(paseo), seenAgents) : null;
  const { entries } = lightList ?? (await listAllAgents(paseo, { filter: { includeArchived: true } }));
  if (!lightList) noteAllAgents(entries);
  const base = seenAgents;
  seenAgents = { all: new Map(entries.map((e) => [e.agent.id, e])), live: lightList?.live ?? new Set(entries.filter((e) => !e.agent.archivedAt).map((e) => e.agent.id)) };
  const workspaces = await listAllWorkspaces(paseo, { filter: { includeBackground: true, includeInternal: true } });
  const isArchived = isArchivedIn(liveIdsOf(workspaces));
  // 워크스페이스째 보관된 세션은 카드로 올리지 않는다. 목록에서 빠진 것만으로 판정하면 페이지 누락 때 새 카드가 늦어지므로,
  // 카드가 될 수 있는 세션(보관·닫힘이 아님)만 단건 조회로 확인한다(확인된 것은 기억한다).
  // 워크스페이스 보관 단건 확인은 이번 동기화 안에서만 워크스페이스별로 재사용한다. 카드 「완료」 이동·세션 보관처럼 되돌리기 어려운
  // 판정이라 지난 동기화의 기억(absentWorkspaceGone)은 쓰지 않는다(그 사이 보관을 풀었을 수 있다).
  const goneChecks = new Map<string, Promise<boolean>>();
  const gone = (workspaceId: string) => {
    if (!goneChecks.has(workspaceId)) goneChecks.set(workspaceId, workspaceGone(paseo, workspaceId));
    return goneChecks.get(workspaceId) as Promise<boolean>;
  };
  watchingIds = await findWatchingIds(paseo, entries.map((e) => e.agent));
  const cardable: (typeof entries)[number]["agent"][] = [];
  for (const { agent } of entries) {
    const suspect = !agent.archivedAt && agent.status !== "closed" && agent.workspaceId && isArchived(agent);
    if (suspect && (await gone(agent.workspaceId as string))) continue;
    cardable.push(agent);
  }
  await addMissingSessionCards(paseo, cardable);
  // 루틴 세션 카드는 작업 보드에서 뺀다(예전에 자동으로 생긴 것 포함).
  const routineIds = new Set(entries.filter((e) => isRoutineLabels(e.agent.labels)).map((e) => e.agent.id));
  if (routineIds.size) await removeRoutineCards(paseo, routineIds);
  const board = await getBoard(paseo);
  const ids = new Set(board.cards.map((c) => c.sessionId).filter((id): id is string => Boolean(id)));
  if (ids.size === 0) return;
  const titles = new Map(workspaces.entries.map((w) => [w.id, w.title]));
  const projects = new Map(workspaces.entries.map((w) => [w.id, w.projectDisplayName]));
  const agents = entries.map((e) => e.agent).filter((a) => ids.has(a.id));
  await recordParents(paseo, entries.map((e) => e.agent));
  const descendants = descendantsByRoot(entries.map((e) => e.agent));
  const fullFactsAt = Date.now();
  const { facts, prs, labelFixes } = await computeFacts({ agents, descendants, board, titles, projects, isArchived, gone }, true);
  // 목록(보관 포함)에 없는 세션은 삭제된 것이다. 카드를 보드에 안 보이는 「삭제됨」으로 보낸다(직접 옮긴 카드도).
  const listed = new Set(entries.map((e) => e.agent.id));
  for (const card of board.cards) {
    if (!card.sessionId || card.column === DELETED_COLUMN || listed.has(card.sessionId) || facts.has(card.sessionId)) continue;
    // 가벼운 동기화: 끝나지 않은 카드의 세션은 이미 단건 조회했다(missing 이면 삭제). 끝난 칸 카드는 전체 동기화에 맡긴다.
    if (lightList) {
      if (lightList.missing.has(card.sessionId)) facts.set(card.sessionId, { repo: card.repo ?? "", title: null, archived: false, deleted: true, pr: null });
      continue;
    }
    // 여러 페이지를 읽는 사이 순서가 바뀌어 빠졌을 수 있어, 단건 조회로 없다고 확인될 때만 삭제로 본다(조회 실패도 건너뛴다).
    if ((await paseo.agents.ref(card.sessionId).refresh().catch(() => undefined)) !== null) continue;
    facts.set(card.sessionId, { repo: card.repo ?? "", title: null, archived: false, deleted: true, pr: null });
  }
  const allAgents = entries.map((e) => e.agent);
  // 그림자 비교: 가벼운 목록(보관 안 된 세션 + 끝나지 않은 카드의 세션 단건 조회)으로 같은 판단이 나오는지 본다. 동작은 바꾸지 않는다.
  if (!lightList && base)
    await shadowCompare(paseo, base, { board, facts, labelFixes, allAgents, descendants, prs, titles, projects, isArchived, gone, listedAt: fullFactsAt }).catch((error: unknown) =>
      console.error("[dispatch-board] 동기화 그림자 비교 실패", error instanceof Error ? error.message : error),
    );
  await syncSessionCards(paseo, facts);
  await archiveDoneSessions(paseo, new Map(allAgents.map((a) => [a.id, a])), descendants);
  await archiveDetachedChildren(paseo, allAgents, isArchived, gone);
  await archiveFinishedDispatchTasks(paseo, allAgents, isArchived, prs);
  await archiveClosedSessions(paseo, allAgents, prs);
}

type AgentEntry = Awaited<ReturnType<typeof listAllAgents>>["entries"][number];
type SeenAgents = { all: Map<string, AgentEntry>; live: Set<string> };

/** 지난 동기화가 본 세션 전부(보관 포함)와 그중 보관 안 된 세션 id. 가벼운 목록의 바탕이다. */
let seenAgents: SeenAgents | null = null;

/**
 * 가벼운 세션 목록: 보관 안 된 세션 전부 + 지난 동기화가 본 보관 세션. 보관된 세션은 바뀌지 않으므로 지난 것을 그대로 쓰고,
 * 지난번엔 보관 안 됐는데 이번 목록에 없는 세션(그 사이 보관·삭제됨)과 끝나지 않은 칸 카드의 보관 세션만 단건 조회한다.
 * 보관된 하위 세션의 PR 도 상위 카드에 그대로 모인다. 읽는 양이 살아 있는 세션·그 사이 바뀐 세션 수에만 비례한다.
 * missing 은 단건 조회로 없다고 확인된(삭제된) 세션.
 */
async function lightAgents(paseo: PaseoApi, board: Awaited<ReturnType<typeof getBoard>>, base: SeenAgents) {
  const { entries } = await listAllAgents(paseo);
  const byId = new Map(entries.map((e) => [e.agent.id, e]));
  const live = new Set(byId.keys());
  const recheck = new Set([...base.live].filter((id) => !live.has(id)));
  for (const card of board.cards) {
    if (card.sessionId && !FINAL_COLUMNS.has(card.column) && !live.has(card.sessionId)) recheck.add(card.sessionId);
  }
  for (const [id, entry] of base.all) if (!live.has(id) && !recheck.has(id)) byId.set(id, entry);
  const missing = new Set<string>();
  let extra = 0;
  for (const id of recheck) {
    const result = await paseo.agents.ref(id).refresh().catch(() => undefined);
    if (result === null) missing.add(id);
    else if (result) {
      byId.set(id, { agent: result.agent } as unknown as AgentEntry);
      extra += 1;
    } else {
      // 조회 실패: 지난 것을 그대로 둔다.
      const prev = base.all.get(id);
      if (prev) byId.set(id, prev);
    }
  }
  return { entries: [...byId.values()], live, missing, extra };
}

/** 가벼운 경로로 바꾸려면 최근 이 기간 동안 */
const TRUST_WINDOW_MS = 2 * 24 * 3_600_000;
/** 이만큼 넘게 견줬고 차이가 하나도 없어야 한다. */
const TRUST_MIN_RUNS = 100;
/** 기록은 이 기간만 남긴다(파일이 끝없이 커지지 않게). */
const SHADOW_KEEP_MS = 7 * 24 * 3_600_000;
/** 가벼운 경로 방식이 바뀌면 올린다. 신뢰 판정은 지금 방식으로 견준 기록만 센다. */
const SHADOW_VERSION = 2;

/** 그림자 비교 기록(시각·차이 없음 여부). 처음 쓸 때 파일에서 읽고, 그 뒤로는 견줄 때마다 더한다. */
let shadowHistory: { at: number; ok: boolean }[] | null = null;

async function loadShadowHistory() {
  if (shadowHistory) return shadowHistory;
  const text = await readFile(shadowLog(), "utf8").catch(() => "");
  const cutoff = Date.now() - SHADOW_KEEP_MS;
  const rows = text.split("\n").filter(Boolean).flatMap((line) => {
    try {
      const row = JSON.parse(line) as { at: string; ok: boolean; v?: number };
      return [{ at: new Date(row.at).getTime(), ok: row.ok, current: row.v === SHADOW_VERSION, line }];
    } catch {
      return [];
    }
  });
  const kept = rows.filter((r) => r.at >= cutoff);
  if (kept.length < rows.length) await writeFile(shadowLog(), kept.map((r) => `${r.line}\n`).join(""));
  shadowHistory = kept.filter((r) => r.current).map(({ at, ok }) => ({ at, ok }));
  return shadowHistory;
}

/**
 * 가벼운 경로를 믿어도 되는지. 기록이 TRUST_WINDOW_MS 넘게 쌓였고, 그 기간 안에 TRUST_MIN_RUNS 번 넘게 견줬고, 차이가 한 번도 없어야 한다.
 * 전체 동기화의 비교에서 차이가 한 번이라도 나오면 바로 false 가 되어 전체 경로로 돌아간다.
 */
export async function lightSyncTrusted(now = Date.now()) {
  const history = await loadShadowHistory();
  if (!history.length || history[0].at > now - TRUST_WINDOW_MS) return false;
  const recent = history.filter((r) => r.at >= now - TRUST_WINDOW_MS);
  return recent.length >= TRUST_MIN_RUNS && recent.every((r) => r.ok);
}

/** 그림자 비교 기록. 한 줄에 동기화 한 번. */
const shadowLog = () => dataFile("sync-shadow.jsonl");
/** 끝난 칸. 가벼운 동기화는 이 칸 카드의 보관된 세션을 다시 읽지 않는다(전체 동기화가 맡는다). */
const FINAL_COLUMNS = new Set(["done", DELETED_COLUMN]);

/**
 * 가벼운 동기화(lightAgents, 바탕은 지난 동기화가 본 목록)가 지금 동기화와 같은 판단을 내리는지 견줘 기록한다.
 * 보관 기록이 쌓여도 동기화 비용이 늘지 않게 바꾸기 전, 실제 데이터로 회귀가 없는지 보려는 것이다. 카드·세션은 바꾸지 않는다.
 * 견주는 것: 끝나지 않은 카드의 사실(칸 판정 근거)·맞출 PR 라벨, 세 자동 보관(완료 카드·떼어진 하위·끝난 분배 작업)이 고를 세션,
 * 지울 루틴 카드. 지금 동기화가 목록을 읽은 뒤 가벼운 목록을 읽으므로 그 사이 바뀐 세션은 차이로 잡힐 수 있다(gapMs).
 */
export async function shadowCompare(
  paseo: PaseoApi,
  base: SeenAgents,
  full: {
    board: Awaited<ReturnType<typeof getBoard>>;
    facts: Map<string, SessionFacts>;
    labelFixes: Map<string, string[]>;
    allAgents: ListedAgent[];
    descendants: Map<string, TreeAgent[]>;
    prs: Record<string, PrInfo>;
    titles: FactsInput["titles"];
    projects: FactsInput["projects"];
    isArchived: FactsInput["isArchived"];
    gone: FactsInput["gone"];
    listedAt: number;
  },
) {
  const started = Date.now();
  const { board } = full;
  const { entries, missing, extra } = await lightAgents(paseo, board, base);
  const fastAgents: ListedAgent[] = entries.map((e) => e.agent);
  const ids = new Set(board.cards.map((c) => c.sessionId).filter((id): id is string => Boolean(id)));
  const fastDescendants = descendantsByRoot(fastAgents);
  const fast = await computeFacts(
    { agents: fastAgents.filter((a) => ids.has(a.id)), descendants: fastDescendants, board, titles: full.titles, projects: full.projects, isArchived: full.isArchived, gone: full.gone },
    false,
  );
  for (const id of missing) {
    const card = board.cards.find((c) => c.sessionId === id);
    if (card) fast.facts.set(id, { repo: card.repo ?? "", title: null, archived: false, deleted: true, pr: null });
  }
  const fastMs = Date.now() - started;

  const diffs: { kind: string; id: string; full?: unknown; fast?: unknown }[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  for (const card of board.cards) {
    if (!card.sessionId || FINAL_COLUMNS.has(card.column)) continue;
    const a = full.facts.get(card.sessionId);
    const b = fast.facts.get(card.sessionId);
    if (!same(a, b)) diffs.push({ kind: "facts", id: card.sessionId, full: a, fast: b });
    const la = full.labelFixes.get(card.sessionId);
    let lb = fast.labelFixes.get(card.sessionId);
    // 전체 경로가 방금 라벨을 고쳤으면 가벼운 목록은 고친 뒤 라벨을 읽어 「고칠 것 없음」이 된다. 그 라벨이 전체 경로가 맞춘 값이면 같은 판단이다.
    if (la && !lb && same(prUrlsOf(fastAgents.find((a) => a.id === card.sessionId)?.labels?.pr), la)) lb = la;
    if (!same(la, lb)) diffs.push({ kind: "label", id: card.sessionId, full: la, fast: lb });
  }
  const sorted = (list: string[]) => [...list].sort();
  const done = { full: { archive: [] as string[], clear: [] as string[] }, fast: { archive: [] as string[], clear: [] as string[] } };
  await archiveDoneSessions(paseo, new Map(full.allAgents.map((a) => [a.id, a])), full.descendants, done.full);
  await archiveDoneSessions(paseo, new Map(fastAgents.map((a) => [a.id, a])), fastDescendants, done.fast);
  const detached = { full: [] as string[], fast: [] as string[] };
  await archiveDetachedChildren(paseo, full.allAgents, full.isArchived, full.gone, detached.full);
  await archiveDetachedChildren(paseo, fastAgents, full.isArchived, full.gone, detached.fast);
  const dispatch = { full: [] as string[], fast: [] as string[] };
  await archiveFinishedDispatchTasks(paseo, full.allAgents, full.isArchived, full.prs, dispatch.full);
  await archiveFinishedDispatchTasks(paseo, fastAgents, full.isArchived, fast.prs, dispatch.fast);
  const routineCards = (agents: ListedAgent[]) =>
    sorted(agents.filter((a) => isRoutineLabels(a.labels) && ids.has(a.id)).map((a) => a.id));
  for (const [kind, a, b] of [
    ["done-archive", done.full.archive, done.fast.archive],
    ["done-clear", done.full.clear, done.fast.clear],
    ["detached", detached.full, detached.fast],
    ["dispatch", dispatch.full, dispatch.fast],
    ["routine", routineCards(full.allAgents), routineCards(fastAgents)],
  ] as const) {
    if (!same(sorted(a), sorted(b))) diffs.push({ kind, id: "*", full: sorted(a), fast: sorted(b) });
  }
  const line = {
    at: new Date().toISOString(),
    v: SHADOW_VERSION,
    ok: diffs.length === 0,
    gapMs: started - full.listedAt,
    fastMs,
    agents: { full: full.allAgents.length, fast: fastAgents.length, extra, missing: missing.size },
    diffs: diffs.slice(0, 20),
  };
  await mkdir(dirname(shadowLog()), { recursive: true });
  // 기록을 먼저 읽어 둔다(읽기 전에 덧붙이면 방금 줄이 두 번 들어간다).
  const history = await loadShadowHistory();
  await appendFile(shadowLog(), `${JSON.stringify(line)}\n`);
  history.push({ at: Date.now(), ok: line.ok });
  if (diffs.length) console.log(`[dispatch-board] 동기화 그림자 비교 차이 ${diffs.length}건(${diffs.map((d) => d.kind).join(", ")}) → ${shadowLog()}`);
}

type FactsInput = {
  /** 카드에 걸린 세션. */
  agents: ListedAgent[];
  descendants: Map<string, TreeAgent[]>;
  board: Awaited<ReturnType<typeof getBoard>>;
  titles: Map<string, string | null | undefined>;
  projects: Map<string, string | null | undefined>;
  isArchived: (agent: TreeAgent) => boolean;
  gone: (workspaceId: string) => Promise<boolean>;
};

/**
 * 카드에 걸린 세션마다 카드가 따를 사실(프로젝트·제목·보관·PR 상태)을 낸다. effects 가 false 면 PR 라벨 맞추기·PR 알림을 하지 않고
 * 맞출 라벨만 labelFixes 로 돌려준다(그림자 비교용).
 */
export async function computeFacts({ agents, descendants, board, titles, projects, isArchived, gone }: FactsInput, effects: boolean) {
  // 하위 세션이 연 PR 은 하위 세션 라벨에만 붙는다. 최상위 세션 라벨에 합쳐 카드·헤더·알림이 같이 보게 하되,
  // 다른 PR 브랜치로 들어가는 PR 은 뺀다(배포 코드에 들어가는 PR 만 남긴다).
  const candidates = new Map(
    agents.map((a) => {
      // 사용자가 목록에서 뺀 PR 은 하위 세션 것을 합칠 때 다시 넣지 않는다. 세션 라벨에 직접 다시 붙인 것은 그대로 둔다.
      const off = prUrlsOf(a.labels?.["pr-off"]);
      return [a.id, [...new Set([...prUrlsOf(a.labels?.pr), ...(descendants.get(a.id) ?? []).flatMap((d) => prUrlsOf(d.labels?.pr)).filter((url) => !off.includes(url))])]];
    }),
  );
  const prUrls = [...candidates.values()].flat();
  const prs = prUrls.length ? (await prStatus({ urls: prUrls })).items : {};
  const prUrlsById = new Map<string, string[]>();
  const labelFixes = new Map<string, string[]>();
  for (const a of agents) {
    const own = prUrlsOf(a.labels?.pr);
    const urls = withoutStacked(candidates.get(a.id) ?? [], prs);
    if (urls.join(" ") !== own.join(" ")) {
      labelFixes.set(a.id, urls);
      if (effects) {
        await setPrLabel(a.id, urls)
          .then(() => console.log(`[dispatch-board] PR 라벨 맞춤: ${a.id} ${urls.join(" ")}`))
          .catch((error) => console.error("[dispatch-board] PR 라벨 맞춤 실패", error instanceof Error ? error.message : error));
      }
    }
    prUrlsById.set(a.id, urls);
  }
  const userProjects = await loadProjects();
  const facts = new Map<string, SessionFacts>();
  for (const a of agents) {
    // 상태를 못 읽은 PR 이 있으면 칸을 옮기지 않는다.
    const urls = prUrlsById.get(a.id) ?? [];
    const states = urls.map((url) => prs[url]?.state);
    const pr = states.length && states.every(Boolean) ? combinedState(states as string[]) : null;
    // Paseo 워크트리 경로로는 레포를 알 수 없어 워크스페이스의 프로젝트 이름을 먼저 쓴다.
    const repo = (a.workspaceId ? projects.get(a.workspaceId) : null) || repoName(a.cwd);
    const card = board.cards.find((c) => c.sessionId === a.id);
    if (effects) notifyPrChanges(a.id, (a.workspaceId ? titles.get(a.workspaceId) : null) ?? a.title ?? card?.title ?? a.id, urls.map((url) => prs[url]));
    // 워크스페이스째 보관은 목록 누락일 수 있어 단건 조회로 확인한다.
    const workspaceArchived = !a.archivedAt && Boolean(a.workspaceId) && isArchived(a) && (await gone(a.workspaceId as string));
    facts.set(a.id, {
      repo,
      // 보관돼 워크스페이스가 목록에 없으면 카드에 적어 둔 Paseo 프로젝트 이름으로 맞춘다.
      project: await resolveProject(userProjects, a.cwd, (a.workspaceId ? projects.get(a.workspaceId) : null) || card?.repo || repo),
      title: (a.workspaceId ? titles.get(a.workspaceId) : null) ?? null,
      // 막 보관된 세션은 탭 닫기 되살리기가 처리 중일 수 있어, 잠깐 지난 뒤에야 「보관됨」으로 본다(완료로 잘못 옮기지 않게).
      // 워크스페이스째 보관은 되살리지 않으므로 바로 「보관됨」으로 본다.
      archived: a.archivedAt
        ? Date.now() - new Date(a.archivedAt).getTime() > ARCHIVE_GRACE_MS
        : workspaceArchived,
      // 세션이나 하위 세션이 아직 일하거나 답을 기다리거나 작업 예약이 걸려 있으면 PR 이 모두 머지됐어도 「완료」로 옮기지 않는다
      // 턴 끝 판정을 기다리는 중이거나 세션이 바깥 일(알림·다른 세션·CI)을 기다린다고 판정됐을 때도 같다
      // (멈추거나 예약이 풀리거나 다음 판정이 바뀐 뒤 동기화에서 옮긴다).
      pr:
        pr === "closed" ||
        (pr === "merged" && (awaitingTurnEnd(a.metadata) || keepGoingOf(a.metadata) || [a, ...(descendants.get(a.id) ?? [])].some((s) => isWorking(s) || scheduledResumeAt(s.metadata))))
          ? null
          : pr,
      prUrls: urls,
      isArchived: Boolean(a.archivedAt) || workspaceArchived,
      scheduled: Boolean(a.labels?.["paseo.schedule-id"]),
    });
  }
  return { facts, prs, labelFixes };
}

/** 분배 작업 세션이 일을 마친 뒤 이만큼 쉬면 보관한다. 머지 직후 분배 세션이 같은 세션에 마무리를 시킬 틈을 둔다. */
const DISPATCH_TASK_IDLE_MS = 30 * 60_000;
/** 끝났다는 표시가 없어도(조사만 한 세션, 중간에 그만둔 세션) 열린 PR 없이 이만큼 쉬면 보관한다(사용자 결정 2026-12-09). 이어 할 일은 새 세션이 맡는다. */
const DISPATCH_TASK_STALE_MS = 6 * 3_600_000;
const DONE_PLAN_STATUS = /^(머지|보류|보관|완료|취소)/;

/** session-keeper 플러그인 상태(세션별 턴 종료·핑 기록). 없거나 못 읽으면 빈 객체. */
async function readKeeperState(): Promise<Record<string, { pings?: number; lastTurnEndAt?: number; lastWorkEndAt?: number }>> {
  try {
    return JSON.parse(await readFile(paseoFile("session-keeper-state.json"), "utf8"));
  } catch {
    return {};
  }
}

/**
 * 분배 세션이 띄운 작업 세션(라벨 dispatch·task)을 일이 끝나고 쉬면 보관한다. 분배 세션은 계획이 끝날 때까지 며칠씩 돌아,
 * 상위 카드 「완료」 때 함께 보관하는 것만으로는 끝난 작업 세션이 사이드바에 계속 쌓인다.
 * 끝났다는 판정은 계획 표 그 ID 줄의 상태 칸(머지·보류·보관·완료·취소), 표에 줄이 없으면 세션 PR 라벨이 모두 머지·닫힘인 것이다.
 * 그 밖의 세션(조사만 한 세션, 중간에 그만둔 세션)은 열린 PR 없이 DISPATCH_TASK_STALE_MS 쉬면 보관한다. 상태를 못 읽은 PR 은 열린 것으로 본다.
 */
async function archiveFinishedDispatchTasks(
  paseo: PaseoApi,
  agents: ListedAgent[],
  isArchived: (agent: TreeAgent) => boolean,
  prs: Record<string, PrInfo>,
  /** 주면 보관하지 않고 보관할 세션 id 만 담는다(그림자 비교). */
  planned?: string[],
) {
  const keeper = await readKeeperState();
  for (const agent of agents) {
    const plan = agent.labels?.dispatch;
    const task = agent.labels?.task;
    if (!plan || !task || !parentOf(agent) || isArchived(agent)) continue;
    // session-keeper 캐시 핑 턴은 쉰 시간을 되돌리지 않는다. 핑이 아닌 마지막 턴 시각을 모르면 updatedAt 으로 잰다.
    const entry = keeper[agent.id];
    const workEndAt = entry?.lastWorkEndAt ?? (entry && !entry.pings ? entry.lastTurnEndAt : undefined) ?? (agent.updatedAt ? new Date(agent.updatedAt).getTime() : undefined);
    const idle = workEndAt ? Date.now() - workEndAt : 0;
    if (idle < DISPATCH_TASK_IDLE_MS) continue;
    // 한도로 멈춰 이어 하기를 기다리는 세션은 끝난 것이 아니다(auto-resume 이 상위에 이어 하라고 알린다).
    if (isWorking(agent) || limitStopped(agent) || descendantsOf(agents, agent.id).some((d) => isWorking(d) || limitStopped(d))) continue;
    const row = await findPlanRow(plan, task);
    const urls = prUrlsOf(agent.labels?.pr);
    const prsDone = urls.every((url) => prs[url]?.state === "MERGED" || prs[url]?.state === "CLOSED");
    const reason =
      row && DONE_PLAN_STATUS.test(row.status)
        ? `상태 ${row.status}`
        : !row && urls.length > 0 && prsDone
          ? "PR 모두 머지·닫힘"
          : idle >= DISPATCH_TASK_STALE_MS && prsDone
            ? `열린 PR 없이 ${Math.floor(idle / 3_600_000)}시간 쉼`
            : null;
    if (!reason) continue;
    if (planned) {
      planned.push(agent.id);
      continue;
    }
    try {
      if (!(await archiveIfStillIdle(paseo, agent.id))) continue;
      console.log(`[dispatch-board] 끝난 분배 작업 세션 보관: ${agent.id} ${plan} ${task} (${reason})`);
    } catch (error) {
      console.error("[dispatch-board] 끝난 분배 작업 세션 보관 실패", error instanceof Error ? error.message : error);
    }
  }
}

/** 닫힌(closed) 세션이 이만큼 그대로면 보관한다. 데몬 재시작 직후 닫혔다 다시 열리는 틈을 둔다. */
const CLOSED_ARCHIVE_MS = 10 * 60_000;

/**
 * 닫힌 하위 세션을 보관한다(사용자 결정 2026-12-18). 닫힌 세션은 사이드바에서 빠져 끝난 것처럼 보이지만, 보관되지 않으면 워크트리 정리
 * (세션이 모두 보관된 워크트리만 지운다)에서 빠져 디스크를 계속 차지한다(한 분배 세션의 하위 세션 13개가
 * 상위 연결 없이 닫힌 채 3주 남음). 최상위 세션은 데몬 재시작만으로도 닫히므로 남긴다(사용자 결정 2026-12-19). 루틴 세션(14일 뒤 따로 보관), 한도로 멈춰 이어 하기를 기다리는 세션, 작업 예약이 걸린 세션,
 * 열린 PR 이 있는 세션(보관하면 카드가 「검토」에서 「완료」로 간다), 하위 세션이 아직 일하는 세션은 남긴다.
 */
async function archiveClosedSessions(paseo: PaseoApi, agents: ListedAgent[], prs: Record<string, PrInfo>) {
  for (const agent of agents) {
    if (agent.status !== "closed" || agent.archivedAt || !parentOf(agent) || isRoutineLabels(agent.labels)) continue;
    if (!agent.updatedAt || Date.now() - new Date(agent.updatedAt).getTime() < CLOSED_ARCHIVE_MS) continue;
    if (limitStopped(agent) || scheduledResumeAt(agent.metadata)) continue;
    if (prUrlsOf(agent.labels?.pr).some((url) => prs[url]?.state !== "MERGED" && prs[url]?.state !== "CLOSED")) continue;
    if (descendantsOf(agents, agent.id).some((d) => isWorking(d) || limitStopped(d))) continue;
    try {
      if (!(await archiveIfStillIdle(paseo, agent.id))) continue;
      console.log(`[dispatch-board] 닫힌 세션 보관: ${agent.id} ${agent.title ?? ""}`);
    } catch (error) {
      console.error("[dispatch-board] 닫힌 세션 보관 실패", error instanceof Error ? error.message : error);
    }
  }
}

/** 하위 세션의 상위 세션을 metadata 에 적어 둔다(PARENT_METADATA_KEY). 만들 때 적지 못한 하위 세션을 메운다. */
async function recordParents(paseo: PaseoApi, agents: TreeAgent[]) {
  for (const agent of agents) {
    const parent = agent.labels?.["paseo.parent-agent-id"];
    if (!parent || agent.archivedAt || agent.metadata?.[PARENT_METADATA_KEY] === parent) continue;
    await paseo.agents
      .ref(agent.id)
      .setMetadata({ [PARENT_METADATA_KEY]: parent })
      .catch((error) => console.error("[dispatch-board] 상위 세션 기록 실패", error instanceof Error ? error.message : error));
  }
}

/**
 * 상위 세션이 사이드바·Paseo 자동 보관 등 플러그인 밖에서(워크스페이스째 포함) 보관돼 떼어진 하위 세션(라벨 없이 metadata 로만
 * 이어진 세션)을 쉴 때 보관한다. 탭 닫기 되살리기가 상위 세션을 되살릴 수 있어 상위가 보관된 지 ARCHIVE_GRACE_MS 가 지난 뒤에만 한다.
 * 보관한 뒤 기록을 지워, 사용자가 나중에 보관을 풀고 이어 하면 다시 보관하지 않는다.
 */
async function archiveDetachedChildren(
  paseo: PaseoApi,
  agents: TreeAgent[],
  isArchived: (agent: TreeAgent) => boolean,
  gone: (workspaceId: string) => Promise<boolean>,
  /** 주면 보관하지 않고 보관할 세션 id 만 담는다(그림자 비교). */
  plan?: string[],
) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  for (const agent of agents) {
    const parentId = agent.metadata?.[PARENT_METADATA_KEY];
    if (isArchived(agent) || typeof parentId !== "string" || agent.labels?.["paseo.parent-agent-id"]) continue;
    const parent = byId.get(parentId);
    if (!parent) continue;
    // 워크스페이스째 보관된 상위 세션은 되살리지 않으므로 기다리지 않는다.
    if (
      parent.archivedAt
        ? Date.now() - new Date(parent.archivedAt).getTime() <= ARCHIVE_GRACE_MS
        : !(parent.workspaceId && isArchived(parent) && (await gone(parent.workspaceId)))
    )
      continue;
    if (isWorking(agent) || descendantsOf(agents, agent.id).some(isWorking)) continue;
    if (plan) {
      plan.push(agent.id);
      continue;
    }
    try {
      if (!(await archiveIfStillIdle(paseo, agent.id))) continue;
      await paseo.agents.ref(agent.id).setMetadata({ [PARENT_METADATA_KEY]: null });
      console.log(`[dispatch-board] 떼어진 하위 세션 보관: ${agent.id} (상위 ${parentId})`);
    } catch (error) {
      console.error("[dispatch-board] 떼어진 하위 세션 보관 실패", error instanceof Error ? error.message : error);
    }
  }
}

/**
 * 「완료」로 들어온 카드의 세션을 「세션 보관」으로 한 번 보관한다(되살리기에서 빠진다).
 * 돌고 있는 세션은 끝난 뒤 다음 동기화에서, 같은 세션의 다른 카드가 아직 「완료」 밖이면 그 카드도 끝날 때까지 미룬다.
 * 들어오는 순간에만 예약하므로, 나중에 직접 보관을 풀고 이어 하는 세션은 다시 보관하지 않는다.
 * 하위 세션도 같이 보관하고, 하위 세션이 돌고 있거나 답을 기다리면 끝날 때까지 미룬다.
 */
async function archiveDoneSessions(
  paseo: PaseoApi,
  agents: Map<string, TreeAgent>,
  descendants: Map<string, TreeAgent[]>,
  /** 주면 보관·표시 지우기를 하지 않고 할 일만 담는다(그림자 비교). */
  plan?: { archive: string[]; clear: string[] },
) {
  const board = await getBoard(paseo);
  const clear: string[] = [];
  for (const card of board.cards) {
    if (!card.archivePending) continue;
    const agent = card.sessionId ? agents.get(card.sessionId) : undefined;
    if (card.column !== "done" || !agent || agent.archivedAt) {
      clear.push(card.id);
      continue;
    }
    // 돌고 있거나 답을 기다리는(질문·권한) 세션은 끝날 때까지 미룬다.
    const children = descendants.get(agent.id) ?? [];
    if (isBusy(agent) || children.some(isBusy)) continue;
    if (board.cards.some((o) => o.id !== card.id && o.sessionId === card.sessionId && o.column !== "done" && o.column !== DELETED_COLUMN)) continue;
    if (plan) {
      plan.archive.push(agent.id);
      clear.push(card.id);
      continue;
    }
    try {
      if (!(await archiveIfStillIdle(paseo, agent.id))) continue;
      console.log(`[dispatch-board] 완료 카드 세션 보관: ${agent.id} ${card.title}${children.length ? ` (하위 ${children.length})` : ""}`);
      clear.push(card.id);
    } catch (error) {
      console.error("[dispatch-board] 완료 카드 세션 보관 실패", error instanceof Error ? error.message : error);
    }
  }
  if (plan) plan.clear.push(...clear);
  else await clearArchivePending(paseo, clear);
}
