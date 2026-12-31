import type { PaseoApi } from "./paseo-api";
import { entriesBack } from "./child-relay";

/** 이 턴을 찾을 때 거슬러 보는 턴 수. */
const TURNS_BACK = 5;

export interface TurnItem {
  type?: string;
  text?: string;
  name?: string;
  detail?: { type?: string; command?: string; output?: string; input?: { paths?: unknown } };
}

/**
 * 한 턴의 기록. 턴이 끝나자마자 백그라운드 작업 알림 등으로 다음 턴이 이어지면 마지막 턴은 이 턴이 아니므로, 거슬러 읽어 찾는다.
 */
export async function turnItems(paseo: PaseoApi, agentId: string, turnId: string): Promise<TurnItem[]> {
  const entries = await entriesBack(paseo, agentId, (read) => {
    const first = read.find((e) => e.turnId)?.turnId;
    const ids = new Set(read.flatMap((e) => e.turnId ?? []));
    return ids.has(turnId) ? first !== turnId || read[0]?.item?.type === "user_message" : ids.size > TURNS_BACK;
  });
  return entries.filter((e) => e.turnId === turnId).map((e) => (e.item ?? {}) as TurnItem);
}
