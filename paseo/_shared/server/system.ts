import { spawnProcess, terminateProcess } from "@getpaseo/plugin/server";
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import type { Writable } from "node:stream";
import { promisify } from "node:util";

/* 운영체제마다 다른 것을 모은 곳. 쓰는 법은 paseo/README.md 「운영체제 차이」 에 있다. */

export const WINDOWS = process.platform === "win32";

/** 홈 폴더. Windows 에는 HOME 환경 변수가 없을 수 있어 env 로 읽지 않는다. */
export const HOME = homedir();

/** 앞의 `~` 를 홈 폴더로 바꾼다. */
export function expandHome(path: string): string {
  if (!WINDOWS) return path.replace(/^~(?=\/|$)/, () => HOME);
  return /^~(?=[\\/]|$)/.test(path) ? normalize(HOME + path.slice(1)) : path;
}

/** path 가 dir 이거나 그 안인지. Windows 에서는 구분자와 대소문자가 달라도 같은 경로로 본다. */
export function isInside(path: string, dir: string): boolean {
  if (!WINDOWS) return path === dir || path.startsWith(`${dir}/`);
  const rel = relative(dir, path);
  return !isAbsolute(rel) && rel.split(sep)[0] !== "..";
}

/**
 * 자식 프로세스의 PATH. 데몬은 셸 설정 없이 떠서 PATH 가 짧을 수 있다.
 * 맨 앞은 레포 소유자에 맞는 계정으로 부르는 gh 래퍼(agent-core 의 bin)다. 없으면 뒤의 gh 를 그대로 쓴다.
 */
export const PATH = [
  join(HOME, ".local/share/agent-core/bin"),
  ...(WINDOWS ? [] : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", join(HOME, ".local/bin")]),
  process.env.PATH ?? "",
  ...(WINDOWS ? [join(HOME, ".local/bin")] : []),
].join(delimiter);

/** 이 프로세스의 환경에 PATH 와 extra 를 얹은, 자식 프로세스의 환경. */
export function childEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH, ...extra };
  // Git Bash 에서 뜬 프로세스가 물려받는 값. 로그인 셸이 PATH 대신 이것을 써서 맨 앞의 래퍼를 놓친다.
  if (WINDOWS) delete env.ORIGINAL_PATH;
  // Windows 의 이름은 보통 Path 다. 펼친 객체에 둘이 함께 남으면 어느 쪽이 쓰일지 알 수 없다.
  if (WINDOWS) for (const key of Object.keys(env)) if (key !== "PATH" && key.toUpperCase() === "PATH") delete env[key];
  return env;
}

/** paseo CLI. Windows 의 앱은 이것을 PATH 에 넣지 않는다. */
export const PASEO = process.env.PASEO_CLI ?? join(HOME, ".local/bin", WINDOWS ? "paseo.cmd" : "paseo");

export interface RunOptions {
  cwd?: string;
  /** childEnv 에 더 얹을 값. */
  env?: NodeJS.ProcessEnv;
  /** 표준 입력으로 넘길 글. */
  input?: string;
  /** 이 시간(ms)이 지나면 끄고 던진다. 기본 60초. Windows 에서만 하위 프로세스까지 끈다. */
  timeout?: number;
  /** macOS·Linux 에서 받을 출력의 한도(바이트). 기본은 execFile 과 같은 1MB 이고, Windows 에는 한도가 없다. */
  maxBuffer?: number;
}

/**
 * 명령을 돌려 표준 출력을 준다. Windows 에서도 npm·paseo 같은 .cmd 까지 이름만으로 부른다.
 * 실패하면 execFile 처럼 code·stdout·stderr·killed 가 든 오류를 던진다.
 */
export async function run(command: string, args: string[], { cwd, env, input, timeout = 60_000, maxBuffer = 1024 * 1024 }: RunOptions = {}): Promise<string> {
  if (!WINDOWS) {
    const running = promisify(execFile)(command, args, { cwd, env: childEnv(env), timeout, maxBuffer });
    feed(running.child.stdin, input);
    return (await running).stdout;
  }
  return new Promise((done, reject) => {
    const child = spawnProcess(command, args, { cwd, env: childEnv(env), stdio: "pipe" });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    const fail = (code: number | null, killed: boolean) => {
      const stderr = Buffer.concat(err).toString();
      const reason = killed ? `${timeout / 1000}초 안에 끝나지 않아 껐습니다\n` : "";
      reject(Object.assign(new Error(`Command failed: ${[command, ...args].join(" ")}\n${reason}${stderr}`), { code, killed, stdout: Buffer.concat(out).toString(), stderr }));
    };
    const timer = setTimeout(() => {
      fail(null, true);
      terminateProcess(child, "SIGTERM").catch(() => {});
    }, timeout);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) done(Buffer.concat(out).toString());
      else fail(code, false);
    });
    feed(child.stdin, input);
  });
}

function feed(stdin: Writable | null, input: string | undefined) {
  // 다 읽기 전에 끝나면 EPIPE 가 난다. 실패는 run 이 알리므로 여기서 프로세스가 죽지 않게만 한다.
  stdin?.on("error", () => {});
  if (input !== undefined) stdin?.end(input);
}

let bash: Promise<string> | undefined;

/** Windows 의 Git Bash. PATH 의 bash 는 WSL 것일 수 있어 git 이 설치된 자리에서 찾는다. */
async function gitBash(): Promise<string> {
  const found = process.env.CLAUDE_CODE_GIT_BASH_PATH || resolve((await run("git", ["--exec-path"])).trim(), "../../../bin/bash.exe");
  await fs.access(found).catch(() => {
    throw new Error(`Git Bash 가 ${found} 에 없습니다. Git for Windows 를 설치하거나 CLAUDE_CODE_GIT_BASH_PATH 에 bash.exe 의 경로를 적습니다`);
  });
  return found;
}

/** 사용자의 로그인 셸로 command 를 돌릴 [실행 파일, 인자]. Windows 는 Git Bash 다. */
export async function loginShell(command: string): Promise<[string, string[]]> {
  if (!WINDOWS) return [process.env.SHELL || "/bin/zsh", ["-lc", command]];
  bash ??= gitBash().catch((error: unknown) => {
    bash = undefined;
    throw error;
  });
  // Git Bash 는 큰따옴표로 감싼 인자에서도 \\ 를 \ 로 줄인다. 따옴표와 \ 를 bash 가 풀 글자로 바꿔 받은 그대로 돌게 한다.
  const escaped = command.replace(/[\\'"\n]/g, (char) => (char === "\n" ? "\\n" : `\\x${char.charCodeAt(0).toString(16)}`));
  return [await bash, ["-lc", `eval $'${escaped}'`]];
}

/** fs.rename 과 같다. Windows 에서는 백신이나 다른 프로그램이 파일을 잠깐 잡고 있으면 실패하므로 1초쯤 다시 해 본다. */
export async function rename(from: string, to: string): Promise<void> {
  for (let tries = 0; ; tries++)
    try {
      return await fs.rename(from, to);
    } catch (error) {
      if (!WINDOWS || tries === 10 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await new Promise((wait) => setTimeout(wait, 100));
    }
}
