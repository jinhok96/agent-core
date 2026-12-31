import { stat } from "node:fs/promises";
import { PATH as SYSTEM_PATH, run, WINDOWS } from "./core/system";

export { HOME } from "./core/system";

/** lsof 처럼 /usr/sbin 에만 있는 명령도 부른다. */
export const PATH = WINDOWS ? SYSTEM_PATH : `${SYSTEM_PATH}:/usr/sbin:/sbin`;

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
  return run(cmd, args, {
    cwd: options.cwd,
    env: { PATH, ...(options.repo && { GH_REPO: options.repo }) },
    input: options.input,
    timeout: options.timeout ?? 30_000,
    maxBuffer: 8 * 1024 * 1024,
  });
}
