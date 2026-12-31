import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DATA } from "./config";

/**
 * 데이터 파일이나 폴더의 자리. name 은 `<플러그인 id>/<이름>` 이고, 다른 플러그인의 데이터도 같은 이름으로 찾는다.
 * 기본은 Paseo 가 플러그인마다 주는 폴더(`<PASEO_HOME>/plugin-data/<id>`)이고, 프로필이나 기기 설정의 `paseo.data` 가 바꾼다.
 */
export function dataPath(server: { readonly dataDir: string }, name: `${string}/${string}`): string {
  const moved = DATA[name];
  return moved === undefined ? join(dirname(server.dataDir), name) : moved.replace(/^~(?=\/|$)/, homedir());
}
