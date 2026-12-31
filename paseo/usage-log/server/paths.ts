import type { PluginServerContext } from "@getpaseo/plugin/server";
import { dataPath, paseoHome } from "./core/data-path";

/* 모듈은 server context 를 모르므로 진입점이 맨 먼저 openPaths 를 부른다. */

/** 하루 한 파일(YYYY-MM-DD.jsonl)의 사용 기록. */
export let eventsDir = "";
export let cacheDir = "";
export let paseoDir = "";

export function openPaths(server: PluginServerContext) {
  eventsDir = dataPath(server, "usage-log/events");
  cacheDir = dataPath(server, "usage-log/cache");
  paseoDir = paseoHome(server);
}
