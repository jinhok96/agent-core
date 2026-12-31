import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ME, json, read, setup } from "./setup.mjs";

test("promote 는 금지어를 막고, 승인한 내용만 커밋하고, pin 이 프로필에서 뺀다", (t) => {
  const { home, core, profile, bare, git, run, register } = setup(t);
  register();
  mkdirSync(join(profile, "skills/tidy"));
  writeFileSync(join(profile, "skills/tidy/SKILL.md"), "---\nname: tidy\n---\n정리한다\n");
  writeFileSync(join(profile, "skills/hello/note.md"), "비밀회사 전용");
  const promote = (...args) => run("promote", "--profile", profile, ...args);

  const blocked = promote("skills/hello");
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /금지어/);
  assert.equal(git(core, "status", "--short"), "", "막히면 core 에 아무것도 남기지 않는다");
  assert.match(promote("skills/commit/profile.md").stderr, /직접 옮겨/);

  // 모델이 답하지 못해도 통과한 척하지 않는다.
  const unchecked = promote("skills/tidy");
  assert.equal(unchecked.status, 0, unchecked.stderr);
  assert.match(unchecked.stdout, /의미 검사: 하지 못했습니다/);
  writeFileSync(join(home, "answer.json"), JSON.stringify({ structured_output: { findings: [{ file: "a", quote: "정리한다", reason: "의심" }] } }));
  const shown = promote();
  assert.match(shown.stdout, /의심되는 곳 1건[\s\S]*「정리한다」/);
  assert.match(read(join(home, "claude.stdin")), /정리한다/);
  assert.equal(git(core, "log", "--oneline").split("\n").length, 1, "승인 전에는 커밋하지 않는다");

  const [, tree] = /--approve (\w+)/.exec(shown.stdout);
  assert.match(run("promote", "--approve", tree, "--message", "비밀회사 스킬").stderr, /금지어/);
  writeFileSync(join(core, "agent/skills/tidy/SKILL.md"), "승인 뒤에 바꿈");
  git(core, "add", "-A");
  assert.match(run("promote", "--approve", tree, "--message", "tidy 스킬").stderr, /내용이 다릅니다/);
  assert.match(run("promote", "--approve", git(core, "write-tree"), "--message", "tidy 스킬").stderr, /내용이 다릅니다/, "검사하지 않은 내용은 승인값을 맞춰도 막는다");
  cpSync(join(profile, "skills/tidy/SKILL.md"), join(core, "agent/skills/tidy/SKILL.md"));
  git(core, "add", "-A");
  const done = run("promote", "--approve", tree, "--message", "tidy 스킬");
  assert.equal(done.status, 0, done.stderr);
  assert.equal(git(core, "log", "-1", "--format=%s %an"), "tidy 스킬 octo");

  const sha = git(core, "rev-parse", "HEAD");
  const before = read(join(profile, "profile.json"));
  assert.match(run("pin", "--profile", profile, "HEAD").stderr, /푸시하지 않은/);
  git(core, "push", "-q", "--no-verify", bare, "work:main");
  const pinned = run("pin", "--profile", profile);
  assert.equal(pinned.status, 0, pinned.stderr);
  assert.equal(read(join(profile, "profile.json")), before.replace(json(join(profile, "profile.json")).core, sha).replace(/("core": ")[^"]*/, `$1${sha}`));
  assert.equal(existsSync(join(profile, "skills/tidy/SKILL.md")), false);
  assert.equal(existsSync(join(profile, "skills/hello/SKILL.md")), true);
});

test("promote 는 등록하지 않은 프로필, main 브랜치, 다른 계정을 막는다", (t) => {
  const { core, profile, git, run, register } = setup(t);
  register();
  const promote = () => run("promote", "--profile", profile, "routines/hello");
  git(core, "config", "user.email", "bot@example.com");
  assert.match(promote().stderr, /계정이 맞지 않아/);
  git(core, "config", "user.email", ME.email);
  git(core, "switch", "-q", "main");
  assert.match(promote().stderr, /작업 브랜치/);
  git(core, "switch", "-q", "work");
  writeFileSync(join(profile, "profile.json"), JSON.stringify({ ...json(join(profile, "profile.json")), name: "other" }));
  const other = join(profile, "../other");
  cpSync(profile, other, { recursive: true });
  rmSync(profile, { recursive: true });
  mkdirSync(profile);
  writeFileSync(join(profile, "profile.json"), JSON.stringify({ name: "known", accounts: [ME] }));
  assert.match(run("promote", "--profile", other, "routines/hello").stderr, /profiles 에 없어/);
});

test("pin 은 합쳐지지 않으면 프로필을 고치지 않는다", (t) => {
  const { core, profile, bare, git, run, register, identity } = setup(t);
  register();
  mkdirSync(join(core, "agent/skills/hello"));
  writeFileSync(join(core, "agent/skills/hello/SKILL.md"), "core 의 다른 내용");
  git(core, "add", "-A");
  git(core, ...identity, "commit", "-qnm", "겹침");
  git(core, "push", "-q", "--no-verify", bare, "work:main");
  const before = read(join(profile, "profile.json"));
  assert.match(run("pin", "--profile", profile).stderr, /core 에도 있습니다/);
  assert.equal(read(join(profile, "profile.json")), before);
  assert.equal(existsSync(join(profile, "skills/hello/SKILL.md")), true);
});
