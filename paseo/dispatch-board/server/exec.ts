import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

export const HOME = process.env.HOME ?? "";

export const PATH = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
  `${HOME}/.local/bin`,
  process.env.PATH ?? "",
].join(":");

/** 파일이 바뀌었는지 가르는 값. 내용을 읽기 전에 구해야, 그 사이 바뀐 파일을 다음에 다시 읽는다. */
export async function fileStamp(path: string) {
  const { ino, size, mtimeMs, ctimeMs } = await stat(path);
  return `${ino}:${size}:${mtimeMs}:${ctimeMs}`;
}

export async function cli(
  cmd: string,
  args: string[],
  options: { cwd?: string; input?: string; timeout?: number } = {},
): Promise<string> {
  const child = run(cmd, args, {
    cwd: options.cwd,
    env: { ...process.env, PATH },
    timeout: options.timeout ?? 30_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (options.input !== undefined) {
    child.child.stdin?.end(options.input);
  }
  const { stdout } = await child;
  return stdout;
}
