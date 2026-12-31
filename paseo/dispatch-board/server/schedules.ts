import type { PaseoApi } from "./paseo-api";
import { routineResultOf, statusOf, type RoutineResult } from "../shared/contracts";
import { PASEO, WINDOWS } from "./core/system";
import { cli } from "./exec";
import { onFileChange, watchPath } from "./file-changes";
import { listAllAgents } from "./list-all";
import { paseoFile } from "./paths";

/*
 * Paseo 예약 작업(`paseo schedule`)과 그 실행 세션. 예약 작업이 돌 때마다 새 세션이 생기고
 * `paseo.schedule-id` 라벨이 붙는다. 보관된 세션까지 모아 예약 작업마다 최근 실행을 돌려준다.
 * 플러그인 API 에 예약 작업 목록이 없어 paseo CLI 를 쓴다.
 */
/** 예약 작업 정의 파일 폴더(~/.paseo/schedules/*.json). */
export const schedulesDir = () => paseoFile("schedules");
const RUNS_PER_SCHEDULE = 8;

/** 예약 작업 파일이 바뀌면 routines 변경을 알린다. */
export function watchSchedules() {
  watchPath("routines", schedulesDir());
}

interface ScheduleRow {
  id: string;
  name: string;
  cadence: string;
  status: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
}

/**
 * 루틴 보드는 반복 루틴만 보여 준다. 끝난 예약(`completed`)과 날짜·월을 못박은 cron(예: `0 9 27 11 *`,
 * 에이전트가 재개 알림처럼 한 번 쓰려고 만든 것)은 일회성으로 보고 뺀다. `ls` 에 maxRuns 가 없어 cron 으로 가린다.
 * 다만 안 읽은(확인 필요) 실행이 남은 일회성 예약은 읽을 때까지 남긴다. 루틴 세션은 루틴 묶음에서만 보이므로, 빼면 알림은
 * 남았는데 사이드바 어디에도 보이지 않는다.
 */
function isRecurring(s: ScheduleRow) {
  if (s.status === "completed") return false;
  const fields = /^cron:(\S+ \S+ \S+ \S+ \S+)/.exec(s.cadence)?.[1].split(" ");
  return !fields || fields[2] === "*" || fields[3] === "*";
}

/**
 * `paseo schedule ls` 결과. 예약 작업 정의는 파일이 바뀔 때만 달라지므로, 폴더 감시 알림(routines)이 올 때까지 다시 부르지 않는다
 * (세션이 바뀔 때마다 루틴 목록을 다시 읽어도 CLI 를 띄우지 않는다).
 */
let scheduleRows: Promise<string> | null = null;
onFileChange((kind) => {
  if (kind === "routines") scheduleRows = null;
});

function readScheduleRows() {
  scheduleRows ??= cli(PASEO, ["schedule", "ls", "--all", "--json"]).catch((error) => {
    scheduleRows = null;
    throw error;
  });
  return scheduleRows;
}

export async function listSchedules(paseo: PaseoApi, input: { runs?: number; liveOnly?: boolean } = {}) {
  watchPath("routines", schedulesDir()); // 예약 작업을 만들거나 고치거나 멈추면 화면이 바로 다시 읽는다.
  const limit = input.runs ?? RUNS_PER_SCHEDULE;
  const [raw, { entries }] = await Promise.all([
    readScheduleRows(),
    listAllAgents(paseo, input.liveOnly ? {} : { filter: { includeArchived: true } }),
  ]);
  const schedules = JSON.parse(raw) as ScheduleRow[];
  const runs = new Map<string, { id: string; status: string; requiresAttention: boolean; archived: boolean; createdAt: string; result: RoutineResult | null }[]>();
  for (const { agent } of entries) {
    const scheduleId = agent.labels?.["paseo.schedule-id"];
    if (!scheduleId) continue;
    const list = runs.get(scheduleId) ?? [];
    list.push({
      id: agent.id,
      status: statusOf(agent),
      requiresAttention: Boolean(agent.requiresAttention),
      archived: Boolean(agent.archivedAt),
      createdAt: agent.createdAt,
      result: routineResultOf(agent.metadata),
    });
    runs.set(scheduleId, list);
  }
  const recent = (id: string) => (runs.get(id) ?? []).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
  return {
    schedules: schedules.filter((s) => isRecurring(s) || (runs.get(s.id) ?? []).some((r) => r.requiresAttention && !r.archived)).map((s) => ({
      id: s.id,
      name: s.name,
      cadence: s.cadence,
      status: s.status,
      nextRunAt: s.nextRunAt ?? null,
      lastRunAt: s.lastRunAt ?? null,
      runs: recent(s.id),
    })),
  };
}

/** 편집 창에 채울 예약 작업 내용. 목록(`ls`)에는 프롬프트가 없어 따로 읽는다. */
export async function inspectSchedule({ id }: { id: string }) {
  const s = JSON.parse(await cli(PASEO, ["schedule", "inspect", id, "--json"])) as {
    name: string | null;
    prompt: string;
    cadence: { type: string; expression?: string; timezone?: string };
  };
  return {
    name: s.name ?? "",
    prompt: s.prompt,
    cron: s.cadence.type === "cron" ? (s.cadence.expression ?? "") : "",
    timezone: s.cadence.timezone ?? "Asia/Seoul",
  };
}

/** 이름·cron·시간대·프롬프트를 바꾼다. 실행 설정(모델·폴더·archiveOnFinish)은 그대로 둔다. */
export async function updateSchedule(paseo: PaseoApi, input: { id: string; name: string; cron: string; timezone: string; prompt: string }) {
  // Windows 의 CLI 는 .cmd 라 줄바꿈이 든 프롬프트를 받지 못한다.
  if (WINDOWS) {
    await paseo.schedules.update(input.id, { name: input.name || null, prompt: input.prompt, cadence: { type: "cron", expression: input.cron, timezone: input.timezone } });
    return { ok: true };
  }
  await cli(PASEO, ["schedule", "update", input.id, "--name", input.name, "--cron", input.cron, "--timezone", input.timezone, "--prompt", input.prompt]);
  return { ok: true };
}

/** 멈춤·재개·지금 한 번 실행·삭제. */
export async function controlSchedule({ id, action }: { id: string; action: "pause" | "resume" | "run-once" | "delete" }) {
  await cli(PASEO, ["schedule", action, id]);
  return { ok: true };
}

/** 세션 대화(내 메시지·Claude 답)를 최근 것부터 최대 TRANSCRIPT_LIMIT 개. 보관된 세션도 보관을 풀지 않고 읽는다. */
const TRANSCRIPT_LIMIT = 120;

export async function readTranscript(paseo: PaseoApi, { agentId }: { agentId: string }) {
  const page = (await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 400 })) as unknown as {
    entries?: { timestamp?: string; item?: { type?: string; text?: string } }[];
  };
  const messages = (page.entries ?? []).flatMap((e) => {
    const item = e.item;
    if ((item?.type !== "user_message" && item?.type !== "assistant_message") || !item.text?.trim()) return [];
    return [{ role: item.type === "user_message" ? ("user" as const) : ("assistant" as const), text: item.text, at: e.timestamp ?? null }];
  });
  return { messages: messages.slice(-TRANSCRIPT_LIMIT) };
}
