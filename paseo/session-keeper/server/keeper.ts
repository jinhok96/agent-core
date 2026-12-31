import { execFile } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { currentState } from "./attention";

/** @getpaseo/client 는 설치본에 없어 Paseo 가 주는 타입에서 꺼낸다. */
type PaseoApi = PluginServerContext["paseo"];

const run = promisify(execFile);

const MIN = 60_000;
/** 캐시 TTL 1시간보다 앞서 갱신한다. */
export const PING_AFTER = 50 * MIN;
/** 이 시간을 넘긴 세션은 캐시가 식었다고 보고 핑하지 않는다. */
const CACHE_TTL = 60 * MIN;
/** 사람·PR 알림 없이 핑만 이만큼 이어지면 멈춘다. */
const MAX_PINGS = 20;
/** 평일 주간 사용률 상한(%). 사용량 훅의 상한과 같다. */
const WEEKDAY_WEEKLY_LIMIT_PCT = 98;
const PR_CHECK_EVERY = 5 * MIN;
/** 핑할 때가 지났는데 못 보낸 세션을 다시 볼 간격. */
const RETRY_MS = MIN;
const DONE_COLUMN = "done";

/** 금요일 18시부터 월요일 09시까지(로컬 시각)는 핑하지 않는다. 주말은 핑보다 월요일에 캐시를 다시 쓰는 쪽이 싸다. */
function isWeekend(now: number): boolean {
  const d = new Date(now);
  const day = d.getDay();
  const hour = d.getHours();
  return (day === 5 && hour >= 18) || day === 6 || day === 0 || (day === 1 && hour < 9);
}

/**
 * 퇴근 뒤인 18시부터 다음 날 08시까지(로컬 시각)는 핑하지 않는다. Claude 5시간 사용량 창이 08시 예약 작업
 * (usage-window-anchor)으로 시작해 점심시간 끝인 13시에 초기화되도록, 밤새 새 창을 여는 요청을 만들지 않는다.
 */
function isQuietHours(now: number): boolean {
  const hour = new Date(now).getHours();
  return hour >= 18 || hour < 8;
}

export const PING_PROMPT =
  "[session-keeper] 캐시 유지용 자동 메시지입니다. 도구를 쓰지 말고 '확인' 한 단어만 답하세요.";

/**
 * 이번 핑 뒤로 더 핑하지 않을 때(다음 핑 시각이 퇴근 뒤·주말이거나 횟수 한도) 보낸다. 진행 중인 세션은 캐시가 식기 전에
 * 정밀 compact 해 두면 재개할 때 큰 컨텍스트를 다시 쓰지 않는다. 컨텍스트 크기는 세션의 [context] 훅 줄로 판단한다.
 */
export function lastPingPrompt(reason: string): string {
  return (
    `[session-keeper] 캐시 유지가 이번이 마지막입니다(${reason}). 컨텍스트가 100k 이상이면 precise-compact 스킬로 ` +
    "정밀 compact 를 예약하세요. 100k 미만이면 도구를 쓰지 말고 '확인' 한 단어만 답하세요."
  );
}

/** 이번 핑이 마지막이면 그 이유, 아니면 null. 다음 핑은 이번 핑 턴이 끝나고 PING_AFTER 뒤에 온다. */
function lastPingReason(now: number, pings: number): string | null {
  if (pings + 1 >= MAX_PINGS) return `연속 ${MAX_PINGS}회 한도`;
  // 다음 핑은 이 핑 턴이 끝난 뒤 PING_AFTER 에 나가므로 턴 길이만큼 여유를 둔다(18시·주말 경계에서 마지막 핑 안내를 놓치지 않게).
  const next = now + PING_AFTER + 5 * MIN;
  if (isWeekend(next)) return "주말 동안 핑하지 않음";
  if (isQuietHours(next)) return "퇴근 뒤 핑하지 않음";
  return null;
}

/** 맨 앞은 레포 소유자에 맞는 계정으로 부르는 gh 래퍼(agent-core 의 bin/gh)다. 없으면 뒤의 gh 를 그대로 쓴다. */
const PATH = [
  `${process.env.HOME}/.local/share/agent-core/bin`,
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  `${process.env.HOME}/.local/bin`,
  process.env.PATH ?? "",
].join(":");
const PASEO = process.env.PASEO_CLI ?? `${process.env.HOME}/.local/bin/paseo`;

