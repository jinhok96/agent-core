import type { PaseoApi } from "./paseo-api";
import { isRoutineLabels, PROGRESS_KEY, ROUTINE_RESULT_KEY, routineResultOf, type RoutineResult } from "../shared/contracts";
import { recentEntries } from "./child-relay";
import { askSmallModel } from "./core/small-model";
import { listAllAgents } from "./list-all";
import { isArchivedIn, liveWorkspaceIds } from "./sessions";

/*
 * 루틴 실행이 끝나면 결과를 한 줄로 적고, 사용자가 볼 것이 없으면 「확인 필요」를 지운다.
 * 루틴은 날마다 서너 개가 돌아 대부분 「문제 없음」인데 모두 「확인 필요」로 떠, 열어서 2~4초 보고 닫는 일이 되풀이됐다
 * (2026-12-27 집계: 답이 「확인」뿐인 루틴 23번 중 9번을 열어 중앙값 1.7초). 막힌 실행은 다른 결과에 섞여 며칠씩 지나갔다.
 * 판정은 세션 metadata(ROUTINE_RESULT_KEY)에 두고 루틴 보드가 줄마다 보인다. 판정하지 못하면 「확인 필요」를 그대로 둔다.
 */

const ANSWER_LIMIT = 4_000;
/** 이보다 짧은 답(「확인」 등)은 볼 것이 없다. */
const EMPTY_ANSWER = 12;
const MAX_LEFT = 12;

export const SYSTEM_PROMPT = [
  "예약된 루틴이 혼자 돌고 남긴 마지막 답변을 읽고, 사용자가 이것을 지금 열어 봐야 하는지 고른다.",
  "kind:",
  "- stuck: 루틴이 하려던 일을 하지 못했다. 차단, 권한·로그인 문제, 스크립트 실패, 사용자의 답을 기다리며 멈춤, 결과물을 만들지 못함.",
  "- read: 사용자가 읽거나 정해야 할 것이 있다. 읽으라고 만든 브리핑·보고서·회고, 새로 찾은 문제나 개선안, 사용자가 고르거나 승인할 항목, 평소와 다른 위험 신호.",
  "- quiet: 하려던 일을 했고 새로 알 것이 없다. 정기 집계 완료, 정리 완료, 해당 없음, 조건이 안 맞아 나중에 다시 도는 보류. 평소 있는 수치나 건너뛴 항목 목록은 새로 알 것이 아니다.",
  "답변이 늘 적는 목록과 경고(건너뛴 항목, 사용 중이라 남긴 것, 꺼져 있어 넘어간 단계, 일부만 모인 자료)는 사용자에게 무엇을 해 달라고 하지 않으면 quiet 다. 하려던 일을 한 뒤에 곁가지 하나가 확인되지 않아 사용자에게 봐 달라고 하면 stuck 이 아니라 read 다.",
  "위 어디에도 맞지 않아 망설여지면 quiet 가 아닌 쪽을 고른다.",
  "예:",
  "- 「정리 완료: 1.2GB 확보, 5개 삭제. 건너뜀: 미커밋 2개, 사용 중 1개. 경고: Docker 꺼짐, 그 단계 건너뜀」 → quiet, 「5개 지워 1.2GB 확보」",
  "- 「어제 집계 커밋·푸시 완료. 한 항목은 일부만 수집됨. 새 배포 없음」 → quiet, 「어제 집계 올림」",
  "- 「집계는 올렸습니다. 다음 루틴 호출이 응답 없이 끝나 돌았는지 확인이 필요합니다」 → read, 「다음 루틴이 돌았는지 확인 필요」",
  "- 「새 글 900건 가운데 12개를 골라 메모에 썼습니다」 → read, 「새 브리핑 12개」",
  "- 「로그인이 만료돼 수집하지 못했습니다」 → stuck, 「로그인 만료로 수집 못 함」",
  "line: 결과를 한국어 한 줄(40자 안팎)로 쓴다. stuck 이면 무엇이 왜 안 됐는지, read 면 무엇을 봐야 하는지, quiet 면 무엇을 했는지. 마침표·따옴표·접두어 없이.",
].join("\n");

