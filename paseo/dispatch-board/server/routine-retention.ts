import type { PaseoApi } from "./paseo-api";
import { isRoutineLabels, isStarting } from "../shared/contracts";
import { cli, HOME } from "./exec";
import type { ListedEntries } from "./auto-resume";
import { archiveIfStillIdle } from "./watch";

/*
 * 루틴 세션 보관 정책.
 * - Paseo 예약 작업은 실행이 끝나면 세션을 워크스페이스째 보관한다(`target.config.archiveOnFinish` 가 없으면 true).
 *   `paseo schedule update --no-archive-on-finish` 로 끝나도 보관하지 않게 한다(새로 등록한 예약 작업도 다음 점검 때 끈다).
 * - 대신 루틴 세션은 만든 지 RETENTION_DAYS 가 지나면 「세션 보관」으로 보관한다.
 *   돌고 있거나 답을 기다리는 세션은 다음 점검으로 미룬다.
 */
const PASEO = process.env.PASEO_CLI ?? `${HOME}/.local/bin/paseo`;
const RETENTION_DAYS = 14;
export const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000;
/** 실행 뒤 자동 보관을 이미 끈 예약 작업. 예약 작업 파일은 실행할 때마다 바뀌므로 매번 다시 묻지 않는다. */
const kept = new Set<string>();

/** 보관을 미룰 루틴 세션(돌고 있거나 답을 기다림). 상태가 바뀌면 세션 업데이트로 다시 본다. */
export const busyRoutine = (agent: { status: string; updatedAt: string; pendingPermissions?: unknown[] | null }) =>
  agent.status === "running" || isStarting(agent) || (agent.pendingPermissions?.length ?? 0) > 0;

export async function keepScheduleRunsOpen() {
  const schedules = await cli(PASEO, ["schedule", "ls", "--json"])
    .then((raw) => JSON.parse(raw) as { id: string; name?: string; target?: string }[])
    .catch((error) => {
      console.error("[dispatch-board] 예약 작업 목록 실패", error instanceof Error ? error.message : error);
      return [];
    });
  for (const { id, name, target } of schedules) {
    if (!target?.startsWith("new-agent") || kept.has(id)) continue;
    try {
      const schedule = JSON.parse(await cli(PASEO, ["schedule", "inspect", id, "--json"])) as { target?: { config?: { archiveOnFinish?: boolean } } };
      if (schedule.target?.config?.archiveOnFinish !== false) {
        await cli(PASEO, ["schedule", "update", id, "--no-archive-on-finish"]);
        console.log(`[dispatch-board] 예약 작업 실행 뒤 자동 보관 끔: ${name ?? id}`);
      }
      kept.add(id);
    } catch (error) {
      console.error("[dispatch-board] 예약 작업 점검 실패", id, error instanceof Error ? error.message : error);
    }
  }
}

/**
 * entries(보관 안 된 세션 목록)에서 보관하고 남은 것을 돌려준다. 다음 시각 계산(nextDueAt)이 이어 쓴다.
 * 목록은 앞 단계(공휴일 받기 등)만큼 묵었을 수 있어, 그사이 다시 돌기 시작한 세션은 보관 직전에 걸러 남긴다.
 */
export async function archiveOldRoutines(paseo: PaseoApi, entries: ListedEntries, now = Date.now()) {
  const cutoff = now - RETENTION_MS;
  const archived = new Set<string>();
  for (const { agent } of entries) {
    if (agent.archivedAt || !isRoutineLabels(agent.labels)) continue;
    if (new Date(agent.createdAt).getTime() > cutoff) continue;
    if (busyRoutine(agent)) continue;
    try {
      if (!(await archiveIfStillIdle(paseo, agent.id))) continue;
      archived.add(agent.id);
      console.log(`[dispatch-board] ${RETENTION_DAYS}일 지난 루틴 세션 보관: ${agent.id} ${agent.title ?? ""}`);
    } catch (error) {
      console.error("[dispatch-board] 루틴 세션 보관 실패", agent.id, error instanceof Error ? error.message : error);
    }
  }
  return entries.filter((e) => !archived.has(e.agent.id));
}
