import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { slash } from "../lib/platform.mjs";
import { ME, json, read, setup } from "./setup.mjs";

test("bootstrap 은 빈 홈에서 계정 분리·설치·등록까지 하고, 다시 돌려도 같다", (t) => {
  const { home, core, profile, git, run, sh } = setup(t);
  writeFileSync(join(home, "plugins.json"), JSON.stringify([{ id: "notes", path: home }, { id: "ab-browser", path: join(home, "gone") }]));
  const first = run("bootstrap", "--profile", profile);
  assert.equal(first.status, 0, first.stderr + first.stdout);
  assert.deepEqual(json(join(home, ".config/agent-core/config.json")), { profiles: [profile] });
  assert.match(read(join(home, ".claude/CLAUDE.md")), /Acme/);
  assert.equal(git(profile, "config", "user.email"), ME.email);
  assert.equal(sh("git", ["config", "--global", "user.email"]).stdout, "", "모르는 레포의 기본 계정은 정하지 않는다");
  assert.equal(git(profile, "config", "core.hooksPath"), slash(join(core, ".githooks/profile")));
  assert.equal(git(core, "config", "core.hooksPath"), ".githooks");
  assert.match(read(join(home, "paseo.log")), /plugin install \S+[\\/]paseo[\\/]file-preview --home/);
  assert.doesNotMatch(read(join(home, "paseo.log")), /(install|reload) \S*notes/, "다른 폴더로 등록된 플러그인은 그대로 둔다");
  assert.match(first.stdout, /notes 는 다른 폴더/);

  // git 이 실제로 이 계정의 토큰을 쓰고, 파일에는 토큰이 없다.
  const filled = spawnSync("git", ["credential", "fill"], { cwd: profile, encoding: "utf8", input: "protocol=https\nhost=github.com\n\n", env: { ...process.env, HOME: home, GIT_CONFIG_SYSTEM: "/dev/null", GIT_TERMINAL_PROMPT: "0" } });
  assert.match(filled.stdout, /username=octo\npassword=token-of-octo/);
  assert.doesNotMatch(read(join(home, ".config/git/agent-core/octo.inc")) + read(join(home, ".gitconfig")) + first.stdout, /token-of/);

  const before = read(join(home, ".gitconfig"));
  assert.equal(run("bootstrap", "--profile", profile).status, 0);
  assert.equal(read(join(home, ".gitconfig")), before);
  // gh auth setup-git 처럼 다른 도구가 뒤에 더한 helper 가 이기면 다시 맨 끝으로 옮긴다.
  appendFileSync(join(home, ".gitconfig"), `[credential "https://github.com"]\n\thelper =\n\thelper = !other\n`);
  assert.equal(run("bootstrap", "--profile", profile).status, 0);
  assert.equal(read(join(home, ".gitconfig")).match(/accounts\.inc/g).length, 1);
  assert.match(read(join(home, ".gitconfig")).trim(), /accounts\.inc$/);
});

test("bootstrap 은 로그인하지 않았거나 도구가 없으면 할 일을 알리고 아무것도 만들지 않는다", (t) => {
  const { home, run } = setup(t);
  const result = run("bootstrap", "--profile", "someone/their-profile");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /someone 계정으로 로그인[\s\S]*gh auth login/);
  assert.equal(existsSync(join(home, ".gitconfig")), false);
  assert.equal(existsSync(join(home, ".config")), false);
});
