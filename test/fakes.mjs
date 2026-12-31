// 시험이 쓰는 가짜 명령. sh 스크립트이고, Windows 에서는 그것을 돌리는 .exe 를 옆에 함께 둔다(자식 프로세스는 .exe 만 찾는다).
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { WINDOWS, gitBash } from "../lib/platform.mjs";

export const REPO = resolve(import.meta.dirname, "..");
const HERE = join(REPO, "test");
const work = WINDOWS && mkdtempSync(join(tmpdir(), "agent-core-fakes-"));
const EXE = work && join(work, "fake.exe");
if (WINDOWS) {
  process.on("exit", () => rmSync(work, { recursive: true, force: true }));
  execFileSync("rustc", ["--edition", "2024", "-C", "debuginfo=0", "-o", EXE, join(HERE, "fake-exe.rs")], { env: { ...process.env, FAKE_SH: gitBash() } });
}

/** 스크립트를 PATH 의 명령으로 부를 수 있게 한다. */
export function script(path, body) {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
  if (WINDOWS) copyFileSync(EXE, `${path}.exe`);
}

/** 가짜 cargo·rustc 와 node·npm 이 든 폴더. PATH 맨 앞에 둔다. */
export const FAKE_BIN = ["fake-cargo", "fake-build"].map((name) => {
  if (!WINDOWS) return join(HERE, name);
  const dir = join(work, "test", name);
  cpSync(join(HERE, name), dir, { recursive: true });
  for (const file of readdirSync(dir)) copyFileSync(EXE, join(dir, `${file}.exe`));
  return dir;
});
/** 가짜 cargo·rustc 가 결과물로 놓을 실행 파일. */
if (WINDOWS) process.env.FAKE_EXE = EXE;
