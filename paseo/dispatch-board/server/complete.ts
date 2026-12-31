import type { PaseoApi } from "./paseo-api";
import { BOARD_COLUMNS, DELETED_COLUMN, isRoutineLabels } from "../shared/contracts";
import { completeCard, getBoard } from "./board";
import { expandHome } from "./core/system";
import { cli } from "./exec";
import { archiveSession } from "./sessions";
import { listAllAgents } from "./list-all";

/** 워크트리에 남은 일: 커밋 안 한 변경, 푸시 안 한 커밋. 없으면 null. */
async function leftovers(dir: string): Promise<string | null> {
  const reasons: string[] = [];
  try {
    const status = (await cli("git", ["-C", dir, "status", "--porcelain"])).trim();
    if (status) reasons.push(`커밋 안 한 변경 ${status.split("\n").length}개`);
  } catch {
    return null; // git 이 아니면 지울 워크트리도 아니다.
  }
  let ahead = 0;
  try {
    ahead = Number((await cli("git", ["-C", dir, "rev-list", "--count", "@{u}..HEAD"])).trim());
  } catch {
    // 올린 적 없는 브랜치: 기본 브랜치보다 앞선 커밋을 센다.
    try {
      ahead = Number((await cli("git", ["-C", dir, "rev-list", "--count", "origin/HEAD..HEAD"])).trim());
    } catch {
      ahead = 0;
    }
  }
  if (ahead > 0) reasons.push(`푸시 안 한 커밋 ${ahead}개`);
  return reasons.length ? reasons.join(", ") : null;
}

export async function completeWork(paseo: PaseoApi, input: { cardId?: string; agentId?: string; force?: boolean }) {
  const before = await getBoard(paseo);
  const card = input.cardId ? before.cards.find((c) => c.id === input.cardId) : before.cards.find((c) => c.sessionId && c.sessionId === input.agentId);
  const agentId = input.agentId ?? card?.sessionId ?? null;

  let workspaceArchived = false;
  if (agentId) {
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent ?? null;
    const workspaceId = agent?.workspaceId ?? null;
    let workspace: { kind: string; dir: string } | null = null;
    if (workspaceId) {
      const ws = await paseo.workspaces
        .ref(workspaceId)
        .refresh()
        .catch(() => null);
      if (ws && ws.workspaceKind === "worktree" && ws.workspaceDirectory) workspace = { kind: ws.workspaceKind, dir: expandHome(ws.workspaceDirectory) };
    }
    // 같은 워크스페이스에 다른 살아 있는 세션이 있으면 워크스페이스는 두고 세션만 보관한다.
    let shared = false;
    if (workspace && workspaceId) {
      const { entries } = await listAllAgents(paseo);
      shared = entries.some(({ agent: a }) => a.id !== agentId && a.workspaceId === workspaceId && !a.background && !a.archivedAt);
    }
    if (workspace && !shared && !input.force) {
      const reason = await leftovers(workspace.dir);
      if (reason) return { board: before, done: false, workspaceArchived: false, needsConfirm: `워크트리에 ${reason}가 남아 있습니다` };
    }
    if (agent && !agent.archivedAt) await archiveSession(paseo, { agentId });
    if (workspace && workspaceId && !shared) {
      // 0.22 부터 Paseo 는 커밋 안 한 변경·플러그인 경고가 있으면 보관을 막는다. 남은 일은 위에서 이미 확인했고
      // 카드는 바로 아래에서 완료로 옮기므로 강제로 보관한다(막히면 archivedAt 만 비고 오류 없이 지나간다).
      const result = await paseo.workspaces.archive(workspaceId, { force: true });
      if (result.error) throw new Error(`세션은 보관했지만 워크스페이스 보관에 실패했습니다: ${result.error}`);
      workspaceArchived = Boolean(result.archivedAt);
    }
  }
  const board = card ? await completeCard(paseo, card.id) : before;
  return { board, done: true, workspaceArchived, needsConfirm: null };
}

/**
 * 워크스페이스 보관 전 검사(workspace.archive.before): 이 워크스페이스 세션에 묶인 보드 카드가 아직 완료가 아니면 경고한다.
 * 경고가 있으면 Paseo 는 사용자가 강제로 보관할 때까지 보관을 막는다. 「완료」 버튼(completeWork)은 강제로 보관해 이 검사를 건너뛴다.
 */
export async function archiveWarnings(paseo: PaseoApi, workspaceId: string) {
  const { entries } = await listAllAgents(paseo);
  // 루틴·백그라운드 세션은 빼서 예약 작업의 자동 보관(autoArchive)을 막지 않는다.
  const sessions = new Set(
    entries.flatMap(({ agent }) => (agent.workspaceId === workspaceId && !agent.background && !isRoutineLabels(agent.labels) ? [agent.id] : [])),
  );
  const open = (await getBoard(paseo)).cards.filter(
    (c) => c.sessionId && sessions.has(c.sessionId) && c.column !== "done" && c.column !== DELETED_COLUMN,
  );
  if (!open.length) return [];
  const column = (id: string) => BOARD_COLUMNS.find((c) => c.id === id)?.title ?? id;
  const list = open.map((c) => `「${c.title}」(${column(c.column)})`).join(", ");
  return [{ code: "dispatch-board.open-card", message: `보드에 아직 완료되지 않은 카드가 있습니다: ${list}. 완료 처리 없이 보관하면 카드가 보드에 남습니다.` }];
}
