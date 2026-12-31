import type { PluginServerContext } from "@getpaseo/plugin/server";

/** @getpaseo/client 는 설치본에 없어 Paseo 가 주는 타입에서 꺼낸다. */
type PaseoApi = PluginServerContext["paseo"];

/** 지금 상태(돌고 있는지·「확인 필요」 표시). 못 읽으면 null. */
export async function currentState(paseo: PaseoApi, agentId: string): Promise<{ status: string; unread: boolean } | null> {
  const agent = (await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent;
  return agent ? { status: agent.status, unread: agent.requiresAttention !== false } : null;
}

/**
 * 핑 턴이 남긴 「확인 필요」(finished) 표시를 지운다. 데몬은 agent.turn.after 훅보다 먼저 표시를 붙이므로 바로 본다(0.20.2 에서 실측).
 * 그 사이 새 턴이 시작됐거나 에러·권한 요청 표시면 그대로 둔다.
 */
export async function clearPingAttention(paseo: PaseoApi, agentId: string, log: (msg: string) => void) {
  try {
    const handle = paseo.agents.ref(agentId);
    const agent = (await handle.refresh())?.agent;
    if (agent?.status !== "idle" || !agent.requiresAttention || agent.attentionReason !== "finished") return;
    await handle.clearAttention();
    log(`${agentId} 핑 턴 확인 필요 표시 지움`);
  } catch (err) {
    log(`${agentId} 확인 필요 표시 지우기 실패: ${String(err)}`);
  }
}
