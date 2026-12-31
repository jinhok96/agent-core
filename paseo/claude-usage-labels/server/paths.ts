import type { PluginServerContext } from "@getpaseo/plugin/server";
import { join } from "node:path";
import { dataPath, paseoHome } from "./core/data-path";

/* 모듈은 server context 를 모르므로 진입점이 맨 먼저 openPaths 를 부른다. */

/** usage-log 플러그인의 사용 기록 폴더. */
export let eventsDir = "";
/** 주간 사용률. Claude 훅이 정해진 자리에서 읽는다. */
export let weeklyFile = "";
export let alertStateFile = "";
/** dispatch-board 가 알림으로 보내는 폴더. */
export let inboxDir = "";
export let daemonConfigFile = "";

export function openPaths(server: PluginServerContext) {
  eventsDir = dataPath(server, "usage-log/events");
  weeklyFile = dataPath(server, "claude-usage-labels/usage.json", "~/.claude/state/claude-usage.json");
  alertStateFile = dataPath(server, "claude-usage-labels/alerts.json");
  inboxDir = dataPath(server, "dispatch-board/notify-inbox");
  daemonConfigFile = join(paseoHome(server), "config.json");
}
