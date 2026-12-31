import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

export const HOME = process.env.HOME ?? "";

/** 맨 앞은 레포 소유자에 맞는 계정으로 부르는 gh 래퍼(agent-core 의 bin/gh)다. 없으면 뒤의 gh 를 그대로 쓴다. */
export const PATH = [
  `${HOME}/.local/share/agent-core/bin`,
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

/** gh 한 번은 한 계정으로 부르므로, 여러 레포를 함께 묻는 호출은 소유자별로 나눈다(순서 유지). */
export function groupByOwner<T>(items: T[], ownerOf: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const owner = ownerOf(item).toLowerCase();
    groups.set(owner, [...(groups.get(owner) ?? []), item]);
  }
  return [...groups.values()];
}

/** repo(owner/name)는 `gh api graphql` 처럼 인자에 레포가 드러나지 않는 gh 호출이 쓸 계정을 정한다. */
export async function cli(
  cmd: string,
  args: string[],
  options: { cwd?: string; input?: string; timeout?: number; repo?: string } = {},
): Promise<string> {
  const child = run(cmd, args, {
    cwd: options.cwd,
    env: { ...process.env, PATH, ...(options.repo && { GH_REPO: options.repo }) },
    timeout: options.timeout ?? 30_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (options.input !== undefined) {
    child.child.stdin?.end(options.input);
  }
  const { stdout } = await child;
  return stdout;
}
