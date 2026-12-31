import type { PaseoApi } from "./paseo-api";
import { recentEntries } from "./child-relay";

/*
 * 정밀 compact(`/compact`) 턴이나 읽을 것 없는 자동 턴이 끝나 붙는 「확인 필요」 표시를 지운다. 다만 compact 전 보고를 사용자가 못 봤으면 남긴다.
 * Paseo 는 턴이 시작될 때 앞 턴의 표시를 지운다. 세션이 예약한 compact 는 보고 직후(수~수백 ms) 시작하므로 앞 보고를 봤는지가
 * 표시에 남지 않는다. 그래서 세션마다 마지막 보고를 읽었는지 따로 적는다.
 * - 안 읽음: compact·캐시 유지 핑이 아닌 턴이 끝났을 때.
 * - 읽음: 쉬는 세션의 표시가 지워졌거나(watchLive), 턴이 끝날 때 그 세션을 보고 있던 앱이 알렸을 때(sessions.seen).
 * 기록이 없으면(플러그인이 막 다시 떴을 때) 표시를 남긴다.
 */
const QUIET_TURN = /^(\[session-keeper\]|\/compact\b)/;

/** 세션 id → 마지막 보고를 읽었는지. */
const read = new Map<string, boolean>();
/** 세션 id → 지금 턴과 그 종류. 턴이 끝난 뒤에는 새 턴이 이미 시작됐을 수 있어 시작할 때 읽어 둔다. */
const turns = new Map<string, { turnId: string | null; quiet: Promise<"compact" | "ping" | null> }>();

/** 세션 id → 마지막으로 끝난 턴과, 그 턴이 끝나기 전에 앞 보고를 읽었는지. */
const before = new Map<string, { turnId: string | null; read: boolean }>();

export function markRead(agentId: string) {
  read.set(agentId, true);
}

export function forgetRead(agentId: string) {
  read.delete(agentId);
  turns.delete(agentId);
  before.delete(agentId);
}

export function noteTurnStart(paseo: PaseoApi, agentId: string, turnId: string | null) {
  turns.set(agentId, { turnId, quiet: quietKind(paseo, agentId, turnId).catch(() => null) });
}

async function quietKind(paseo: PaseoApi, agentId: string, turnId: string | null) {
  if (!turnId) return null;
  for (const { turnId: id, item } of await recentEntries(paseo, agentId, 1)) {
    // 자기에게 보낸 `/compact` 는 agent_message 로 남는다.
    const text = id === turnId ? QUIET_TURN.exec((item?.agentMessage?.text ?? item?.text ?? "").trim())?.[0] : undefined;
    if (text) return text === "/compact" ? "compact" : "ping";
  }
  return null;
}

/** 턴이 끝나면 부른다. 보고가 있는 턴이면 안 읽음으로 적고 true 를 돌려준다(부른 쪽이 앱에 보고 있는지 묻는다). */
export async function noteTurnEnd(paseo: PaseoApi, agentId: string, turnId: string | null, completed: boolean) {
  const turn = turns.get(agentId);
  const quiet = turn && turn.turnId === turnId ? await turn.quiet : null;
  if (!quiet) {
    before.set(agentId, { turnId, read: read.get(agentId) ?? false });
    read.set(agentId, false);
    return true;
  }
  if (quiet !== "compact" || !completed || !read.get(agentId)) return false;
  if (await clearFinished(paseo, agentId)) console.log(`[dispatch-board] ${agentId} compact 턴 확인 필요 표시 지움`);
  return false;
}

async function clearFinished(paseo: PaseoApi, agentId: string) {
  const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
  // 그 사이 새 턴이 시작됐거나 에러·권한 요청 표시면 그대로 둔다.
  if (agent?.status !== "idle" || !agent.requiresAttention || agent.attentionReason !== "finished") return false;
  await paseo.agents.ref(agentId).clearAttention();
  return true;
}

/**
 * 자동으로 이어진 턴이 「아직 기다립니다」 같은 중간 알림으로 끝났으면(progress.ts 의 판정) 「확인 필요」로 남기지 않는다.
 * 앞 보고를 아직 못 봤으면 그대로 둔다. 표시가 하나뿐이라 지우면 그 보고도 함께 묻힌다.
 */
export async function passQuietTurn(paseo: PaseoApi, agentId: string, turnId: string | null) {
  const last = before.get(agentId);
  if (!last?.read || last.turnId !== turnId) return;
  // 곧바로 다음 턴이 시작됐어도 이 턴 때문에 안 읽은 것으로 남지 않게 먼저 적는다.
  read.set(agentId, true);
  if (await clearFinished(paseo, agentId)) console.log(`[dispatch-board] ${agentId} 중간 알림 턴 확인 필요 표시 지움`);
}
