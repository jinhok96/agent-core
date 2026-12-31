import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { expandHome, WINDOWS } from "./core/system";
import { mask } from "./run";
import { secretEnv, shellFor } from "./shell";
import type { Secret } from "./vault";
import { clipboard } from "./windows";

/*
 * secrets_save 의 값 출처. 값은 이 플러그인 서버 안에서만 다루고 에이전트에게 돌려주지 않는다.
 * 에러 문구에도 값이 섞이지 않게 원본 에러 메시지(JSON.parse 는 본문 일부를 담는다)를 그대로 넘기지 않는다.
 */

const MAX_VALUE = 1024 * 1024;

export type ValueSource =
  | { kind: "command"; command: string; secrets: Secret[]; agentEnv: Record<string, string>; timeoutMs: number }
  | { kind: "file"; path: string; field?: string; envKey?: string }
  | { kind: "clipboard" };

export class CaptureError extends Error {}

/** 명령·파일 끝의 줄바꿈 하나만 뗀다. 여러 줄 값(개인키 등)은 그대로 둔다. */
const chomp = (text: string) => text.replace(/\r?\n$/, "");

async function shell(command: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, signal: AbortSignal) {
  const { file, args, input } = await shellFor(command).catch((error: Error) => {
    throw new CaptureError(error.message);
  });
  return new Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>((done) => {
    const child = execFile(
      file,
      args,
      { cwd, env, timeout: timeoutMs, maxBuffer: MAX_VALUE, signal, encoding: "utf8", windowsHide: true },
      (error, stdout, stderr) => {
        const e = error as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null;
        done({ code: e ? (typeof e.code === "number" ? e.code : null) : 0, stdout, stderr, timedOut: Boolean(e?.killed) && e?.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && !signal.aborted });
      },
    );
    if (input === undefined) return;
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

/** 파일의 글. Windows 의 PowerShell 과 메모장이 붙이는 BOM 을 떼고 UTF-16 도 읽는다. */
async function readText(path: string) {
  const data = await readFile(path);
  if (!WINDOWS) return data.toString("utf8");
  return data.toString(data[0] === 0xff && data[1] === 0xfe ? "utf16le" : "utf8").replace(/^\uFEFF/, "");
}

/** dotenv 한 줄 `KEY=value`(앞의 export, 감싼 따옴표 허용)에서 값을 꺼낸다. */
function envValue(text: string, key: string) {
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(raw);
    if (!m || m[1] !== key) continue;
    const v = m[2].trim();
    const quoted = /^(['"])(.*)\1$/.exec(v);
    return quoted ? quoted[2] : v.replace(/\s+#.*$/, "");
  }
  throw new CaptureError(`파일에 ${key}= 줄이 없습니다.`);
}

function jsonField(text: string, field: string) {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new CaptureError("파일을 JSON 으로 읽지 못했습니다.");
  }
  for (const part of field.split(".")) {
    if (data === null || typeof data !== "object" || !(part in data)) throw new CaptureError(`JSON 에 ${field} 가 없습니다.`);
    data = (data as Record<string, unknown>)[part];
  }
  return typeof data === "string" ? data : JSON.stringify(data);
}

export async function captureValue(source: ValueSource, cwd: string, signal: AbortSignal): Promise<string> {
  let value: string;
  if (source.kind === "command") {
    const r = await shell(source.command, cwd, secretEnv(source.agentEnv, source.secrets), source.timeoutMs, signal);
    if (r.code !== 0) {
      // 실패하면 stdout 은 버리고, stderr 는 주입한 시크릿과 stdout 내용을 가린 뒤 돌려준다.
      const hidden = [...source.secrets, ...(r.stdout.trim() ? [{ name: "OUTPUT", value: r.stdout.trim() }] : [])];
      const reason = r.timedOut ? "시간 초과로 중단했습니다" : `exit code ${r.code ?? "?"}`;
      throw new CaptureError(`명령이 실패해 저장하지 않았습니다(${reason}).\n${mask(r.stderr, hidden).slice(-4_000)}`);
    }
    value = chomp(r.stdout);
  } else if (source.kind === "file") {
    const expanded = expandHome(source.path);
    const path = isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
    let text: string;
    try {
      text = await readText(path);
    } catch (error) {
      throw new CaptureError(`파일을 읽지 못했습니다: ${path} (${(error as NodeJS.ErrnoException).code ?? "읽기 실패"})`);
    }
    if (source.field && source.envKey) throw new CaptureError("field 와 envKey 는 하나만 주세요.");
    value = source.envKey ? envValue(text, source.envKey) : source.field ? jsonField(text, source.field) : chomp(text);
  } else if (WINDOWS) {
    value = chomp(
      await clipboard().catch(() => {
        throw new CaptureError("클립보드를 읽지 못했습니다.");
      }),
    );
  } else {
    const r = await shell("pbpaste", cwd, process.env, 5_000, signal);
    if (r.code !== 0) throw new CaptureError("클립보드를 읽지 못했습니다.");
    value = chomp(r.stdout);
  }
  if (!value.trim()) throw new CaptureError("가져온 값이 비어 있어 저장하지 않았습니다.");
  if (value.length > MAX_VALUE) throw new CaptureError("값이 1MB 를 넘어 저장하지 않았습니다.");
  return value;
}
