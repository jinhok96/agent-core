import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { dataPath, paseoHome } from "./core/data-path";

/* 데이터와 Paseo 파일의 자리. 모듈은 server context 를 모르므로 진입점이 맨 먼저 openPaths 를 부른다. */

let context: { readonly dataDir: string } | null = null;

export function openPaths(server: { readonly dataDir: string }) {
  context = server;
}

function opened() {
  if (!context) throw new Error("openPaths 를 부르기 전입니다");
  return context;
}

/** 이 플러그인의 데이터 파일이나 폴더. 프로필의 `paseo.data` 는 `dispatch-board/<이름>` 으로 자리를 바꾼다. fallback 은 훅·스크립트·스킬이 정해진 자리에서 쓰는 것만 준다. */
export const dataFile = (name: string, fallback?: string) => dataPath(opened(), `dispatch-board/${name}`, fallback);

/** usage-log 플러그인이 쌓은 기록. */
export const usageLogFile = (name: string) => dataPath(opened(), `usage-log/${name}`);

/** 데몬의 폴더(PASEO_HOME)에 있는 파일. */
export const paseoFile = (...path: string[]) => join(paseoHome(opened()), ...path);

/** 이 플러그인이 설치된 폴더. 서버는 번들로 돌아 자기 폴더를 모르므로 데몬의 config.json 에서 찾는다. */
export async function pluginDir() {
  const config = JSON.parse(await readFile(paseoFile("config.json"), "utf8")) as { plugins?: Record<string, { path?: string }> };
  return config.plugins?.["dispatch-board"]?.path;
}

/** 세션 에이전트용 화면 안내. agent-core apply 가 플러그인 폴더들 옆에 설치한다. 없으면 null. */
export async function agentGuide() {
  const dir = await pluginDir().catch(() => undefined);
  const guide = dir && join(dirname(dir), "AGENT-GUIDE.md");
  return guide && existsSync(guide) ? guide : null;
}
