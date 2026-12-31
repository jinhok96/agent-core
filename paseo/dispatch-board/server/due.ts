import { AUTO_RESUME_KEY, isRoutineLabels, scheduledResumeAt } from "../shared/contracts";
import { keepGoingOf } from "../shared/keep-going";
import { GRACE_MS, type ListedEntries } from "./auto-resume";
import { nextCardStartAt } from "./board";
import { keepGoingTimes } from "./keep-going";
import { offlineQuiet } from "./offline-resume";
import { busyRoutine, RETENTION_MS } from "./routine-retention";
import { descendantsOf } from "./sessions";

/** 03~08시(로컬)에는 예약 시작·이어 하기를 보내지 않는다. 그 사이 시각은 08시로 미룬다. */
function outsideQuietHours(at: number) {
  const date = new Date(at);
  const hour = date.getHours();
  if (hour < 3 || hour >= 8) return at;
  date.setHours(8, 0, 0, 0);
  return date.getTime();
}

/** 시각이 지났는데 남은 일(보내기 실패·세션이 돌고 있어 미룬 이어 하기)을 다시 해 볼 간격. 세션 상태가 바뀌면 그보다 먼저 본다. */
const RETRY_MS = 60_000;

/** 다음에 할 일(카드 예약 시작·세션 작업 예약·한도 초기화나 연결 복구 뒤 자동 이어하기·14일 지난 루틴 보관)의 가장 이른 시각. 없으면 null. */
export async function nextDueAt(entries: ListedEntries, now = Date.now()): Promise<number | null> {
  const cardAt = await nextCardStartAt();
  let retry = false;
  const times = cardAt === null ? [] : [cardAt];
  /** 정한 시각까지 계속하는 세션은 사용자가 밤에도 일하라고 한 것이라 03~08시에도 본다. */
  const anytime: number[] = [];
  const all = entries.map((e) => e.agent);
  for (const { agent } of entries) {
    if (keepGoingOf(agent.metadata)) anytime.push(...keepGoingTimes(agent, descendantsOf(all, agent.id)));
    const resumeAt = scheduledResumeAt(agent.metadata);
    if (resumeAt) times.push(Date.parse(resumeAt));
    const planned = agent.metadata?.[AUTO_RESUME_KEY] as { at?: string; delegated?: boolean; offline?: boolean } | null | undefined;
    // 연결을 기다리는 세션이 있으면 RETRY_MS 마다 연결을 두드려 본다.
    if (typeof planned?.at === "string" && planned.offline && !planned.delegated && !offlineQuiet(Date.parse(planned.at), now)) retry = true;
    else if (typeof planned?.at === "string" && !planned.delegated) (keepGoingOf(agent.metadata) ? anytime : times).push(Date.parse(planned.at) + GRACE_MS);
    if (!agent.archivedAt && isRoutineLabels(agent.labels) && !busyRoutine(agent)) times.push(Date.parse(agent.createdAt) + RETENTION_MS);
  }
  const upcoming = times
    .filter((t) => !Number.isNaN(t))
    .map((t) => outsideQuietHours(Math.max(t, now)))
    .concat(anytime)
    .map((t) => (t <= now ? now + RETRY_MS : t));
  if (retry) upcoming.push(now + RETRY_MS);
  return upcoming.length ? Math.min(...upcoming) : null;
}
