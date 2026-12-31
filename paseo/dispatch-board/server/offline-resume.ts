import type { PaseoApi } from "./paseo-api";
import { AUTO_RESUME_KEY, isRoutineLabels, scheduledResumeAt } from "../shared/contracts";
import { liveRootOf, sendResume, type ListedAgent, type ListedEntries, type Planned } from "./auto-resume";
import { listAllAgents } from "./list-all";
import { notify } from "./notify";
import { isArchivedIn, liveWorkspaceIds } from "./sessions";

/*
 * 인터넷이 끊겨 멈춘 세션을 연결이 돌아오면 이어 가게 한다.
 * Claude Code 는 몇 분 동안 다시 시도하다가 「API Error: Connection refused … (ECONNREFUSED)」 로 턴을 실패로 끝내고, 아무도 다시
 * 시키지 않으면 그대로 멈춰 있다(2026-12-25 에 두 번 끊겨 세션마다 「이어서」를 하나씩 쳤다).
 * 한도 에러와 같은 예정(AUTO_RESUME_KEY)에 offline 을 달아 두고, 같은 규칙으로 최상위 세션에만 보낸다. 다른 점은 시각이 아니라
 * 연결을 기다리는 것과, 일하던 중에 끊긴 것이라 근무 시간으로 미루지 않는 것이다.
 */

const OFFLINE_ERROR = /API Error: .*(ECONN(REFUSED|RESET|ABORTED)|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|ENETDOWN|EHOSTUNREACH|Connection (refused|error|closed|reset)|Unable to connect|Request timed out)/i;

const HOUR_MS = 3_600_000;
/** 이보다 오래전에 멈춘 세션은 처음 볼 때 이어 하기를 걸지 않는다(버려 둔 세션을 깨우지 않게). */
const FRESH_MS = 6 * HOUR_MS;
/** 멈춘 지 이보다 오래되면 03~08시에는 보내지 않는다. 막 끊긴 세션은 이미 열린 5시간 사용량 창 안이라 상관없다. */
const NIGHT_MS = 3 * HOUR_MS;
/** 연결은 되는데 Claude 요청만 막힐 때 되풀이하지 않게, 한 세션에 BURST_MS 동안 이만큼만 보낸다. */
const MAX_SENDS = 3;
const BURST_MS = 30 * 60_000;
const sent = new Map<string, number[]>();

const PROMPT =
  "[auto-resume] 인터넷 연결이 끊겨 멈췄다가 다시 연결되어 자동으로 이어 합니다. 연결 에러로 끊긴 작업을 이어서 진행하세요.";

const isOffline = (agent: ListedAgent) => agent.status === "error" && OFFLINE_ERROR.test(agent.lastError ?? "");

/** 지금 이어 하기를 보내도 되는 때인가(server/due.ts 도 같은 규칙으로 다음 점검 시각을 잡는다). */
export function offlineQuiet(stoppedAt: number, now: number) {
  const hour = new Date(now).getHours();
  return hour >= 3 && hour < 8 && now - stoppedAt > NIGHT_MS;
}

/** Claude API 서버까지 닿는가. 인증 없이 주소만 두드리며, 어떤 응답이든 오면 연결된 것이다. */
async function online() {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 5_000);
  try {
    await fetch("https://api.anthropic.com/", { method: "HEAD", redirect: "manual", signal: abort.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** 다룰 세션이 있어 metadata 를 쓰거나 메시지를 보냈으면 true. 기다리는 동안은 server/due.ts 가 1분마다 다시 부른다. */
export async function resumeOfflineSessions(paseo: PaseoApi, listed: ListedEntries, now = Date.now(), isOnline = online): Promise<boolean> {
  const plannedOf = (agent: ListedAgent) => (agent.metadata?.[AUTO_RESUME_KEY] ?? null) as Planned | null;
  if (!listed.some(({ agent }) => isOffline(agent) || plannedOf(agent)?.offline)) return false;
  const { entries } = await listAllAgents(paseo);
  const archived = isArchivedIn(await liveWorkspaceIds(paseo));
  const agents = entries.map((e) => e.agent).filter((a) => !archived(a));
  const byId = new Map(agents.map((a) => [a.id, a]));
  const due = new Map<string, ListedAgent>();
  let changed = false;
  for (const agent of agents) {
    if (agent.background || isRoutineLabels(agent.labels)) continue;
    const root = liveRootOf(agent, byId);
    // 작업 예약이 걸린 세션은 그 시각에 이어 한다(server/scheduled-resume.ts).
    if (scheduledResumeAt(root.metadata)) continue;
    let planned = plannedOf(agent);
    const stopped = isOffline(agent);
    // 다시 돌거나(사람이 이어 했거나 상위가 시킴) 에러를 푼 세션은 예정을 지운다. 데몬 재시작 뒤의 closed 는 아직 멈춰 있는 것이다.
    if (planned?.offline && !stopped && agent.status !== "closed") {
      await paseo.agents.ref(agent.id).setMetadata({ [AUTO_RESUME_KEY]: null });
      changed = true;
      continue;
    }
    if (stopped && !planned && now - Date.parse(agent.updatedAt) < FRESH_MS) {
      planned = { error: agent.lastError ?? "", at: agent.updatedAt, offline: true };
      await paseo.agents.ref(agent.id).setMetadata({ [AUTO_RESUME_KEY]: planned });
      agent.metadata = { ...agent.metadata, [AUTO_RESUME_KEY]: planned };
      changed = true;
    }
    if (!planned?.offline || planned.delegated || offlineQuiet(Date.parse(planned.at), now)) continue;
    if ((sent.get(root.id) ?? []).filter((at) => now - at < BURST_MS).length < MAX_SENDS) due.set(root.id, root);
  }
  if (!due.size || !(await isOnline())) return changed;
  const resumed: ListedAgent[] = [];
  for (const root of due.values()) {
    try {
      await sendResume(paseo, agents, root, PROMPT);
      await paseo.agents.ref(root.id).setMetadata({ [AUTO_RESUME_KEY]: null });
      sent.set(root.id, [...(sent.get(root.id) ?? []).filter((at) => now - at < BURST_MS), now]);
      resumed.push(root);
      console.log(`[dispatch-board] 연결이 돌아와 자동 이어하기: ${root.id} ${root.title ?? ""}`);
    } catch (err) {
      console.error("[dispatch-board] 연결 뒤 자동 이어하기 실패", root.id, err instanceof Error ? err.message : err);
    }
  }
  if (resumed.length) {
    notify({
      title: resumed.length > 1 ? `인터넷이 돌아와 멈춘 세션 ${resumed.length}개를 이어 갑니다` : "인터넷이 돌아와 멈춘 세션을 이어 갑니다",
      body: resumed.map((a) => a.title ?? "제목 없음").join(", "),
      key: "offline-resume",
      open: { type: "agent", agentId: resumed[0].id },
    });
  }
  return true;
}
