import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { PaseoApi } from "./paseo-api";
import { addCardSession, cardAttachments, dropStartedCard, getBoard, PARENT_METADATA_KEY, setScheduleError, takeDueStarts } from "./board";
import { PASEO } from "./core/system";
import { cli } from "./exec";
import { OTHER_PROJECT_ID } from "../shared/contracts";
import { fileName } from "../shared/paths";
import { notify, notifyAgent } from "./notify";
import { ensureOtherDir, PROJECT_METADATA_KEY } from "./projects";
import { listAllAgents, listAllWorkspaces } from "./list-all";

/** 카드에서 만든 세션 표시. 세션 자동 카드(addSessionCard)가 이 값을 보고 중복 카드를 만들지 않는다. */
export const CARD_METADATA_KEY = "dispatch-board.card";

/** 사용자 작업 세션 기본값(작업 세션 정책의 start_session 대응). */
const PROVIDER = "claude/opus";
const MODE = "auto";
const THINKING = "medium";
/** 모델에 이미지로도 보낼 수 있는 형식. 모든 첨부는 파일 경로로도 보낸다. */
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export async function listArchivedSessions(paseo: PaseoApi) {
  const [{ entries }, workspaces] = await Promise.all([
    listAllAgents(paseo, { filter: { includeArchived: true } }),
    // 보관된 워크스페이스는 목록에 없어 그 세션은 project 가 null 이 된다(화면은 경로로 대신한다).
    listAllWorkspaces(paseo),
  ]);
  const projects = new Map(workspaces.entries.map((w) => [w.id, w.projectDisplayName]));
  const sessions = entries
    .map(({ agent }) => agent)
    .filter((a) => a.archivedAt && !a.background && !a.internal && !a.labels?.["paseo.parent-agent-id"])
    .sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""))
    .slice(0, 30)
    .map((a) => ({
      id: a.id,
      title: a.title ?? fileName(a.cwd),
      cwd: a.cwd,
      project: (a.workspaceId ? projects.get(a.workspaceId) : null) ?? null,
      archivedAt: a.archivedAt as string,
    }));
  return { sessions };
}

