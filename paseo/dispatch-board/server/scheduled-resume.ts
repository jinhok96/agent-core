import type { PaseoApi } from "./paseo-api";
import { SCHEDULED_RESUME_KEY, scheduledResumeAt } from "../shared/contracts";
import { liveRootOf, sendResume, type ListedEntries } from "./auto-resume";
import { notifyAgent } from "./notify";
import { isArchivedIn, liveWorkspaceIds, parentOf, workspaceGone } from "./sessions";
import { listAllAgents } from "./list-all";

export const SCHEDULED_RESUME_PROMPT =
  "[scheduled-resume] 예약한 작업 시각이 되어 자동으로 이어 합니다. 멈춰 두었던 작업을 이어서 진행하세요.";

/** 작업 예약을 정하거나(at) 지운다(null). 지금 돌고 있는 턴은 건드리지 않는다. 하위 세션에는 걸지 않는다(이어 하기는 상위 세션이 맡는다). */
export async function setScheduledResume(paseo: PaseoApi, { agentId, at }: { agentId: string; at: string | null }) {
  if (at && Number.isNaN(Date.parse(at))) throw new Error("예약 시각을 읽지 못했습니다.");
  if (at) {
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (agent && parentOf(agent)) throw new Error("하위 세션에는 작업 예약을 걸지 않습니다. 이어 하기는 상위 세션이 맡으니 상위 세션에 예약하세요.");
  }
  await paseo.agents.ref(agentId).setMetadata({ [SCHEDULED_RESUME_KEY]: at ? { at } : null });
  return { ok: true as const };
}

/** 세션에 메시지를 보낸다. 돌고 있는 턴은 끊지 않고 그 뒤에 줄 세운다. */
export async function queueSessionMessage(paseo: PaseoApi, { agentId, text }: { agentId: string; text: string }) {
  await paseo.agents.ref(agentId).send(text, { activeTurnBehavior: "queue" });
  return { ok: true as const };
}

/**
 * 작업 예약 시각이 지난 세션에 이어 하기 메시지를 보내고 예약을 지운다. 한도 에러로 멈춘 하위 세션은 메시지에 적어 상위 세션이 이어 가게 한다.
 * 하위 세션에 남은 예약(하위 세션 예약을 막기 전에 건 것)은 그 최상위 세션에 보낸다.
 * 아직 돌고 있거나 답을 기다리는 세션은 끝날 때까지 다음 점검으로 미룬다. 보관된 세션은 예약만 지운다.
 * 03~08시(로컬)에는 보내지 않고 08시 뒤 점검에서 보낸다(자동 이어하기와 같은 이유: 13시 사용량 초기화 유지).
 * listed 는 방금 읽은 보관 안 된 세션 목록으로, 다룰 세션이 있는지만 본다. 있으면 목록을 새로 읽어 다루고 true 를 돌려준다.
 */
export async function resumeScheduledSessions(paseo: PaseoApi, listed: ListedEntries, now = Date.now()): Promise<boolean> {
  const hour = new Date(now).getHours();
  if (hour >= 3 && hour < 8) return false;
  if (!listed.some((e) => scheduledResumeAt(e.agent.metadata))) return false;
  const { entries } = await listAllAgents(paseo);
  const archived = isArchivedIn(await liveWorkspaceIds(paseo));
  // 보관된 세션(워크스페이스째 보관 포함)은 이어 받을 상위 세션·하위 세션 목록에서 뺀다.
  const live = entries.map((e) => e.agent).filter((a) => !archived(a));
  const byId = new Map(live.map((a) => [a.id, a]));
  // 상위·하위에 예약이 같이 남아 있어도 한 루트에는 한 번만 보낸다.
  const resumed = new Set<string>();
  for (const { agent } of entries) {
    const at = scheduledResumeAt(agent.metadata);
    if (!at) continue;
    const handle = paseo.agents.ref(agent.id);
    // 목록 누락으로 오판해 살아 있는 세션의 예약을 지우지 않게, 워크스페이스째 보관은 단건 조회로 다시 확인한다.
    if (agent.archivedAt || (archived(agent) && (await workspaceGone(paseo, agent.workspaceId)))) {
      await handle.setMetadata({ [SCHEDULED_RESUME_KEY]: null }).catch(() => undefined);
      continue;
    }
    if (Date.parse(at) > now) continue;
    const root = liveRootOf(agent, byId);
    if (resumed.has(root.id)) {
      await handle.setMetadata({ [SCHEDULED_RESUME_KEY]: null }).catch(() => undefined);
      continue;
    }
    if (root.status === "running" || root.status === "initializing" || (root.pendingPermissions?.length ?? 0) > 0) continue;
    // 먼저 지우고 보낸다(지우기에 실패하면 보내지 않아 같은 메시지가 반복되지 않는다). 보내기에 실패하면 예약을 되돌려 다음 점검에 다시 보낸다.
    try {
      await handle.setMetadata({ [SCHEDULED_RESUME_KEY]: null });
      await sendResume(paseo, live, root, SCHEDULED_RESUME_PROMPT).catch(async (error) => {
        await handle.setMetadata({ [SCHEDULED_RESUME_KEY]: { at } }).catch(() => undefined);
        throw error;
      });
      resumed.add(root.id);
      console.log(`[dispatch-board] 작업 예약 시각에 이어 하기: ${root.id} ${root.title ?? ""}`);
      notifyAgent(root.id, "예약한 시각에 이어 하기를 보냈습니다", root.title ?? root.id, `scheduled-resume:${root.id}`);
    } catch (error) {
      console.error("[dispatch-board] 작업 예약 이어 하기 실패", agent.id, error instanceof Error ? error.message : error);
    }
  }
  return true;
}