interface AgentState {
  /** 마지막 턴이 끝난 시각. 이 플러그인이 본 턴만 기록한다. */
  lastTurnEndAt?: number;
  lastWorkEndAt?: number;
  /** 사람·PR 알림 없이 이어진 핑 수. */
  pings: number;
  /** 플러그인이 턴 끝을 직접 봤다(캐시가 데워진 시각을 안다). */
  turnSeen?: boolean;
  /** 플러그인이 보낸 핑의 턴이 아직 안 끝났다. */
  pingPending?: boolean;
  /** 핑을 보낼 때 이미 「확인 필요」 표시가 있었다(핑 턴이 끝나도 표시를 지우지 않는다). */
  unreadBeforePing?: boolean;
  /** 머지를 확인한 PR URL. */
  mergedPr?: string;
  prCheckedAt?: number;
}

interface ListedAgent {
  id: string;
  status: string;
  cwd: string;
  background: boolean;
  labels?: Record<string, string>;
}

type State = Record<string, AgentState>;

export function createKeeper(paseo: PaseoApi, stateFile: string, boardFile: string, log: (msg: string) => void) {
  let state: State = load();

  function load(): State {
    if (!existsSync(stateFile)) return {};
    try {
      return JSON.parse(readFileSync(stateFile, "utf8")) as State;
    } catch {
      return {};
    }
  }

  function save() {
    const tmp = `${stateFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 1));
    renameSync(tmp, stateFile);
  }

  function entry(id: string): AgentState {
    state[id] ??= { pings: 0 };
    return state[id];
  }

  async function cli(cmd: string, args: string[], cwd?: string) {
    const { stdout } = await run(cmd, args, { cwd, env: { ...process.env, PATH }, timeout: 60_000 });
    return stdout;
  }

  /**
   * agent.turn.after: 핑 턴이면 횟수를 올리고, 다른 턴이면 0 으로 되돌린다.
   * 실패한 턴(사용량 한도·에러)은 API 를 부르지 못했을 수 있어 캐시를 데웠다고 보지 않는다. 시각을 그대로 두고,
   * 실패한 핑은 pingPending 을 남겨 캐시가 식을 때까지 다시 핑하지 않는다.
   * 핑 전에 안 읽은 표시가 없던 세션의 핑 턴이 끝나면 true 를 돌려준다(호출한 쪽이 그 표시를 지운다).
   */
  function onTurnEnd(agentId: string, failed: boolean): boolean {
    const e = entry(agentId);
    if (failed) {
      if (e.pingPending) log(`${agentId} 핑 턴 실패, 캐시가 식을 때까지 핑하지 않음`);
      return false;
    }
    const clearAttention = e.pingPending === true && e.unreadBeforePing === false;
    e.unreadBeforePing = undefined;
    e.lastTurnEndAt = Date.now();
    e.turnSeen = true;
    if (e.pingPending) {
      e.pings += 1;
      e.pingPending = false;
    } else {
      e.pings = 0;
      // 핑이 아닌 마지막 턴. dispatch-board 가 분배 작업 세션이 실제로 쉰 시간을 잴 때 읽는다(핑 턴은 쉰 시간을 되돌리지 않는다).
      e.lastWorkEndAt = e.lastTurnEndAt;
    }
    save();
    return clearAttention;
  }

  function onArchived(agentId: string) {
    delete state[agentId];
    save();
  }

  /** 에이전트의 PR 들: 라벨 `pr`(URL, 여럿이면 공백으로 이음) 우선, 없으면 작업 폴더 브랜치의 PR. */
  async function prUrlsOf(agent: ListedAgent): Promise<string[]> {
    const labeled = [...new Set((agent.labels?.pr ?? "").split(/[\s,]+/).filter(Boolean))];
    if (labeled.length) return labeled;
    const cwd = agent.cwd.replace(/^~/, process.env.HOME ?? "~");
    try {
      const branch = (await cli("git", ["-C", cwd, "branch", "--show-current"])).trim();
      if (!branch || /^(main|master|dev|develop|release\/.*)$/.test(branch)) return [];
      const out = await cli("gh", ["pr", "view", branch, "--json", "url"], cwd);
      return [(JSON.parse(out) as { url: string }).url];
    } catch {
      return [];
    }
  }

  /** PR 이 모두 머지되면 mergedPr 에 그때의 라벨(없으면 브랜치 PR URL)을 남긴다. 라벨에 PR 이 새로 붙으면 다시 확인한다. */
  async function checkMerged(agent: ListedAgent, e: AgentState, now: number) {
    const label = agent.labels?.pr ?? "";
    if (e.mergedPr && (!label || e.mergedPr === label)) return;
    e.mergedPr = undefined;
    if (e.prCheckedAt && now - e.prCheckedAt < PR_CHECK_EVERY) return;
    e.prCheckedAt = now;
    const urls = await prUrlsOf(agent);
    if (!urls.length) return;
    try {
      const states = await Promise.all(
        urls.map(async (url) => (JSON.parse(await cli("gh", ["pr", "view", url, "--json", "state"])) as { state: string }).state),
      );
      if (states.every((state) => state === "MERGED")) {
        e.mergedPr = label || urls[0];
        log(`${agent.id} PR 머지 확인 ${urls.join(" ")}`);
      }
    } catch (err) {
      log(`${agent.id} PR 상태 조회 실패 ${urls.join(" ")}: ${String(err)}`);
    }
  }

  /**
   * 세션에 연결된 계정에 쓸 수 있는 사용량이 남았는지 `paseo usage --agent` 로 본다(호스트 캐시).
   * 요약 창(5시간·주간) 중 하나라도 남은 양이 0 이면 핑이 한도에 걸려 실패하므로 보내지 않는다. 조회 실패는 null.
   * 평일에 주간 사용률이 WEEKDAY_WEEKLY_LIMIT_PCT 이상이면 사용량 훅이 핑을 막으므로 소진과 같이 본다.
   */
  async function hasQuota(agentId: string): Promise<boolean | null> {
    try {
      const reports = JSON.parse(await cli(PASEO, ["usage", "--agent", agentId, "--json"])) as {
        report?: { status: string; windows?: { id: string; label: string; summary?: boolean; usedPct?: number; remainingPct?: number }[] };
      }[];
      const report = reports[0]?.report;
      if (report?.status !== "available") return null;
      const weekday = new Date().getDay() % 6 !== 0;
      const empty = (report.windows ?? []).filter(
        (w) => w.summary && ((w.remainingPct ?? 1) <= 0 || (weekday && w.id === "weekly" && (w.usedPct ?? 0) >= WEEKDAY_WEEKLY_LIMIT_PCT)),
      );
      if (empty.length) log(`${agentId} 계정 사용량 소진(${empty.map((w) => w.label).join(", ")}), 핑하지 않음`);
      return empty.length === 0;
    } catch (err) {
      log(`${agentId} 계정 사용량 조회 실패, 핑하지 않음: ${String(err)}`);
      return null;
    }
  }

  /** 연결된 작업 보드 카드가 모두 「완료」 칸인 세션 id. 완료 아닌 카드가 하나라도 있으면 빠진다. 보드가 없거나 못 읽으면 빈 집합. */
  function doneSessions(): Set<string> {
    try {
      const board = JSON.parse(readFileSync(boardFile, "utf8")) as { cards?: { column: string; sessionId: string | null }[] };
      const linked = (board.cards ?? []).filter((c) => c.sessionId);
      const open = new Set(linked.filter((c) => c.column !== DONE_COLUMN).map((c) => c.sessionId as string));
      return new Set(linked.filter((c) => c.column === DONE_COLUMN && !open.has(c.sessionId as string)).map((c) => c.sessionId as string));
    } catch {
      return new Set();
    }
  }

  /** stopped 가 참이면(플러그인 리로드) 핑과 저장을 멈춘다. 새 인스턴스가 쓴 상태 파일을 낡은 값으로 덮지 않게. */
  async function tick(stopped: () => boolean = () => false) {
    const now = Date.now();
    const done = doneSessions();
    let agents: ListedAgent[];
    try {
      agents = JSON.parse(await cli(PASEO, ["ls", "-g", "--json"])) as ListedAgent[];
    } catch (err) {
      log(`에이전트 목록 실패: ${String(err)}`);
      return;
    }

    if (!Array.isArray(agents)) return log("에이전트 목록이 배열이 아닙니다");
    for (const agent of agents) {
      if (stopped()) return;
      // 예약 실행·백그라운드 도우미는 대상이 아니다. 사용자가 말을 건 예약 실행(dispatch-board 가 다는 라벨)은 일반 세션이다.
      if (agent.background || (agent.labels?.["paseo.schedule-id"] && !agent.labels["routine-adopted"])) continue;
      const e = entry(agent.id);
      // 플러그인이 시작된 뒤 본 턴이 없으면 지금부터 센다. 캐시 상태는 모르므로 핑하지 않는다.
      e.lastTurnEndAt ??= now;
      if (agent.status !== "idle") continue;
      const idle = now - e.lastTurnEndAt;

      await checkMerged(agent, e, now);

      // 머지된 세션은 캐시를 살리지 않는다.
      if (e.mergedPr) continue;

      // 작업 보드 「완료」 칸 세션과 그 하위 세션은 끝난 일이라 캐시를 살리지 않는다.
      const parent = agent.labels?.["paseo.parent-agent-id"];
      if (done.has(agent.id) || (parent && done.has(parent))) continue;

      // 핑이 턴을 못 연 채 캐시가 식었으면 표시를 푼다.
      if (e.pingPending && idle >= CACHE_TTL) e.pingPending = false;
      if (!e.turnSeen || e.pingPending || e.pings >= MAX_PINGS || isWeekend(now) || isQuietHours(now)) continue;
      if (idle < PING_AFTER || idle >= CACHE_TTL) continue;
      // 계정에 남은 사용량이 있을 때만 보낸다. 없거나 모르면 RETRY_MS 뒤 다시 본다.
      if (!(await hasQuota(agent.id))) continue;
      try {
        // 목록을 읽은 뒤 PR·사용량 확인으로 수십 초가 지났을 수 있다. 그사이 턴이 시작됐거나 창을 벗어났으면 보내지 않는다.
        const fresh = await currentState(paseo, agent.id);
        const idleNow = Date.now() - (e.lastTurnEndAt ?? now);
        if (fresh && fresh.status !== "idle") continue;
        if (idleNow < PING_AFTER || idleNow >= CACHE_TTL) continue;
        e.unreadBeforePing = fresh?.unread ?? true;
        e.pingPending = true;
        save();
        const last = lastPingReason(now, e.pings);
        await cli(PASEO, ["send", agent.id, "--no-wait", "--prompt", last ? lastPingPrompt(last) : PING_PROMPT]);
        log(`${agent.id} 캐시 핑 ${e.pings + 1}/${MAX_PINGS} (무활동 ${Math.round(idle / MIN)}분)${last ? `, 마지막 핑: ${last}` : ""}`);
      } catch (err) {
        e.pingPending = false;
        log(`${agent.id} 핑 실패: ${String(err)}`);
      }
    }

    if (stopped()) return;
    // 목록에서 사라진(보관·삭제) 에이전트 기록을 치운다.
    const live = new Set(agents.map((a) => a.id));
    for (const id of Object.keys(state)) if (!live.has(id)) delete state[id];
    save();
  }

  /**
   * 다음에 핑할지 볼 시각: 핑할 수 있는 세션의 「마지막 턴 끝 + PING_AFTER」 중 가장 이른 것. 없으면 null.
   * 그 시각에만 tick 을 돌리면 되므로 분마다 목록을 읽지 않는다. 핑할 때가 지났는데 아직 못 보낸 세션(목록 실패 등)은
   * 캐시가 식기 전까지 RETRY_MS 뒤에 다시 본다.
   */
  function nextCheckAt(now = Date.now()): number | null {
    const times = Object.values(state)
      .filter((e) => e.turnSeen && e.lastTurnEndAt !== undefined && !e.pingPending && !e.mergedPr && e.pings < MAX_PINGS)
      .filter((e) => now - (e.lastTurnEndAt as number) < CACHE_TTL)
      .map((e) => (e.lastTurnEndAt as number) + PING_AFTER)
      .map((t) => (t > now ? t : now + RETRY_MS));
    return times.length ? Math.min(...times) : null;
  }

  return { onTurnEnd, onArchived, tick, nextCheckAt };
}