/** origin 의 기본 브랜치(origin/HEAD). 못 읽으면 origin/main. */
async function defaultBase(cwd: string) {
  try {
    const ref = (await cli("git", ["-C", cwd, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"])).trim();
    return ref || "origin/main";
  } catch {
    return "origin/main";
  }
}

/** 브랜치 → 그 브랜치가 체크아웃된 워크트리 폴더(git worktree list --porcelain). */
async function checkedOutBranches(cwd: string) {
  const map = new Map<string, string>();
  try {
    const out = await cli("git", ["-C", cwd, "worktree", "list", "--porcelain"]);
    let path = "";
    for (const line of out.split("\n")) {
      if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
      else if (line.startsWith("branch refs/heads/")) map.set(line.slice("branch refs/heads/".length), path);
    }
  } catch {
    // git 이 아니면 비워 둔다.
  }
  return map;
}

export async function listBaseOptions({ cwd }: { cwd: string }) {
  const [defaultBranch, checkedOut] = await Promise.all([defaultBase(cwd), checkedOutBranches(cwd)]);
  let prs: { number: number; title: string; branch: string; author: string; worktreePath: string | null }[] = [];
  try {
    const out = await cli("gh", ["pr", "list", "--state", "open", "--limit", "20", "--json", "number,title,headRefName,author"], { cwd });
    prs = (JSON.parse(out) as { number: number; title: string; headRefName: string; author: { login: string } }[]).map((pr) => ({
      number: pr.number,
      title: pr.title,
      branch: pr.headRefName,
      author: pr.author?.login ?? "",
      worktreePath: checkedOut.get(pr.headRefName) ?? null,
    }));
  } catch (error) {
    console.error("[dispatch-board] 열린 PR 목록 실패", error instanceof Error ? error.message : error);
  }
  return { defaultBranch, prs };
}

type StartBase = { kind: "default" } | { kind: "pr"; number: number };

function worktreeSource(input: { cwd: string; projectId?: string }, base: StartBase | undefined, defaultBranch: string) {
  if (base?.kind === "pr") {
    // PR 브랜치를 그대로 체크아웃한다. 이 워크트리의 커밋이 그 PR 로 올라간다.
    return {
      kind: "worktree" as const,
      cwd: input.cwd,
      projectId: input.projectId,
      action: "checkout" as const,
      checkoutSource: { kind: "change_request" as const, forge: "github", number: base.number },
    };
  }
  return { kind: "worktree" as const, cwd: input.cwd, projectId: input.projectId, action: "branch-off" as const, baseBranch: defaultBranch };
}

export async function startCardSession(
  paseo: PaseoApi,
  input: { cardId: string; cwd: string; projectId?: string; isolation: "worktree" | "directory"; base?: StartBase; prompt: string; project?: string | null },
) {
  // 「기타」 폴더는 git 레포가 아닐 수 있어 워크트리를 따지 않는다.
  if (input.project === null) input = { ...input, cwd: await ensureOtherDir(), projectId: undefined, isolation: "directory", base: undefined };
  const title = input.prompt.split("\n")[0].slice(0, 80);
  // 같은 브랜치는 워크트리 두 곳에서 체크아웃할 수 없다. PR 브랜치가 이미 어느 워크트리에 있으면 그 폴더에서 연다.
  let existing: string | null = null;
  if (input.isolation === "worktree" && input.base?.kind === "pr") {
    const { prs } = await listBaseOptions({ cwd: input.cwd });
    existing = prs.find((pr) => pr.number === (input.base as { number: number }).number)?.worktreePath ?? null;
  }
  const source = existing
    ? { kind: "directory" as const, path: existing }
    : input.isolation === "worktree"
      ? worktreeSource(input, input.base, await defaultBase(input.cwd))
      : { kind: "directory" as const, path: input.cwd, projectId: input.projectId };
  const files = await cardAttachments(paseo, input.cardId);
  const images = await Promise.all(
    files
      .filter((f) => IMAGE_TYPES.has(f.mimeType))
      .map(async (f) => ({ data: (await readFile(f.path)).toString("base64"), mimeType: f.mimeType })),
  );
  // 이미지도 경로를 함께 보낸다. 첫 메시지 글에 경로가 남아야 채팅에서 썸네일을 다시 그릴 수 있다(client/card-message.tsx).
  const uploads = files.map((f) => ({ type: "uploaded_file" as const, id: f.id, fileName: f.name, mimeType: f.mimeType, size: f.size, path: f.path }));
  const card = (await getBoard(paseo)).cards.find((c) => c.id === input.cardId);
  // 카드의 PR(보안 패치 PR 카드 등)을 세션 `pr` 라벨로 넘긴다. 없으면 카드 동기화가 카드의 PR 기록을 지운다.
  const prUrls = card?.prUrls ?? [];
  const unsaid = prUrls.filter((url) => !input.prompt.includes(url));
  const prompt = unsaid.length ? `${input.prompt}\n\nPR: ${unsaid.join(" ")}` : input.prompt;
  const parent = card?.parentId ? await prepareParent(paseo, card.parentId) : null;
  const workspace = await paseo.workspaces.create({ title, source });
  const agent = await workspace.agents.create({
    config: { provider: PROVIDER, modeId: MODE, thinkingOptionId: THINKING },
    prompt: parent ? `${prompt}\n\n상위 세션: 「${parent.title}」(${parent.id}). 같은 일의 앞선 맥락은 mcp__paseo__get_agent_activity 로 그 세션 대화를 읽어 확인합니다.` : prompt,
    labels: { ...(prUrls.length ? { pr: prUrls.join(" ") } : {}), ...(parent ? { "paseo.parent-agent-id": parent.id } : {}) },
    images: images.length ? images : undefined,
    attachments: uploads.length ? uploads : undefined,
    metadata: {
      [CARD_METADATA_KEY]: input.cardId,
      ...(input.project === undefined ? {} : { [PROJECT_METADATA_KEY]: input.project ?? OTHER_PROJECT_ID }),
      ...(parent ? { [PARENT_METADATA_KEY]: parent.id } : {}),
    },
  });
  if (!parent) {
    const board = await addCardSession(paseo, { cardId: input.cardId, sessionId: agent.id, project: input.project });
    return { agentId: agent.id, board };
  }
  // 상위 세션이 관리 현황을 고칠 수 있게 무엇을 맡겼는지 알린다. 돌고 있으면 턴이 끝난 뒤 받는다.
  await paseo.agents
    .ref(parent.id)
    .send(
      `[하위 세션 시작] 작업 보드 카드로 이 세션의 하위 세션 ${agent.id} 를 새 워크트리에서 시작했습니다. 맡긴 일은 아래와 같습니다. 진행 상태·관리 현황에 반영하세요.\n\n${input.prompt}`,
      { activeTurnBehavior: "queue" },
    )
    .catch((error) => console.error("[dispatch-board] 상위 세션 알림 실패", error instanceof Error ? error.message : error));
  // 카드는 지운다. 하위 세션은 상위 세션 카드 아래 줄로 보인다.
  const board = await dropStartedCard(paseo, input.cardId);
  return { agentId: agent.id, board };
}

/** 하위 세션을 붙일 상위 세션. 보관돼 있으면 먼저 되살린다(보관된 상위 아래 하위는 곧 다시 보관된다). */
async function prepareParent(paseo: PaseoApi, parentId: string) {
  const handle = paseo.agents.ref(parentId);
  const current = (await handle.refresh())?.agent;
  if (!current) throw new Error("상위 세션을 찾지 못했습니다. 지워졌을 수 있습니다.");
  await unarchiveSession(paseo, { agentId: parentId });
  return { id: parentId, title: current.title ?? "상위 세션" };
}

/**
 * 예약 시각이 지난 카드로 새 세션을 연다. 첫 메시지는 그때의 카드 제목·메모다. 실패하면 이유를 카드에 남긴다.
 * 03~08시(로컬)에는 열지 않고 08시 뒤 점검에서 연다(자동 이어하기와 같은 이유: 13시 사용량 초기화 유지).
 * 열 카드가 있었으면 true.
 */
export async function startDueCards(paseo: PaseoApi, now = Date.now()): Promise<boolean> {
  const hour = new Date(now).getHours();
  if (hour >= 3 && hour < 8) return false;
  const cards = await takeDueStarts(now);
  for (const card of cards) {
    const { at: _at, ...start } = card.scheduledStart;
    const prompt = [card.title.trim(), card.body.trim()].filter(Boolean).join("\n\n");
    try {
      if (!prompt) throw new Error("카드 제목이 비어 있습니다.");
      const { agentId } = await startCardSession(paseo, { cardId: card.id, ...start, prompt });
      console.log(`[dispatch-board] 예약한 카드로 세션 시작: ${card.id} → ${agentId}`);
      notifyAgent(agentId, "예약한 카드로 세션을 시작했습니다", card.title, `scheduled-start:${card.id}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[dispatch-board] 예약 시작 실패", card.id, message);
      notify({ title: "예약한 카드로 세션을 시작하지 못했습니다", body: `${card.title} — ${message}`, key: `scheduled-start:${card.id}` });
      await setScheduleError(paseo, card.id, message).catch(() => undefined);
    }
  }
  return cards.length > 0;
}

/** 이 표시가 있으면 보관을 되살리지 않는다(플러그인 「세션 보관」이 남긴다). */
export const ARCHIVE_INTENT_KEY = "dispatch-board.archive-intent";

export interface TreeAgent {
  id: string;
  status: string;
  archivedAt?: string | null;
  workspaceId?: string | null;
  parentAgentId?: string | null;
  labels?: Record<string, string>;
  metadata?: Record<string, unknown>;
  pendingPermissions?: unknown[] | null;
  backgroundWork?: { count: number } | null;
}

/** 상위 세션 id. 상위 세션 보관 때 떼어져 라벨이 지워진 하위 세션은 플러그인이 적어 둔 metadata 로 찾는다. */
export function parentOf(agent: TreeAgent) {
  const recorded = agent.metadata?.[PARENT_METADATA_KEY];
  return agent.parentAgentId || agent.labels?.["paseo.parent-agent-id"] || (typeof recorded === "string" ? recorded : null);
}

/** id 아래 하위 세션(손자 포함). 깊은 것부터 둔다. */
export function descendantsOf<T extends TreeAgent>(agents: T[], id: string) {
  const out: T[] = [];
  const queue = [id];
  const seen = new Set(queue);
  for (let current = queue.shift(); current; current = queue.shift()) {
    for (const agent of agents) {
      if (seen.has(agent.id) || parentOf(agent) !== current) continue;
      seen.add(agent.id);
      out.push(agent);
      queue.push(agent.id);
    }
  }
  return out.reverse();
}

export async function archiveSession(paseo: PaseoApi, { agentId }: { agentId: string }) {
  // Paseo 는 상위 세션을 보관할 때 다른 워크스페이스에 있거나 탭이 열린 하위 세션을 보관하지 않고 떼어 내
  // 독립 세션으로 남긴다. 하위 세션을 깊은 것부터 먼저 보관해 떼어지지 않게 한다.
  // 탭 닫기 되살리기는 하위 세션을 건드리지 않아 「세션 보관」 표시 없이 보관한다.
  const { entries } = await listAllAgents(paseo);
  for (const child of descendantsOf(entries.map((e) => e.agent), agentId)) {
    if (!child.archivedAt) await paseo.agents.ref(child.id).archive();
  }
  const handle = paseo.agents.ref(agentId);
  await handle.setMetadata({ [ARCHIVE_INTENT_KEY]: true });
  try {
    await handle.archive();
  } catch (error) {
    // 보관이 실패하면 표시를 지운다. 남아 있으면 다음 탭 닫기를 한 번 되살리지 않는다.
    await handle.setMetadata({ [ARCHIVE_INTENT_KEY]: null }).catch(() => undefined);
    throw error;
  }
  return { ok: true as const };
}

export async function unarchiveSession(paseo: PaseoApi, { agentId }: { agentId: string }) {
  const handle = paseo.agents.ref(agentId);
  if ((await handle.refresh())?.agent.archivedAt) await handle.unarchive();
  return { ok: true as const };
}

/**
 * 보관 안 된 워크스페이스 id. 보관된 워크스페이스는 목록에서 빠진다.
 * 세션 목록을 받은 뒤에 불러야 한다. 그 사이 새로 생긴 세션의 워크스페이스가 이 목록에 없어 보관으로 오판되지 않게 한다.
 */
export async function liveWorkspaceIds(paseo: PaseoApi) {
  return liveIdsOf(await listAllWorkspaces(paseo, { filter: { includeBackground: true, includeInternal: true } }));
}

/** 보관을 시작한(archivingAt) 워크스페이스 id. 활성 목록은 보관이 끝나야 빠지므로 그 사이를 구독(live.ts)으로 메운다. */
const archivingWorkspaces = new Set<string>();

export function noteWorkspaceArchiving(workspaceId: string, archiving: boolean) {
  if (archiving) archivingWorkspaces.add(workspaceId);
  else archivingWorkspaces.delete(workspaceId);
}

/** 끝까지 모은 워크스페이스 목록(listAllWorkspaces)에서 보관 중이 아닌 워크스페이스 id. */
export function liveIdsOf(list: Awaited<ReturnType<typeof listAllWorkspaces>>) {
  const live = new Set(list.entries.filter((w) => !w.archivingAt).map((w) => w.id));
  for (const id of live) goneWorkspaces.delete(id); // 보관을 푼 워크스페이스는 기억에서 지운다.
  return live;
}

/** 단건 조회로 보관이 확인된 워크스페이스. 보관된 워크스페이스는 늘기만 하므로 매번 다시 조회하지 않게 기억한다. */
const goneWorkspaces = new Set<string>();

/**
 * 보관 안 된 워크스페이스 목록에 없는 워크스페이스가 정말 보관됐는지. 목록에서 빠진 이유가 페이지 사이 순서 변화일 수 있어 단건 조회로
 * 확인하고, 확인된 것은 기억한다(다시 목록에 나타나면 liveIdsOf 가 지운다).
 */
export async function absentWorkspaceGone(paseo: PaseoApi, workspaceId: string) {
  if (goneWorkspaces.has(workspaceId)) return true;
  const gone = await workspaceGone(paseo, workspaceId);
  if (gone) goneWorkspaces.add(workspaceId);
  return gone;
}

/**
 * 보관된 세션인지. 워크스페이스째 보관(사이드바, Paseo 머지 후 자동 보관)하면 세션의 archivedAt 은 비어 있으므로
 * 보관 안 된 워크스페이스 목록(liveWorkspaceIds)에 없는 워크스페이스의 세션도 보관된 것으로 친다.
 */
export function isArchivedIn(live: ReadonlySet<string>) {
  return (agent: { archivedAt?: string | null; workspaceId?: string | null }) =>
    Boolean(agent.archivedAt) || Boolean(agent.workspaceId && !live.has(agent.workspaceId));
}

/** 세션이 살아 있는지(지워지지도, 세션·워크스페이스째 보관되지도 않음). 상위 세션에 자동으로 보내기 전에 본다. */
export async function isLiveAgent(paseo: PaseoApi, agentId: string) {
  const agent = (await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent;
  if (!agent || agent.archivedAt) return false;
  return !(await workspaceGone(paseo, agent.workspaceId));
}

/**
 * 워크스페이스째 보관됐는지 단건 조회로 확인한다. 보관됐거나 없으면 null 이 온다. 조회 실패는 보관이 아닌 것으로 본다.
 * 목록은 여러 페이지를 읽는 사이 순서가 바뀌면 워크스페이스를 빠뜨릴 수 있어, 세션을 보관하게 되는 판정은 이것으로 다시 확인한다.
 */
export async function workspaceGone(paseo: PaseoApi, workspaceId: string | null | undefined) {
  if (!workspaceId) return false;
  const workspace = await paseo.workspaces
    .ref(workspaceId)
    .refresh()
    .catch(() => undefined);
  return workspace === null || Boolean(workspace?.archivingAt);
}

/** 보관 id 목록의 hash(순서와 상관없이 같은 목록이면 같다). */
export function archivedHash(ids: readonly string[]) {
  return createHash("sha1").update([...ids].sort().join("\n")).digest("hex");
}

/**
 * 세션 단위로 보관된 세션 id. 보관 기록은 늘기만 하고(700개·약 2MB) 보관된 세션은 바뀌지 않으므로, 전체 목록은 처음 한 번만 읽고
 * 그 뒤에는 기억한 것에 더한다. 더하는 길은 둘이다: 세션 업데이트 구독(noteArchived)과, 지난번엔 보관 안 됐는데 이번 목록에 없는 세션의
 * 단건 조회. 보관이 풀린 세션은 매번 읽는 보관 안 된 목록에 있으므로 뺀다.
 */
const archivedIds = new Set<string>();
/** 보관 안 된 목록에서 본 세션 id. 목록에서 사라지면 보관·삭제를 확인할 때까지 남긴다. */
const seenLive = new Set<string>();
let archivedFill: Promise<void> | null = null;

/** 세션이 보관됐거나 풀렸거나 지워졌음(archived 가 null)을 적는다. */
export function noteArchived(agentId: string, archived: boolean | null) {
  if (archived) archivedIds.add(agentId);
  else archivedIds.delete(agentId);
  if (archived === null) seenLive.delete(agentId);
}

/** 구독을 걸지 못해 보관 알림을 놓쳤을 수 있을 때 부른다. 다음 조회가 전체 목록을 다시 읽는다. */
export function forgetArchivedFill() {
  archivedFill = null;
}

/** 보관 포함 전체 목록을 기억에 더한다. 전체 동기화(watch.ts)가 읽은 목록도 넘겨 빠진 것을 메운다. */
export function noteAllAgents(entries: readonly { agent: TreeAgent }[]) {
  for (const { agent } of entries) (agent.archivedAt ? archivedIds : seenLive).add(agent.id);
}

export async function listArchivedIds(paseo: PaseoApi, input: { hash?: string } = {}) {
  archivedFill ??= listAllAgents(paseo, { filter: { includeArchived: true } }).then(({ entries }) => noteAllAgents(entries));
  const fill = archivedFill;
  await fill.catch((error) => {
    if (archivedFill === fill) archivedFill = null;
    throw error;
  });
  // 워크스페이스째 보관된 세션은 워크스페이스 전체 목록(약 0.8MB) 대신 활성 워크스페이스의 세션 목록과 견줘 가른다.
  // 활성 목록을 나중에 읽어야 그 사이 새로 생긴 세션을 보관으로 오판하지 않는다.
  const agents = (await listAllAgents(paseo)).entries.map((e) => e.agent);
  const active = new Set((await listAllAgents(paseo, { scope: "active" })).entries.map((e) => e.agent.id));
  const suspects = agents.filter((a) => a.workspaceId && (!active.has(a.id) || archivingWorkspaces.has(a.workspaceId)));
  const suspectIds = new Set(suspects.map((a) => a.id));
  for (const a of agents) if (a.workspaceId && !suspectIds.has(a.id)) goneWorkspaces.delete(a.workspaceId); // 보관을 푼 워크스페이스는 기억에서 지운다.
  const live = new Set(agents.map((a) => a.id));
  for (const id of live) {
    archivedIds.delete(id);
    seenLive.add(id);
  }
  await Promise.all(
    [...seenLive].filter((id) => !live.has(id)).map(async (id) => {
      if (!archivedIds.has(id)) {
        const agent = (await paseo.agents.ref(id).refresh())?.agent;
        // 여러 페이지를 읽는 사이 목록에서 빠졌을 뿐이면 그대로 둔다.
        if (agent && !agent.archivedAt) return;
        if (agent) archivedIds.add(id);
      }
      seenLive.delete(id);
    }),
  );
  // 활성 목록에 없다는 것만으로 워크스페이스째 보관으로 본 세션은, 두 목록을 읽는 사이 빠진 것일 수 있어 워크스페이스를 다시 확인한다.
  // 화면 표시용이라 확인된 것은 기억해 쓰고(틀려도 다음 조회에 바로잡힌다), 워크스페이스별로 한 번만 병렬로 확인한다.
  const confirmed = new Set<string>();
  await Promise.all([...new Set(suspects.map((a) => a.workspaceId as string))].map(async (id) => (await absentWorkspaceGone(paseo, id)) && confirmed.add(id)));
  const ids = [...new Set([...archivedIds, ...suspects.filter((a) => confirmed.has(a.workspaceId as string)).map((a) => a.id)])];
  const hash = archivedHash(ids);
  return input.hash === hash ? { ids: [], hash, unchanged: true } : { ids, hash };
}

/** 데스크톱 앱에서 세션을 연다. 플러그인 화면이 못 찾는 세션(숨은 워크스페이스)도 열린다. */
export async function openSession({ agentId }: { agentId: string }) {
  await cli(PASEO, ["agent", "open", agentId]);
  return { ok: true as const };
}
