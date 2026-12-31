import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sandbox } from "./sandbox.mjs";

test("core 와 프로필을 합치고 모델 역할을 실제 모델로 바꾼다", (t) => {
  const { target, run } = sandbox(t);
  const result = run("apply");
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(join(target, "CLAUDE.md"), "utf8"), /Acme/);
  assert.match(readFileSync(join(target, "agents/code-locator.md"), "utf8"), /^model: haiku$/m);
  assert.equal(JSON.parse(readFileSync(join(target, "settings.json"), "utf8")).model, "opus");
  assert.equal(run("plan").stdout.match(/쓰기 0, 지우기 0/g).length, 2);
});

test("설치한 뒤 직접 고친 파일과 원래 있던 파일은 덮지 않는다", (t) => {
  const { target, run } = sandbox(t);
  mkdirSync(target);
  writeFileSync(join(target, "CLAUDE.md"), "원래 있던 글");
  assert.equal(run("apply").status, 1);
  assert.equal(readFileSync(join(target, "CLAUDE.md"), "utf8"), "원래 있던 글");
  assert.equal(existsSync(join(target, "settings.json")), false);
  assert.equal(existsSync(join(target, "../.local")), false, "한 곳이 막히면 다른 곳에도 쓰지 않는다");
  rmSync(join(target, "CLAUDE.md"));
  assert.equal(run("apply").status, 0);
  writeFileSync(join(target, "skills/hello/SKILL.md"), "손으로 고침");
  const again = run("apply");
  assert.equal(again.status, 1);
  assert.match(again.stderr, /skills[\\/]hello[\\/]SKILL\.md/);
});

test("프로필에서 없앤 파일은 지우고 다른 파일은 두며, 겹치는 파일은 overrides 가 있어야 한다", (t) => {
  const { profile, target, run } = sandbox(t);
  run("apply");
  writeFileSync(join(target, "history.jsonl"), "기록");
  rmSync(join(profile, "skills/hello"), { recursive: true });
  assert.equal(run("apply").status, 0);
  assert.equal(existsSync(join(target, "skills/hello/SKILL.md")), false);
  assert.equal(readFileSync(join(target, "history.jsonl"), "utf8"), "기록");

  mkdirSync(join(profile, "agents"));
  writeFileSync(join(profile, "agents/code-locator.md"), "---\nmodel: review\n---\n");
  assert.match(run("apply").stderr, /overrides/);
  const config = JSON.parse(readFileSync(join(profile, "profile.json"), "utf8"));
  writeFileSync(join(profile, "profile.json"), JSON.stringify({ ...config, overrides: ["agents/code-locator.md"] }));
  assert.equal(run("apply").status, 0);
  assert.match(readFileSync(join(target, "agents/code-locator.md"), "utf8"), /model: opus/);
});

test("settings.json 은 우리가 넣은 칸만 견주고, 서비스나 사용자가 넣은 것은 남긴다", (t) => {
  const { profile, target, run } = sandbox(t);
  const path = join(target, "settings.json");
  const read = () => JSON.parse(readFileSync(path, "utf8"));
  const write = (value) => writeFileSync(path, JSON.stringify(value));
  const own = (settings) => writeFileSync(join(profile, "providers/claude/settings.json"), JSON.stringify(settings));
  mkdirSync(join(profile, "providers/claude"), { recursive: true });
  mkdirSync(target);
  write({ mine: 1, permissions: { allow: ["Bash(mine *)"] } });
  own({ added: "a", permissions: { allow: ["Bash(acme *)"] } });
  assert.equal(run("apply").status, 0);
  assert.equal(read().mine, 1);
  assert.ok(["Bash(mine *)", "Bash(acme *)"].every((rule) => read().permissions.allow.includes(rule)));
  assert.ok(read().hooks.PreToolUse.length);

  // 서비스가 칸을 더하고 순서와 들여쓰기를 바꿔도 다시 쓰지 않는다.
  write({ later: true, ...read() });
  assert.match(run("plan").stdout, /쓰기 0, 지우기 0, 그대로 \d+, 막힘 0[\s\S]*쓰기 0/);

  // 프로필에서 뺀 것만 지운다.
  own({});
  assert.equal(run("apply").status, 0);
  assert.equal(read().added, undefined);
  assert.equal(read().later, true);
  assert.equal(read().permissions.allow.includes("Bash(acme *)"), false);
  assert.ok(read().permissions.allow.includes("Bash(mine *)"));

  // 우리가 넣은 값을 고쳤거나 원소를 지웠으면 그 자리를 알리고 아무것도 쓰지 않는다.
  const before = read();
  write({ ...before, model: "other", hooks: { ...before.hooks, PreToolUse: [] } });
  own({ added: "b" });
  const blocked = run("apply");
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /settings\.json \(model\)/);
  assert.match(blocked.stderr, /settings\.json \(hooks\.PreToolUse\)/);
  assert.equal(read().added, undefined);
  // 고친 값을 프로필에 적으면 풀린다.
  write({ ...before, model: "other" });
  own({ model: "other" });
  assert.equal(run("apply").status, 0);
  // 배열의 원소를 뺀 것은 $set 으로 통째로 적으면 풀린다.
  const [dropped, ...rest] = read().permissions.allow.filter((rule) => rule !== "Bash(mine *)");
  write({ ...read(), permissions: { ...read().permissions, allow: rest } });
  assert.match(run("apply").stderr, /settings\.json \(permissions\.allow\)/);
  own({ model: "other", permissions: { allow: { $set: rest } } });
  assert.equal(run("apply").status, 0);
  assert.equal(read().permissions.allow.includes(dropped), false);
  assert.deepEqual(read().permissions.allow, rest);
  writeFileSync(path, "{깨짐");
  assert.match(run("apply").stderr, /settings\.json \(JSON 이 아닙니다\)/);
});
