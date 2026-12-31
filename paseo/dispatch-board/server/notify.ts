import type { PluginNotifications, PluginNotificationSendInput } from "@getpaseo/plugin/server";
import type { PrInfo } from "../shared/contracts";

/*
 * 보드 고유 사건을 Paseo 알림으로 보낸다(Paseo 0.18 플러그인 알림). 세션 턴 종료·권한 요청은 Paseo 가 직접 알린다.
 * 알림을 누르면 open 대상(세션)으로 간다. 같은 key 는 60초 안에 한 번만 간다.
 */
let notifications: PluginNotifications | null = null;

export function setNotifications(target: PluginNotifications | null) {
  notifications = target;
}

export function notify(input: PluginNotificationSendInput) {
  notifications?.send(input).catch((error) => console.error("[dispatch-board] 알림 실패", error instanceof Error ? error.message : error));
}

export function notifyAgent(agentId: string, title: string, body: string, key: string) {
  notify({ title, body, key, open: { type: "agent", agentId } });
}

/** PR URL 마다 마지막으로 본 상태. 플러그인을 다시 띄운 뒤 처음 본 상태는 기준으로만 쓰고 알리지 않는다. */
const seenPrs = new Map<string, Pick<PrInfo, "state" | "checks">>();

/** 머지되거나 CI 가 실패로 바뀐 PR 을 그 세션으로 알린다. */
export function notifyPrChanges(agentId: string, sessionTitle: string, prs: (PrInfo | undefined)[]) {
  for (const pr of prs) {
    if (!pr) continue;
    const before = seenPrs.get(pr.url);
    seenPrs.set(pr.url, { state: pr.state, checks: pr.checks });
    if (!before) continue;
    if (before.state !== "MERGED" && pr.state === "MERGED") {
      notifyAgent(agentId, `PR #${pr.number} 머지됨`, `${pr.title} — ${sessionTitle}`, `pr-merged:${pr.url}`);
    } else if (pr.state === "OPEN" && before.checks !== "fail" && pr.checks === "fail") {
      notifyAgent(agentId, `PR #${pr.number} CI 실패`, `${pr.title} — ${sessionTitle}`, `pr-fail:${pr.url}`);
    }
  }
}
