import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { dataPath, paseoHome } from "./core/data-path";
import { expandHome, isInside, WINDOWS } from "./core/system";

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

/** 세션이 명령이나 답변에 적은 경로를 절대 경로로. Windows 의 세션은 Git Bash 라 `C:\…` 를 `/c/…` 로도 적는다. */
export function fullPath(path: string, from = "") {
  if (!WINDOWS) return resolve(from, expandHome(path));
  // 같은 파일이 두 이름이 되지 않게 드라이브 글자는 대문자로 맞춘다.
  return resolve(from, expandHome(path.replace(/^\/([a-z])(?:\/|$)/i, "$1:/"))).replace(/^[a-z]:/, (drive) => drive.toUpperCase());
}

/** 같은 폴더인지. Windows 에서는 구분자와 대소문자를 가리지 않는다. */
export const samePath = (a: string, b: string) => isInside(a, b) && isInside(b, a);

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
