import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DATA } from "./config";

/** 데몬의 폴더(PASEO_HOME). dataDir 이 `<PASEO_HOME>/plugin-data/<id>` 라 거기서 거슬러 올라간다. */
export const paseoHome = (server: { readonly dataDir: string }) => dirname(dirname(server.dataDir));

/**
 * 데이터 파일이나 폴더의 자리. name 은 `<플러그인 id>/<이름>` 이고, 다른 플러그인의 데이터도 같은 이름으로 찾는다.
 * 기본은 Paseo 가 플러그인마다 주는 폴더(`<PASEO_HOME>/plugin-data/<id>`)이고, 프로필이나 기기 설정의 `paseo.data` 가 바꾼다.
 * fallback 은 플러그인 밖(훅·다른 플러그인)이 정해진 자리에서 읽는 파일만 준다. 설정이 없을 때 기본 폴더 대신 쓴다.
 */
export function dataPath(server: { readonly dataDir: string }, name: `${string}/${string}`, fallback?: string): string {
  const moved = DATA[name] ?? fallback;
  return moved === undefined ? join(dirname(server.dataDir), name) : moved.replace(/^~(?=\/|$)/, homedir());
}
