import { readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { PaseoApi } from "./paseo-api";
import { AUTO_RESUME_KEY, isRoutineLabels, scheduledResumeAt } from "../shared/contracts";
import { keepGoingOf } from "../shared/keep-going";
import { dateKey, koreanHolidays } from "./holidays";
import { notifyAgent } from "./notify";
import { descendantsOf, isArchivedIn, liveWorkspaceIds, parentOf, type TreeAgent } from "./sessions";
import { listAllAgents } from "./list-all";
import { dataFile } from "./paths";

/** 초기화 시각보다 이만큼 늦게 이어 한다(시계 차이로 아직 한도에 걸리지 않게). */
export const GRACE_MS = 60_000;

export const RESUME_PROMPT =
  "[auto-resume] 사용량 한도가 초기화되어 자동으로 이어 합니다. 한도 에러로 끊긴 작업을 이어서 진행하세요.";

const LIMIT_ERROR = /hit your .*limit|usage limit/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * 한도 에러 글에서 초기화 시각을 읽는다. 한도 에러가 아니거나 시각을 못 읽으면 null.
 * - 「You've hit your 5-hour limit · resets 3:20pm (Asia/Seoul)」: 날짜가 없으면 에러가 난 시각 뒤 처음 오는 그 시각.
 * - 「… resets Dec 1, 9am (Asia/Seoul)」: 날짜가 있으면 그 날.
 * - 「Claude AI usage limit reached|1764150000」: 유닉스 초.
 * 괄호 안 시간대는 읽지 않고 데몬 컴퓨터의 시간대로 본다(Claude Code 가 같은 컴퓨터 시간대로 쓴다).
 */
export function parseLimitReset(error: string, erroredAt: number): number | null {
  if (!LIMIT_ERROR.test(error)) return null;
  const epoch = /\|(\d{10})\b/.exec(error);
  if (epoch) return Number(epoch[1]) * 1000;
  const m = /resets\s+(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,|\s+at)?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i.exec(error);
  if (!m) return null;
  const hour = (Number(m[3]) % 12) + (m[5].toLowerCase() === "pm" ? 12 : 0);
  const minute = Number(m[4] ?? 0);
  const at = new Date(erroredAt);
  at.setHours(hour, minute, 0, 0);
  if (m[1]) {
    const month = MONTHS.indexOf(m[1].toLowerCase());
    if (month < 0) return null;
    at.setMonth(month, Number(m[2]));
    if (at.getTime() < erroredAt - 24 * 3_600_000) at.setFullYear(at.getFullYear() + 1);
  } else if (at.getTime() < erroredAt - GRACE_MS) {
    at.setDate(at.getDate() + 1);
  }
  return at.getTime();
}

/** 출근·퇴근 시각(로컬, 평일). */
const WORK_START_HOUR = 8;
const WORK_END_HOUR = 18;

/**
 * 근무 시간(공휴일이 아닌 평일 08~18시) 밖의 시각을 다음 근무일 출근 시각(08시)으로 미룬다. 근무 시간 안이면 그대로 둔다.
 * 퇴근 뒤에 한도가 풀려도 사람이 없는 밤·주말·공휴일에 이어 하지 않는다. holidays 는 로컬 날짜 키(YYYYMMDD).
 */
export function nextWorkTime(at: number, holidays: ReadonlySet<string>) {
  const date = new Date(at);
  const workday = (d: Date) => d.getDay() >= 1 && d.getDay() <= 5 && !holidays.has(dateKey(d));
  if (workday(date) && date.getHours() >= WORK_START_HOUR && date.getHours() < WORK_END_HOUR) return at;
  if (!workday(date) || date.getHours() >= WORK_END_HOUR) date.setDate(date.getDate() + 1);
  while (!workday(date)) date.setDate(date.getDate() + 1);
  date.setHours(WORK_START_HOUR, 0, 0, 0);
  return date.getTime();
}

/** 이어 한 뒤 퇴근까지 적어도 이만큼은 일할 수 있어야 그날 보낸다. */
const MIN_WORK_MS = 10 * 60_000;

/**
 * 이어 하기를 보낼 시각(초기화 + GRACE_MS)부터 MIN_WORK_MS 동안이 모두 근무 시간 안이면 초기화 시각 그대로를,
 * 아니면(퇴근 10분 전 뒤·밤·주말·공휴일) 다음 근무일 08시를 예정 시각으로 쓴다.
 */
export function plannedResetAt(resetAt: number, holidays: ReadonlySet<string>) {
  const sendAt = resetAt + GRACE_MS;
  const workAt = nextWorkTime(sendAt, holidays);
  if (workAt !== sendAt) return workAt;
  const lastMinute = sendAt + MIN_WORK_MS - 1;
  if (nextWorkTime(lastMinute, holidays) === lastMinute) return resetAt;
  const end = new Date(sendAt);
  end.setHours(WORK_END_HOUR, 0, 0, 0);
  return nextWorkTime(end.getTime(), holidays);
}

/** metadata 에 그대로 넣으므로 interface 가 아니라 type 이다(JsonValue 로 넘길 수 있게). */
export type Planned = {
  error: string;
  at: string;
  /** 최상위 세션에 이어 하기를 맡겼다(이 에러로는 다시 보내지 않는다). */
  delegated?: boolean;
  /** 평일 주간 한도 훅(~/.claude/hooks/weekly-budget.js)이 멈춘 세션. 에러 상태가 아니어서 세션이 다시 돌 때까지 남긴다. */
  budget?: boolean;
  /** 인터넷이 끊겨 멈춘 세션. at 은 멈춘 시각이고, 연결이 돌아오면 이어 한다(server/offline-resume.ts). */
  offline?: boolean;
};

/** 평일 주간 한도 훅이 멈춘 세션을 남기는 폴더(<agentId>.json: error·stoppedAt·until). */
export const budgetStopDir = () => dataFile("budget-stops", "~/.claude/state/budget-stops");

/**
 * 한도 에러로 멈춘 세션의 에러 글. 아니면 "".
 * 데몬이 재시작되면 에러 상태가 closed 로 바뀌고 lastError 만 남는다(다음 턴에서 지워진다). 오래전에 멈추고 버려진 세션을
 * 이어 하지 않도록 closed 는 그 에러로 이어 하기를 예정해 둔(metadata) 세션만 본다(2026-12-10 21시 재시작 뒤 이어 하지 못하고 보관됨).
 */
function limitError(agent: ListedAgent) {
  const error = agent.lastError ?? "";
  if (!LIMIT_ERROR.test(error)) return "";
  if (agent.status === "error") return error;
  const planned = agent.metadata?.[AUTO_RESUME_KEY] as Planned | null | undefined;
  return agent.status === "closed" && planned?.error === error ? error : "";
}

/**
 * 한도 에러나 평일 주간 한도로 멈춰 이어 하기를 기다리는 세션인가. 한도로 예정을 잡은 뒤 다른 메시지로 깨어났다가
 * 한도 에러가 아닌 상태로 멈춘 세션도 예정이 남아 있으면 포함한다(resumeLimitedSessions 가 지우지 않는다).
 */
export function limitStopped(agent: ListedAgent) {
  if (limitError(agent)) return true;
  const planned = agent.metadata?.[AUTO_RESUME_KEY] as Planned | null | undefined;
  return Boolean(planned?.budget || (planned && !planned.delegated)) && agent.status !== "running";
}

/**
 * 평일 주간 한도 훅이 남긴 기록을 한도 에러와 같은 자동 이어하기 예정으로 옮기고 지운다.
 * 풀리는 시각(토요일 0시와 주간 초기화 중 이른 쪽)도 한도 초기화처럼 근무 시간으로 미룬다(plannedResetAt).
 */
async function takeBudgetStops(paseo: PaseoApi, holidays: ReadonlySet<string>) {
  let moved = false;
  const files = await readdir(budgetStopDir()).catch(() => [] as string[]);
  for (const file of files.filter((name) => name.endsWith(".json"))) {
    const path = join(budgetStopDir(), file);
    try {
      const stop = JSON.parse(await readFile(path, "utf8")) as { error: string; until: string };
      const at = plannedResetAt(Date.parse(stop.until), holidays);
      await paseo.agents.ref(file.slice(0, -5)).setMetadata({ [AUTO_RESUME_KEY]: { error: stop.error, at: new Date(at).toISOString(), budget: true } });
      moved = true;
    } catch (err) {
      console.error("[dispatch-board] 평일 주간 한도 기록 읽기 실패", file, err instanceof Error ? err.message : err);
      // 일시 오류(데몬 재시작 중 등)면 남겨 다음 점검에 다시 옮긴다. 깨졌거나 하루 넘게 못 옮긴 기록만 버린다.
      const stale = (await stat(path).then((s) => Date.now() - s.mtimeMs, () => Infinity)) > 86_400_000;
      if (!(err instanceof SyntaxError) && !stale) continue;
    }
    await rm(path, { force: true });
  }
  return moved;
}

export type ListedEntries = Awaited<ReturnType<typeof listAllAgents>>["entries"];
export type ListedAgent = ListedEntries[number]["agent"];

/** 보관되지 않은 맨 위 상위 세션. 상위가 없거나 보관됐으면 자기 자신. 이어 하기(자동·작업 예약)는 이 세션만 받는다. */
export function liveRootOf<T extends TreeAgent>(agent: T, byId: Map<string, T>) {
  let root = agent;
  const seen = new Set([agent.id]);
  for (let id = parentOf(root); id && !seen.has(id); id = parentOf(root)) {
    const parent = byId.get(id);
    if (!parent || parent.archivedAt) break;
    seen.add(id);
    root = parent;
  }
  return root;
}

/**
 * 최상위 세션에 이어 하기 메시지를 보낸다. 한도·연결 에러로 멈춘 하위 세션(손자 포함)은 스스로 이어 하지 않으므로 메시지에 적어
 * 상위 세션이 골라 이어 가게 하고, 적은 하위 세션은 맡겼다고 표시해 자동 이어하기가 다시 보내지 않게 한다.
 * 돌고 있는 턴은 끊지 않고 그 뒤에 줄 세운다.
 */
export async function sendResume(paseo: PaseoApi, agents: ListedAgent[], root: ListedAgent, prompt: string) {
  const stopped = descendantsOf(agents, root.id).filter((a) => !a.archivedAt && !a.background && limitStopped(a));
  const note = stopped.length
    ? `\n\n함께 멈춘 하위 세션(스스로 이어 하지 않습니다): ${stopped.map((a) => `「${a.title ?? "제목 없음"}」 ${a.id}`).join(", ")}. 이어 갈 세션에는 send_agent_prompt 로 이어 하라고 보내세요.`
    : "";
  await paseo.agents.ref(root.id).send(prompt + note, { activeTurnBehavior: "queue" });
  for (const child of stopped) {
    const before = child.metadata?.[AUTO_RESUME_KEY] as Planned | null | undefined;
    const planned = before?.budget || before?.offline ? { ...before, delegated: true } : { error: child.lastError ?? "", at: new Date().toISOString(), delegated: true };
    await paseo.agents.ref(child.id).setMetadata({ [AUTO_RESUME_KEY]: planned }).catch(() => undefined);
  }
}

/**
 * 한도 에러로 멈춘 세션마다 초기화 시각을 metadata 에 적고, 그 시각이 지나면 이어 하기 메시지를 보낸다.
 * 하위 세션은 스스로 이어 하지 않는다. 그 시각에 최상위 세션에 한 번 보내고(돌고 있으면 턴 뒤에), 최상위 세션이 하위 세션을 골라 이어 간다.
 * 예정 시각은 에러 글이 바뀔 때만 다시 계산한다(metadata 를 쓰면 updatedAt 이 바뀔 수 있어 처음 본 값으로 고정한다).
 * 한도가 풀리기 전에 다른 세션의 메시지로 깨어나 상태가 바뀌어도 예정은 지우지 않는다.
 * 보낼 시각이 퇴근 뒤·주말·공휴일이면 다음 근무일 08시로 미룬다(plannedResetAt).
 * 평일 주간 한도 훅이 멈춘 세션(budgetStopDir())도 같은 예정으로 옮겨 똑같이 이어 한다.
 * 03~08시(로컬)에는 보내지 않고 08시 뒤 점검에서 보낸다. 이 시간에 요청이 Claude 5시간 사용량 창을 열면
 * 08시 usage-window-anchor 로 맞춘 13시 초기화가 어긋난다.
 * listed 는 방금 읽은 보관 안 된 세션 목록으로, 다룰 세션이 있는지만 본다. 있으면 목록을 새로 읽어 다루고 true 를 돌려준다.
 */
export async function resumeLimitedSessions(paseo: PaseoApi, listed: ListedEntries, now = Date.now()): Promise<boolean> {
  const hour = new Date(now).getHours();
  const quiet = hour >= 3 && hour < 8;
  if (quiet && !listed.some(({ agent }) => keepGoingOf(agent.metadata))) return false;
  const holidays = await koreanHolidays();
  const moved = await takeBudgetStops(paseo, holidays);
  // 한도로 멈췄거나 이어 하기 예정이 있는 세션이 없으면 할 일이 없다.
  if (!moved && !listed.some(({ agent }) => limitError(agent) || agent.metadata?.[AUTO_RESUME_KEY])) return false;
  const { entries } = await listAllAgents(paseo);
  // 워크스페이스째 보관된 세션은 이어 하지 않고, 이어 받을 상위 세션·하위 세션 목록에서도 뺀다.
  const archived = isArchivedIn(await liveWorkspaceIds(paseo));
  const agents = entries.map((e) => e.agent).filter((a) => !archived(a));
  const byId = new Map(agents.map((a) => [a.id, a]));
  const due = new Map<string, ListedAgent>();
  for (const agent of agents) {
    if (agent.background || isRoutineLabels(agent.labels)) continue;
    // 작업 예약이 걸린 최상위 세션(과 그 하위 세션)은 한도가 풀려도 그 예약 시각에 이어 한다(server/scheduled-resume.ts).
    const root = liveRootOf(agent, byId);
    if (scheduledResumeAt(root.metadata)) continue;
    // 정한 시각까지 계속하라고 한 세션은 밤·주말에도 한도가 풀리는 대로 이어 한다.
    const keep = keepGoingOf(root.metadata);
    if (quiet && !keep) continue;
    const handle = paseo.agents.ref(agent.id);
    const planned = (agent.metadata?.[AUTO_RESUME_KEY] ?? null) as Planned | null;
    // 평일 주간 한도로 멈춘 세션: 다시 돌면(사람이 이어 했거나 한도 에러로 바뀜) 예정을 지우고, 아니면 그 시각에 이어 한다.
    const error = limitError(agent);
    // 연결이 끊겨 멈춘 세션은 server/offline-resume.ts 가 맡는다.
    if (planned?.offline && !error) continue;
    if (planned?.budget && !error) {
      if (agent.status === "running") await handle.setMetadata({ [AUTO_RESUME_KEY]: null });
      else if (!planned.delegated && now >= Date.parse(planned.at) + GRACE_MS) due.set(root.id, root);
      continue;
    }
    if (planned?.delegated && planned.error === error) continue;
    // 한도로 예정을 잡은 세션이 지금은 한도 에러가 아니다: 다른 세션의 메시지 등으로 깨어나 돌고 있거나, 다른 에러·종료로 멈췄다.
    // 한도가 풀리기 전에는 예정을 지우지 않는다(토큰이 없어 이어 갈 수 없다). 풀린 뒤에도 돌고 있으면 이어 간 것으로 보고 지우고,
    // 멈춰 있으면 이어 하기를 보낸다.
    if (planned && !planned.delegated && !error) {
      if (now < Date.parse(planned.at) + GRACE_MS) continue;
      if (agent.status === "running") await handle.setMetadata({ [AUTO_RESUME_KEY]: null });
      else due.set(root.id, root);
      continue;
    }
    const parsed = planned && planned.error === error ? Date.parse(planned.at) : parseLimitReset(error, Date.parse(agent.updatedAt));
    if (parsed === null || Number.isNaN(parsed)) {
      if (planned) await handle.setMetadata({ [AUTO_RESUME_KEY]: null });
      continue;
    }
    const resetAt = keep && !keep.paused && parsed < Date.parse(keep.until) ? parsed : plannedResetAt(parsed, holidays);
    if (now < resetAt + GRACE_MS) {
      if (!planned || planned.error !== error || resetAt !== parsed) {
        await handle.setMetadata({ [AUTO_RESUME_KEY]: { error, at: new Date(resetAt).toISOString() } });
      }
      continue;
    }
    due.set(root.id, root);
  }
  // 보낸 뒤 예정을 지운다. 이어 한 턴이 같은 글의 한도 에러로 다시 멈추면 새 에러 시각으로 다시 계산해 매분 되풀이하지 않는다.
  // 보내기에 실패하면 예정이 남아 다음 점검에 다시 보낸다.
  for (const root of due.values()) {
    try {
      await sendResume(paseo, agents, root, RESUME_PROMPT);
      await paseo.agents.ref(root.id).setMetadata({ [AUTO_RESUME_KEY]: null });
      console.log(`[dispatch-board] 한도 초기화 뒤 자동 이어하기: ${root.id} ${root.title ?? ""}`);
      notifyAgent(root.id, "한도가 풀려 이어 하기를 보냈습니다", root.title ?? root.id, `auto-resume:${root.id}`);
    } catch (err) {
      console.error("[dispatch-board] 자동 이어하기 실패", root.id, err instanceof Error ? err.message : err);
    }
  }
  return true;
}

/** 자동 이어하기를 끈다: 세션을 다시 열어 에러 상태를 대기로 풀고, 예정과 「확인 필요」 표시를 지운다. */
export async function stopAutoResume(paseo: PaseoApi, { agentId }: { agentId: string }) {
  const handle = paseo.agents.ref(agentId);
  const current = (await handle.refresh())?.agent;
  // reload 는 진행 중인 턴을 끊으므로 에러 상태일 때만 보낸다.
  if (current?.status === "error") await handle.reload();
  await handle.setMetadata({ [AUTO_RESUME_KEY]: null });
  await handle.clearAttention();
  return { ok: true as const };
}
