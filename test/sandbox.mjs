import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { FAKE_BIN, REPO } from "./fakes.mjs";

// 훅 안에서 돌면 git 이 GIT_DIR·GIT_INDEX_FILE 을 넘겨 임시 레포 대신 이 레포를 건드리므로 지운다.
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];

/** 예시 프로필을 임시 홈에 설치해 보는 자리. */
export function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), "agent-core-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const profile = join(dir, "profile");
  cpSync(join(REPO, "examples/profile"), profile, { recursive: true });
  const target = join(dir, ".claude");
  // 이 기기의 설정이 섞이지 않게 임시 홈의 것만 읽는다.
  const { AGENT_CORE_CONFIG, CARGO_TARGET_DIR, ...rest } = process.env;
  const env = { ...rest, PATH: [...FAKE_BIN, rest.PATH ?? rest.Path].join(delimiter) };
  const run = (command, extra = {}) => spawnSync("node", [join(REPO, "bin/agent-core.mjs"), command, "--profile", profile, "--home", dir, "--dev"], { encoding: "utf8", env: { ...env, ...extra } });
  return { dir, profile, target, run };
}
