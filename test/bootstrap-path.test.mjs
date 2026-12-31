import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { WINDOWS } from "../lib/platform.mjs";
import { read, setup } from "./setup.mjs";

test("bootstrap 은 셸 설정에 gh 래퍼를 한 번만 넣는다", (t) => {
  const { home, core, profile, run, sh } = setup(t);
  if (!WINDOWS && !existsSync("/bin/bash")) return t.skip("bash 가 없음");
  writeFileSync(join(home, ".bashrc"), "export A=1");
  // Windows 는 SHELL 과 상관없이 늘 Git Bash 의 설정에 넣는다.
  const go = () => WINDOWS ? run("bootstrap", "--profile", profile) : sh("env", ["SHELL=/bin/bash", "node", join(core, "bin/agent-core.mjs"), "bootstrap", "--profile", profile]);
  for (const _ of [1, 2]) assert.equal(go().status, 0);
  assert.equal(read(join(home, ".bashrc")).match(/agent-core\/bin/g).length, 1);
  assert.match(read(join(home, ".bashrc")), /^export A=1\n# >>>/);
});

test("Windows 는 래퍼를 사용자 PATH 에 넣고, 시스템 PATH 의 gh 가 먼저 잡히면 알린다", { skip: !WINDOWS && "Windows 의 PATH 등록" }, (t) => {
  const { home, core, profile, env, run } = setup(t);
  const bin = join(home, ".local/share/agent-core/bin");
  const first = run("bootstrap", "--profile", profile);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(read(join(home, "registered")).trim(), bin);
  assert.match(first.stdout, /사용자 PATH 맨 앞에 넣었습니다/);
  assert.doesNotMatch(first.stdout, /래퍼로 잡히지 않습니다|먼저 잡혀/);
  writeFileSync(join(home, "paths.json"), JSON.stringify([join(home, "fake-bin"), bin]));
  assert.match(run("bootstrap", "--profile", profile).stdout, /시스템 PATH 의 \S+fake-bin\\gh\.exe 가 래퍼보다 먼저 잡혀/);

  const other = spawnSync("node", [join(core, "bin/agent-core.mjs"), "bootstrap", "--profile", profile], { encoding: "utf8", env: { ...env, HOME: join(home, "fake-bin") } });
  assert.match(other.stderr, /환경 변수 HOME/);

  // 줄바꿈이 CRLF 로 바뀐 프로필은 설치하지 않는다.
  writeFileSync(join(profile, "forbidden.txt"), "비밀회사\n");
  assert.equal(run("bootstrap", "--profile", profile).status, 0);
  spawnSync("git", ["-C", profile, "-c", "core.autocrlf=false", "add", "forbidden.txt"]);
  writeFileSync(join(profile, "forbidden.txt"), "비밀회사\r\n");
  assert.match(run("bootstrap", "--profile", profile).stderr, /CRLF/);
});
