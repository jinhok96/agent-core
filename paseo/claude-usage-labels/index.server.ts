// server/, shared/, icon.svg 는 Paseo 0.22.4 내장 claude-usage-source 를 그대로 복사한 것이다(server/usage-alerts.ts 는 빼고).
// 원본과 다른 곳: server/usage.ts 의 키체인 메모리 캐시(keychainCache·forgetKeychain, 복사본 갱신 때 다시 넣는다),
// server/daemon-link.ts 의 설정 파일 경로와 보고서 타입, server/paths.ts 와 이 파일.
// 이 파일은 가져온 사용량 창의 shortLabel 을 초기화 시각 기준으로 바꾼다(임계 알림은 server/usage-alerts.ts).
// 사용량은 Claude API 를 직접 부르지 않고 데몬이 캐시한 내장 소스(claude) 결과를 쓴다.
// 내장 소스를 끌 수 없어 두 소스가 같은 API 를 따로 부르면 429 가 잦기 때문이다.
//
// 데몬은 작업 중 관찰한 사용량을 내장 소스에만 바로 반영하고(이 소스는 5분 캐시가 끝나야 다시 조회),
// 앱은 5분마다 목록을 다시 읽는다. 그래서 데몬에 클라이언트로 붙어
// - fetch 때 내장 소스 보고서를 id 로 바로 읽고(이 소스 id 를 빼야 데몬이 진행 중인 이 fetch 를 기다리지 않는다),
// - 내장 소스가 바뀌었다는 푸시를 받으면 이 소스를 강제 새로고침해 데몬 캐시를 최신으로 둔다.
// 둘 다 Claude API 를 더 부르지 않는다. 내장 소스 캐시가 지났을 때만 데몬이 평소처럼 한 번 다시 부른다.
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { UsageReport, UsageWindow } from "@getpaseo/plugin/server/usage";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { inputSchema } from "./shared/input.js";
import { linkDaemon, type DaemonLink, type ReportEntry } from "./server/daemon-link.js";
import { discover } from "./server/usage.js";
import { eventsDir, openPaths, weeklyFile } from "./server/paths.js";
import { alertUsage } from "./server/usage-alerts.js";

const BUILTIN_SOURCE = "claude";
const OWN_SOURCE = "claude-labels";
// 강제 새로고침마다 데몬이 provider 설치 확인을 다시 하므로, 푸시가 잦아도 이보다 자주 하지 않는다.
const REFRESH_GAP_MS = 60_000;
// 데몬은 이 소스 fetch 를 20초에 끊는다. 내장 소스가 API 를 다시 부르느라 늦으면 그 전에 마지막 값을 쓴다.
const BUILTIN_WAIT_MS = 15_000;
// 내장 소스 값을 이만큼 전에 받았으면 fetch 가 데몬에 다시 묻지 않고 그 값을 쓴다.
// 내장 소스가 바뀌면 푸시로 바로 받으므로, 푸시 뒤 강제 새로고침이 데몬 요청을 한 번 더 만들지 않게 한다.
const BUILTIN_FRESH_MS = 30_000;

let link: DaemonLink | null = null;
let builtinId: string | undefined;
let builtinReport: UsageReport | undefined;
let builtinAt = 0;
let ownIds: string[] = [];
// 0.20.3 discover 는 로컬 계정 uuid 로 계정을 찾아 profile API 를 부르지 않고, 계정 이름(이메일)은 fetch 때
// 받은 profile 캐시에서만 얻는다. 이 소스 fetch 는 API 를 안 부르므로 내장 소스 보고서의 계정 이름을 계정 키별로 빌려 쓴다.
const builtinLabels = new Map<string, string>();

function takeBuiltin(entry: ReportEntry): void {
  builtinId = entry.id;
  if (entry.account.label) builtinLabels.set(entry.id.slice(BUILTIN_SOURCE.length + 1), entry.account.label);
  const report = (
    entry.report.status === "available" ? entry.report : entry.lastSuccessful?.report
  ) as UsageReport | undefined;
  if (report?.status === "available") {
    builtinReport = report;
    if (entry.report.status === "available") builtinAt = Date.now();
    void saveWeekly(report);
    void logUsage(report);
    void alertUsage(report);
  }
}

// 사용률(5시간·주간 %)이 바뀔 때마다 usage-log 의 사용 기록(YYYY-MM-DD.jsonl)에 한 줄 남겨 사용 통계 화면이 추이를 그린다.
let loggedUsage = "";

async function logUsage(report: Extract<UsageReport, { status: "available" }>): Promise<void> {
  const pct = (id: string) => report.windows.find((window) => window.id === id)?.usedPct ?? null;
  const fiveHour = pct("five_hour");
  const weekly = pct("weekly");
  const key = `${fiveHour}|${weekly}`;
  if (key === loggedUsage || (fiveHour === null && weekly === null)) return;
  loggedUsage = key;
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const file = join(eventsDir, `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.jsonl`);
  try {
    await mkdir(eventsDir, { recursive: true });
    await appendFile(file, `${JSON.stringify({ t: now.getTime(), src: "daemon", type: "claude.usage", fiveHour, weekly })}\n`);
  } catch (err) {
    loggedUsage = "";
    console.warn({ err }, "Failed to log Claude usage");
  }
}

// 주간 사용률을 파일로 남긴다. 사용량 훅이 읽어 평일에 98% 이상이면 Claude Code 를 멈춘다.
let savedWeekly = "";

