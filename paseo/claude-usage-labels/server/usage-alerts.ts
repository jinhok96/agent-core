// 세션(5시간)·주간 사용률이 임계값을 처음 넘으면 notify-inbox 폴더에 알림 파일을 넣는다(dispatch-board 가 Paseo 알림으로 보낸다).
// 같은 초기화 주기 안에서는 임계값마다 한 번만 보내고, 마지막으로 알린 임계값은 상태 파일에 둔다.
// 주간 98% 는 사용량 훅이 평일에 Claude Code 를 멈추는 선이라 임계값은 그 아래(95%)까지만 둔다.
import type { UsageReport } from "@getpaseo/plugin/server/usage";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { rename } from "./core/system";
import { alertStateFile, inboxDir } from "./paths.js";

const THRESHOLDS = [95, 90, 80];
const WINDOW_LABELS: Record<string, string> = { five_hour: "세션(5시간)", weekly: "주간" };
// 턴에서 관찰한 값과 API 로 가져온 값의 초기화 시각이 조금 달라도 같은 주기로 본다.
const SAME_PERIOD_MS = 10 * 60_000;

type Alerted = Record<string, { resetsAt: string | null; threshold: number }>;
let alerted: Alerted | undefined;
let queue = Promise.resolve();

function samePeriod(a: string | null, b: string | null): boolean {
  if (!a || !b) return a === b;
  return Math.abs(Date.parse(a) - Date.parse(b)) < SAME_PERIOD_MS;
}

function resetText(resetsAt: string): string {
  return new Date(resetsAt).toLocaleString("ko-KR", {
    month: "numeric",
    day: "numeric",
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

async function check(report: Extract<UsageReport, { status: "available" }>): Promise<void> {
  if (!alerted) {
    try {
      alerted = JSON.parse(await readFile(alertStateFile, "utf8")) as Alerted;
    } catch {
      alerted = {};
    }
  }
  for (const window of report.windows) {
    const label = WINDOW_LABELS[window.id];
    if (!label || window.usedPct == null) continue;
    const resetsAt = window.resetsAt ?? null;
    // 초기화가 지난 옛 값(마지막 성공 보고서)으로는 알리지 않는다.
    if (resetsAt && Date.parse(resetsAt) <= Date.now()) continue;
    const threshold = THRESHOLDS.find((value) => window.usedPct! >= value);
    if (!threshold) continue;
    const last = alerted[window.id];
    if (last && samePeriod(last.resetsAt, resetsAt) && last.threshold >= threshold) continue;

    const body = [
      `현재 ${Math.round(window.usedPct)}%`,
      resetsAt ? `초기화 ${resetText(resetsAt)}` : "",
      window.id === "weekly" ? "평일에는 98% 에서 멈춥니다" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const name = `claude-usage-${window.id}-${threshold}-${Date.now()}.json`;
    await mkdir(inboxDir, { recursive: true });
    // 반쯤 쓴 파일을 읽지 않게 .tmp 로 쓰고 옮긴다.
    await writeFile(
      join(inboxDir, `${name}.tmp`),
      JSON.stringify({ title: `Claude ${label} 사용량 ${threshold}% 넘음`, body, key: `claude-usage:${window.id}:${threshold}` }),
    );
    await rename(join(inboxDir, `${name}.tmp`), join(inboxDir, name));
    alerted[window.id] = { resetsAt, threshold };
    await mkdir(dirname(alertStateFile), { recursive: true });
    await writeFile(alertStateFile, `${JSON.stringify(alerted)}\n`);
  }
}

export function alertUsage(report: Extract<UsageReport, { status: "available" }>): Promise<void> {
  queue = queue
    .then(() => check(report))
    .catch((err) => console.warn({ err }, "Failed to send Claude usage alert"));
  return queue;
}
