import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { rename } from "./core/system";

/** JSON 파일 하나를 메모리에 두고 고칠 때마다 쓴다. 쓰기는 차례로 하고, 임시 파일을 바꿔 끼워 반쯤 쓴 파일이 남지 않게 한다. */
export function openStore<T extends object>(path: string, empty: T) {
  let value = empty;
  try {
    value = { ...empty, ...(JSON.parse(readFileSync(path, "utf8")) as T) };
  } catch (error) {
    // 처음이면 파일이 없다. 깨진 파일을 빈 값으로 덮어 기억을 잃지 않게 그 밖의 오류는 그대로 던진다.
    if ((error as { code?: string }).code !== "ENOENT") throw error;
  }
  let writing: Promise<void> = Promise.resolve();
  return {
    get: () => value,
    set(patch: Partial<T>): Promise<void> {
      value = { ...value, ...patch };
      const text = JSON.stringify(value, null, 2);
      const write = writing.then(async () => {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(`${path}.tmp`, text);
        await rename(`${path}.tmp`, path);
      });
      writing = write.catch(() => {});
      return write;
    },
  };
}