async function saveWeekly(report: Extract<UsageReport, { status: "available" }>): Promise<void> {
  const weekly = report.windows.find((window) => window.id === "weekly");
  if (weekly?.usedPct == null) return;
  const key = `${weekly.usedPct}|${weekly.resetsAt ?? ""}`;
  if (key === savedWeekly) return;
  savedWeekly = key;
  const data = { weeklyPct: weekly.usedPct, resetsAt: weekly.resetsAt ?? null, updatedAt: new Date().toISOString() };
  try {
    await mkdir(dirname(weeklyFile), { recursive: true });
    await writeFile(weeklyFile, `${JSON.stringify(data)}\n`);
  } catch (err) {
    savedWeekly = "";
    console.warn({ err }, "Failed to save weekly Claude usage");
  }
}

async function readBuiltin(): Promise<void> {
  if (!link?.connected || !builtinId) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), BUILTIN_WAIT_MS);
  });
  try {
    const reports = await Promise.race([link.listUsageReports({ reportIds: [builtinId] }), timeout]);
    const entry = reports?.find((report) => report.sourceId === BUILTIN_SOURCE);
    if (entry) takeBuiltin(entry);
  } catch (err) {
    console.warn({ err }, "Failed to read built-in Claude usage from the daemon");
  } finally {
    clearTimeout(timer);
  }
}

function followBuiltin(): () => void {
  let lastRefresh = 0;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;

  const scheduleRefresh = () => {
    if (refreshTimer || ownIds.length === 0) return;
    refreshTimer = setTimeout(
      () => {
        refreshTimer = undefined;
        lastRefresh = Date.now();
        link
          ?.listUsageReports({ reportIds: ownIds, forceRefresh: true })
          .catch((err) => console.warn({ err }, "Failed to refresh Claude usage labels"));
      },
      Math.max(0, lastRefresh + REFRESH_GAP_MS - Date.now()),
    );
  };

  // 연결될 때마다 전체 목록에서 두 소스의 보고서 id 를 다시 찾는다.
  const sync = async (linked: DaemonLink) => {
    const reports = await linked.listUsageReports();
    if (link !== linked) return;
    for (const entry of reports) if (entry.sourceId === BUILTIN_SOURCE) takeBuiltin(entry);
    ownIds = reports.filter((entry) => entry.sourceId === OWN_SOURCE).map((entry) => entry.id);
    scheduleRefresh();
  };

  const linked = linkDaemon(
    () => void sync(linked).catch((err) => console.warn({ err }, "Failed to list usage reports")),
    (report) => {
      if (report.sourceId !== BUILTIN_SOURCE) return;
      takeBuiltin(report);
      scheduleRefresh();
    },
  );
  link = linked;

  return () => {
    clearTimeout(refreshTimer);
    linked.close();
    link = null;
  };
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

// 5h: 세션 초기화 시각(로컬 HH:mm)
function resetClock(resetsAt: Date): string {
  const hh = String(resetsAt.getHours()).padStart(2, "0");
  const mm = String(resetsAt.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

// wk: 주간 초기화까지 남은 기간(1일 이상이면 일, 미만이면 시간)
function remaining(resetsAt: Date): string {
  const ms = resetsAt.getTime() - Date.now();
  if (ms >= DAY_MS) return `${Math.floor(ms / DAY_MS)}d`;
  return `${Math.max(1, Math.ceil(ms / HOUR_MS))}h`;
}

function relabel(window: UsageWindow): UsageWindow {
  if (!window.resetsAt) return window;
  const resetsAt = new Date(window.resetsAt);
  if (Number.isNaN(resetsAt.getTime())) return window;
  if (window.id === "five_hour") return { ...window, shortLabel: resetClock(resetsAt) };
  if (window.id === "weekly") return { ...window, shortLabel: remaining(resetsAt) };
  return window;
}

export default function contribute(server: PluginServerContext) {
  openPaths(server);
  server.registerUsageSource({
    id: "claude-labels",
    label: "Claude",
    icon: "icon.svg",
    provider: "claude",
    providers: ["claude", "pi"],
    locatorEnvKeys: ["CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR", "PI_CODING_AGENT_DIR"],
    input: inputSchema,
    // 작성창의 컨텍스트 팝오버는 세션 범위(session)로 소스를 찾고 사용량 창의 「소스 숨기기」를 적용하지 않는다.
    // 거기서는 라벨이 아니라 「세션」·「주간」 전체 이름을 보여 줘 내장 소스와 똑같으므로, 세션 범위에서는 빠져 중복을 없앤다.
    discover: async (scope) =>
      scope.kind === "session"
        ? []
        : (await discover(scope)).map((account) => {
            const label = account.label ?? builtinLabels.get(account.key);
            return label ? { ...account, label } : account;
          }),
    fetch: async (): Promise<UsageReport> => {
      if (Date.now() - builtinAt >= BUILTIN_FRESH_MS) await readBuiltin();
      const report = builtinReport;
      if (report?.status !== "available")
        throw new Error("Waiting for the built-in Claude usage source.");
      // 내장 소스가 오류일 때 빌려 온 마지막 성공 보고서는 이미 초기화된 창을 담을 수 있다. 지난 창은 옛 % 로 보이지 않게 뺀다.
      const live = report.windows.filter((w) => !w.resetsAt || !(Date.parse(w.resetsAt) <= Date.now()));
      if (live.length === 0) throw new Error("Waiting for the built-in Claude usage source.");
      return { ...report, windows: live.map(relabel) };
    },
  });
  return followBuiltin();
}
