import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { normalize } from "node:path";
import { run, WINDOWS } from "./core/system";
import { secretEnv, shellFor } from "./shell";
import type { Secret } from "./vault";

/** 출력은 이 크기까지만 모은다. 넘치면 앞부분을 버린다. */
const MAX_BUFFER = 2 * 1024 * 1024;
/** 에이전트에게 돌려주는 출력 길이. */
const MAX_OUTPUT = 30_000;

const roots = new Map<string, string | null>();

/** 같은 프로젝트를 늘 같은 글자로 적는다. Windows 에서는 git 과 Paseo 가 구분자와 대소문자를 다르게 줄 수 있다. */
export async function projectPath(path: string): Promise<string> {
  return WINDOWS ? realpath(path).catch(() => normalize(path)) : path;
}

/** 폴더가 속한 git 레포의 원본 경로(워크트리면 그 원본). git 이 아니면 null. */
export async function projectRoot(cwd: string): Promise<string | null> {
  if (roots.has(cwd)) return roots.get(cwd) ?? null;
  let root: string | null = null;
  try {
    const stdout = await run("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], { timeout: 5_000 });
    root = stdout.trim().replace(/\/\.git\/?$/, "") || null;
    if (root) root = await projectPath(root);
  } catch {
    root = null;
  }
  roots.set(cwd, root);
  return root;
}

/**
 * 출력에 섞인 시크릿 값을 `***NAME***` 으로 바꾼다. 긴 값부터 바꿔 겹치는 값이 덜 새게 한다.
 * 값이 영문·숫자로 시작하고 끝나면 단어 경계에서만 바꾼다. 짧은 값이 흔한 단어(예: JSON.stringify 안의 단어)일 때 출력 전체가 망가지지 않게 한다.
 */
export function mask(text: string, secrets: readonly Pick<Secret, "name" | "value">[]) {
  let out = text;
  for (const s of [...secrets].sort((a, b) => b.value.length - a.value.length)) {
    if (!s.value) continue;
    let escaped = s.value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Windows 프로그램은 줄바꿈을 CRLF 로 바꿔 내기도 한다.
    if (WINDOWS) escaped = escaped.replace(/\r?\n/g, "\\r?\\n");
    const pattern = /^\w/.test(s.value) && /\w$/.test(s.value) ? `(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])` : escaped;
    out = out.replace(new RegExp(pattern, "g"), `***${s.name}***`);
  }
  return out;
}

export interface RunResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  output: string;
}

/**
 * 로그인 셸로 명령을 돌린다. 시크릿은 env 로만 넘기고, 출력은 가린 뒤 돌려준다.
 * 이 프로세스의 env 는 플러그인 서버 것이라 호출한 에이전트의 PASEO_AGENT_ID 등이 없다 — `agentEnv` 로 채운다.
 */
export async function runWithSecrets(input: {
  command: string;
  cwd: string;
  secrets: Secret[];
  agentEnv: Record<string, string>;
  timeoutMs: number;
  signal: AbortSignal;
  /** 주면 가린 출력을 줄 단위로 이 파일에 덧붙인다(백그라운드 실행). 줄이 끝나야 쓰므로 줄에 걸친 값도 가려진다. */
  logPath?: string;
}): Promise<RunResult> {
  let shell: Awaited<ReturnType<typeof shellFor>>;
  try {
    shell = await shellFor(input.command);
  } catch (error) {
    return { exitCode: null, signal: null, timedOut: false, output: error instanceof Error ? error.message : String(error) };
  }
  return new Promise((resolve) => {
    const child = spawn(shell.file, shell.args, {
      cwd: input.cwd,
      env: secretEnv(input.agentEnv, input.secrets),
      stdio: [shell.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      // Windows 는 프로세스 그룹 대신 작업 개체로 묶는다(windows.ts).
      detached: !WINDOWS,
      windowsHide: true,
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(shell.input);
    let buffer = "";
    let dropped = false;
    let timedOut = false;
    let settled = false;
    // 청크 경계에서 멀티바이트 문자가 깨지면 값이 가려지지 않으므로 스트림 디코더로 받는다.
    child.stdout!.setEncoding("utf8");
    child.stderr!.setEncoding("utf8");
    let pending = "";
    let logBroken = false;
    // 로그는 줄 단위로 나눠 쓰므로, 여러 줄 값(PEM 키 등)은 한 번에 보이지 않을 수 있다. 그 값의 줄 조각도 가린다.
    const logSecrets = [
      ...input.secrets,
      ...input.secrets.flatMap((s) => (/[\r\n]/.test(s.value) ? s.value.split(/\r?\n|\r/).filter((line) => line.trim().length >= 8).map((value) => ({ name: s.name, value })) : [])),
    ];
    const log = (text: string) => {
      if (!input.logPath || !text || logBroken) return;
      // 로그 폴더가 지워지거나 디스크가 차도 스트림 이벤트에서 예외가 터져 끝 알림이 빠지지 않게, 그때부터 로그만 끈다.
      try {
        appendFileSync(input.logPath, mask(text, logSecrets), { mode: 0o600 });
      } catch (error) {
        logBroken = true;
        console.error("[secret-manager] 실행 로그를 쓰지 못해 로그를 끕니다", error instanceof Error ? error.message : error);
      }
    };
    const collect = (chunk: string) => {
      buffer += chunk;
      if (input.logPath) {
        pending += chunk;
        const end = Math.max(pending.lastIndexOf("\n"), pending.lastIndexOf("\r"));
        if (end !== -1) {
          log(pending.slice(0, end + 1));
          pending = pending.slice(end + 1);
        }
      }
      if (buffer.length > MAX_BUFFER) {
        // 잘린 경계에 값 일부가 걸리지 않게 되도록 다음 줄부터 남긴다.
        const cut = buffer.indexOf("\n", buffer.length - MAX_BUFFER);
        buffer = buffer.slice(cut === -1 ? buffer.length - MAX_BUFFER : cut + 1);
        dropped = true;
      }
    };
    child.stdout!.on("data", collect);
    child.stderr!.on("data", collect);
    const killGroup = (signal: NodeJS.Signals) => {
      if (WINDOWS) return void child.kill(signal);
      try {
        if (child.pid) process.kill(-child.pid, signal);
      } catch {
        // 이미 끝남
      }
    };
    let forceTimer: NodeJS.Timeout | undefined;
    const stop = () => {
      killGroup("SIGTERM");
      forceTimer ??= setTimeout(() => killGroup("SIGKILL"), 3_000);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, input.timeoutMs);
    if (input.signal.aborted) stop();
    else input.signal.addEventListener("abort", stop, { once: true });
    const finish = (exitCode: number | null, signal: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(forceTimer);
      input.signal.removeEventListener("abort", stop);
      log(pending);
      let output = mask(buffer, input.secrets);
      if (output.length > MAX_OUTPUT) {
        const cut = output.indexOf("\n", output.length - MAX_OUTPUT);
        output = output.slice(cut === -1 ? output.length - MAX_OUTPUT : cut + 1);
        dropped = true;
      }
      resolve({ exitCode, signal, timedOut, output: dropped ? `(앞부분 생략)\n${output}` : output });
    };
    child.on("error", (error) => {
      buffer += `\n${error.message}`;
      finish(null, null);
    });
    // 셸이 끝나면 `cmd &` 로 남긴 자식도 시크릿 env 를 든 채 살아 있지 않게 그룹째 끝낸다. 파이프도 그래야 닫힌다.
    child.on("exit", () => killGroup("SIGKILL"));
    child.on("close", finish);
  });
}
