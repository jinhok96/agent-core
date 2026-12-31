// 스크립트 테스트가 쓰는 임시 홈. 예시 프로필을 설치하고, 스크립트를 훅·루틴이 부르는 그대로 부른다. claude·paseo 는 가짜라 실제 세션·모델에 닿지 않는다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after } from "node:test";
import { WINDOWS, gitBash, realpath } from "../../lib/platform.mjs";
import { buildTools } from "../../lib/windows.mjs";
import { FAKE_BIN, REPO, script } from "../fakes.mjs";

for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];

// paseo.exe 는 PATH 의 paseo.cmd 를 임시 홈보다 먼저 찾는다. 이 컴퓨터의 진짜 Paseo CLI 가 있는 폴더는 뺀다.
if (WINDOWS) process.env.PATH = process.env.PATH.split(delimiter).filter((dir) => !existsSync(join(dir, "paseo.cmd"))).join(delimiter);

export { REPO, WINDOWS };
export const HOME = realpath(mkdtempSync(join(tmpdir(), "scripts-home-")));
after(() => rmSync(HOME, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
export const CLAUDE = join(HOME, ".claude");
export const SCRIPTS = join(CLAUDE, "scripts");
export const SHARE = join(HOME, ".local/share/agent-core");
export const BASH = WINDOWS ? gitBash() : "bash";
const BIN = join(HOME, "fake-bin");
mkdirSync(BIN);
export const fake = (name, body, dir = BIN) => script(join(dir, name), `#!/bin/sh\n${body}\n`);

// 개발자 환경의 세션 id 등이 섞이지 않게 필요한 것만 넘긴다. Windows 프로그램은 아래 변수가 없으면 뜨지 않는다.
const SYSTEM = WINDOWS ? ["SystemRoot", "SystemDrive", "ComSpec", "PATHEXT", "TEMP", "TMP", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"] : [];
export const environment = (env = {}) => ({
  ...Object.fromEntries(SYSTEM.map((key) => [key, process.env[key]])),
  PATH: [BIN, process.env.PATH].join(delimiter),
  HOME,
  ...(WINDOWS && { USERPROFILE: HOME }),
  LANG: "C.UTF-8",
  ...env,
});
export const run = (command, args, { input = "", env = {}, cwd = HOME } = {}) =>
  spawnSync(command, args, { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8", cwd, env: environment(env), maxBuffer: 1 << 26 });
export const py = (path, args, options) => run("python3", [join(SCRIPTS, path), ...args], options);
export const git = (cwd, ...args) => {
  const result = run("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};
export const until = async (check, seconds = 10) => {
  for (let i = 0; i < seconds * 10; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`${seconds}초 안에 끝나지 않았습니다`);
};

const applied = run("node", [join(REPO, "bin/agent-core.mjs"), "apply", "--profile", join(REPO, "examples/profile"), "--home", HOME, "--dev"], { env: { PATH: [...FAKE_BIN, process.env.PATH].join(delimiter), ...(WINDOWS && { FAKE_EXE: process.env.FAKE_EXE }) } });
assert.equal(applied.status, 0, applied.stderr);
// 설치는 가짜 rustc 로 빨리 끝내고, 스크립트가 실제로 부르는 도우미는 진짜로 빌드한다.
if (WINDOWS) buildTools(SHARE, ["bin/shim.rs", "bin/win-procs.rs", "bin/agent-task.rs"]);