export const SCHEMA = {
  type: "object",
  properties: { kind: { type: "string", enum: ["stuck", "read", "quiet"] }, line: { type: "string" } },
  required: ["kind", "line"],
};

const scheduleOf = (labels: Readonly<Record<string, string>> | null | undefined) => labels?.["paseo.schedule-id"] ?? null;

const isStuck = (agent: { metadata?: Record<string, unknown> | null }) => routineResultOf(agent.metadata)?.kind === "stuck";

/** 같은 루틴의 앞 실행들. 최근 것부터. */
async function runsBefore(paseo: PaseoApi, agent: { id: string; createdAt: string; labels?: Record<string, string> | null }) {
  const schedule = scheduleOf(agent.labels);
  if (!schedule) return [];
  const { entries } = await listAllAgents(paseo, { filter: { includeArchived: true } });
  return entries
    .map((e) => e.agent)
    .filter((a) => a.id !== agent.id && scheduleOf(a.labels) === schedule && a.createdAt < agent.createdAt)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function judgeRoutine(paseo: PaseoApi, agentId: string, turnId: string | null = null): Promise<boolean> {
  const handle = paseo.agents.ref(agentId);
  const agent = (await handle.refresh().catch(() => null))?.agent;
  if (!agent || agent.archivedAt || !isRoutineLabels(agent.labels)) return false;
  const entries = (await recentEntries(paseo, agentId, 1)).filter((e) => !turnId || e.turnId === turnId);
  const answer = (entries.map((e) => e.item).findLast((item) => item?.type === "assistant_message")?.text ?? "").trim();
  if (!answer) return false;
  const out = answer.length <= EMPTY_ANSWER ? { kind: "quiet" as const, line: "" } : await askSmallModel<RoutineResult>(SYSTEM_PROMPT, SCHEMA, `루틴: ${agent.title ?? ""}\n\n마지막 답변:\n${answer.slice(0, ANSWER_LIMIT)}`);
  if (!out) return false;
  const before = await runsBefore(paseo, agent);
  const streak = before.findIndex((run) => !isStuck(run));
  const times = out.kind === "stuck" ? (streak === -1 ? before.length : streak) + 1 : 1;
  const line = out.line.trim() + (times > 1 ? ` · ${times}번 연속` : "");
  await handle.setMetadata({ [ROUTINE_RESULT_KEY]: { kind: out.kind, line } });
  if (line && agent.workspaceId) await paseo.workspaces.ref(agent.workspaceId).setMetadata({ [PROGRESS_KEY]: line });
  // 앞 실행의 막힘은 이번 실행이 대신 말한다(풀렸거나 「N번 연속」). 같은 문제가 줄마다 쌓이지 않게 읽음으로 넘긴다.
  for (const run of before) if (isStuck(run) && !run.archivedAt && run.requiresAttention) await paseo.agents.ref(run.id).clearAttention();
  if (out.kind !== "quiet") return true;
  // 판정하는 몇 초 사이에 사용자가 이어서 말을 걸었으면 그 턴의 표시라 두지 않는다.
  const now = (await handle.refresh().catch(() => null))?.agent;
  if (now?.requiresAttention && now.status !== "running" && now.attentionReason === "finished") await handle.clearAttention();
  return true;
}

/** 플러그인이 내려가 있는 동안 끝난 루틴 실행을 판정한다(플러그인이 뜰 때 한 번). */
export async function judgeLeftRoutines(paseo: PaseoApi) {
  const archived = isArchivedIn(await liveWorkspaceIds(paseo));
  const { entries } = await listAllAgents(paseo);
  const left = entries
    .map((e) => e.agent)
    .filter((a) => !archived(a) && a.requiresAttention && a.attentionReason === "finished" && a.status !== "running" && isRoutineLabels(a.labels) && !routineResultOf(a.metadata))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(-MAX_LEFT);
  for (const agent of left) await judgeRoutine(paseo, agent.id);
}
