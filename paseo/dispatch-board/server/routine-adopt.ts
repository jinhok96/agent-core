import type { PaseoApi } from "./paseo-api";
import { isRoutineLabels, ROUTINE_ADOPTED_LABEL } from "../shared/contracts";
import { isAutoTurn } from "./ask-dock";
import { recentEntries } from "./child-relay";
import { cli, HOME } from "./exec";

/*
 * 사용자가 루틴 세션에 직접 말을 걸면 그때부터 일반 작업 세션으로 다룬다(ROUTINE_ADOPTED_LABEL).
 * 루틴 세션은 읽으면 사이드바에서 빠지는데, 추가 작업을 시킨 세션까지 사라져 다시 찾을 수 없었다.
 * 질문에 답한 것은 치지 않는다(루틴이 끝에 묻는 것에 답만 하고 끝내는 일이 많다).
 */
const PASEO = process.env.PASEO_CLI ?? `${HOME}/.local/bin/paseo`;
/** 사람이 친 말이 아니거나 시킨 일이 아닌 명령. */
const COMMAND = /^\/(compact|model)\b/;
/** 카드(ask_form·design_pick·component_playground)로 답한 것. AskUserQuestion 답과 같게 본다. */
const ANSWER = /^\[(폼 응답|시안 선택|플레이그라운드)\]/;

/** 이 턴에 사용자가 직접 보낸 말이 있으면 라벨을 붙이고 true. 루틴을 연 예약 프롬프트(첫 턴의 첫 메시지)는 뺀다. */
export async function adoptRoutine(paseo: PaseoApi, agentId: string, turnId: string | null): Promise<boolean> {
  if (!turnId) return false;
  const agent = (await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent;
  if (!agent || agent.archivedAt || !isRoutineLabels(agent.labels)) return false;
  const entries = await recentEntries(paseo, agentId, 2);
  const messages = entries.filter((e) => e.turnId === turnId && e.item?.type === "user_message").map((e) => e.item);
  const first = !entries.some((e) => e.turnId && e.turnId !== turnId);
  const mine = (first ? messages.slice(1) : messages).some((item) => {
    const text = (item?.text ?? "").trim();
    return text && !item?.agentMessage && !isAutoTurn(text) && !COMMAND.test(text) && !ANSWER.test(text);
  });
  if (!mine) return false;
  await cli(PASEO, ["agent", "update", agentId, "--label", `${ROUTINE_ADOPTED_LABEL}=1`]);
  console.log(`[dispatch-board] 말을 건 루틴 세션을 작업 세션으로 둠: ${agentId} ${agent.title ?? ""}`);
  return true;
}
