import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { WINDOWS } from "../lib/platform.mjs";
import { setup } from "./setup.mjs";

test("Windows 는 Paseo 의 플러그인 전체 스위치가 꺼져 있으면 켜는 명령을 알린다", { skip: !WINDOWS && "Windows 의 안내" }, (t) => {
  const { home, profile, run } = setup(t);
  const listed = (status, enabled = true) => writeFileSync(join(home, "plugins.json"), JSON.stringify([{ id: "notes", path: join(home, ".local/share/agent-core/paseo/notes"), enabled, status }]));
  const told = () => /pluginsEnabled true/.test(run("bootstrap", "--profile", profile).stdout);
  listed("disabled");
  assert.ok(told());
  listed("running");
  assert.ok(!told());
  listed("disabled", false);
  assert.ok(!told(), "하나만 끈 플러그인은 알리지 않는다");
});

test("--home 시험 설치는 그 폴더 밖 레포의 git 설정을 바꾸지 않는다", (t) => {
  const { home, core, profile, git, run } = setup(t);
  git(profile, "config", "core.hooksPath", "/elsewhere/agent-core/.githooks/profile");
  const trial = join(home, "빈 홈");
  const result = run("bootstrap", "--profile", profile, "--home", trial);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(profile, "config", "core.hooksPath"), "/elsewhere/agent-core/.githooks/profile");
  assert.throws(() => git(core, "config", "--local", "core.hooksPath"));
  assert.equal(existsSync(join(home, ".gitconfig")), false);
  assert.ok(existsSync(join(trial, ".claude/CLAUDE.md")));
});
