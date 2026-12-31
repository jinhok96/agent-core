// 운영체제마다 다른 것을 모은 곳. Windows 분기는 WINDOWS 로만 가르고, 나머지 운영체제의 길은 그대로 둔다.
// gh 래퍼와 함께 따로 설치되는 accounts.mjs·gh.mjs 는 이 파일을 쓰지 않는다.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { basename, delimiter, dirname, join, resolve } from "node:path";

export const WINDOWS = process.platform === "win32";

/** 빌드한 실행 파일의 이름. */
export const exe = (name) => (WINDOWS ? `${name}.exe` : name);

/** git 설정과 셸에 적는 경로. Git Bash 는 백슬래시를 escape 로 읽는다. */
export const slash = (path) => (WINDOWS ? path.replaceAll("\\", "/") : path);

/** 같은 폴더를 견주는 경로. Windows 에서는 드라이브 문자의 대소문자와 짧은 이름(RUNNER~1)까지 맞춘다. */
export const realpath = WINDOWS ? realpathSync.native : realpathSync;

/** 사용자가 복사해 쓰는 명령의 인자. Windows 의 cmd 는 작은따옴표를 모른다. */
export const copyQuote = (value) => (WINDOWS ? `"${value}"` : `'${value.replace(/'/g, `'\\''`)}'`);

/**
 * execFile·spawn 에 넘길 [명령, 인자, 옵션].
 * Windows 에서 npm·paseo 같은 .cmd 는 바로 실행되지 않아 cmd.exe 를 거친다. env 를 바꿔 부르면 그 env 를 준다.
 */
export function launch(command, args, env = process.env) {
  if (!WINDOWS) return [command, args, {}];
  const dirs = /[\\/]/.test(command) ? [""] : (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
  const file = dirs.flatMap((dir) => ["", ".exe", ".cmd", ".bat"].map((ext) => (dir ? join(dir, command + ext) : command + ext))).find((path) => /\.(exe|cmd|bat)$/i.test(path) && existsSync(path));
  if (!file || /\.exe$/i.test(file)) return [file ?? command, args, {}];
  const words = [file, ...args];
  // 따옴표 안에서도 cmd 가 풀어 버리는 글자는 안전하게 넘길 방법이 없다.
  const unsafe = words.find((word) => /["%\r\n]/.test(word));
  if (unsafe !== undefined) throw new Error(`${basename(file)} 에 넘길 수 없는 글자(" 나 %)가 있습니다: ${unsafe}`);
  return [env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${words.map((word) => `"${word}"`).join(" ")}"`], { windowsVerbatimArguments: true }];
}

const LOCKED = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * Windows 는 실행 중인 파일을 덮거나 지우지 못하지만 이름은 바꿀 수 있어 옆으로 치운다. 치워 둔 것은 끝난 뒤에 지우고, 아직 돌면 다음에 지운다.
 * 백신이 방금 쓴 파일을 잠깐 잡고 있는 것일 수도 있어 먼저 몇 번 기다린다. 끝내 안 되면 치운 것을 제자리에 돌려놓는다.
 */
function unlock(path, action) {
  if (!WINDOWS) return action();
  for (let tries = 0; ; tries++)
    try {
      action();
      break;
    } catch (error) {
      if (!LOCKED.has(error.code)) throw error;
      if (tries < 5) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
        continue;
      }
      if (!existsSync(path)) throw error;
      const aside = `${path}.old-${process.pid}-${Date.now()}`;
      renameSync(path, aside);
      try {
        action();
      } catch (again) {
        renameSync(aside, path);
        throw again;
      }
      break;
    }
  for (const name of existsSync(dirname(path)) ? readdirSync(dirname(path)) : [])
    if (name.startsWith(`${basename(path)}.old-`))
      try {
        rmSync(join(dirname(path), name));
      } catch {}
}

export const replaceFile = (from, to) => unlock(to, () => renameSync(from, to));
export const removeFile = (path) => unlock(path, () => rmSync(path, { force: true }));

/** Windows 의 Git Bash. PATH 의 bash 는 WSL 것일 수 있어 git 이 설치된 자리에서 찾는다. */
export function gitBash() {
  const given = process.env.CLAUDE_CODE_GIT_BASH_PATH;
  if (given && existsSync(given)) return given;
  try {
    const path = resolve(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "../../../bin/bash.exe");
    return existsSync(path) ? path : undefined;
  } catch {
    return undefined;
  }
}
