import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { exe } from "../lib/platform.mjs";
import { json, read, setup } from "./setup.mjs";

test("--backup 은 원래 있던 파일을 덮고, restore 는 설치 전으로 되돌린다", (t) => {
  const { home, profile, run } = setup(t);
  const at = (path) => join(home, ".claude", path);
  mkdirSync(at("hooks/bin"), { recursive: true });
  writeFileSync(at("CLAUDE.md"), "원래 지침");
  writeFileSync(at("settings.json"), '{"model":"mine","keep":1}');
  writeFileSync(at(`hooks/bin/${exe("claude-hooks")}`), "옛 훅");
  writeFileSync(at("history.jsonl"), "기록");
  const apply = (...args) => run("apply", "--profile", profile, ...args);
  assert.equal(apply().status, 1);
  const dir = join(home, "backup");
  const applied = apply("--backup", dir);
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(read(at("CLAUDE.md")), /Acme/);
  assert.deepEqual([json(at("settings.json")).model, json(at("settings.json")).keep], ["opus", 1]);
  assert.match(apply("--backup", dir).stderr, /이미 있습니다/);
  // 사본 뒤에 더 설치한 것도 되돌릴 때 지운다.
  mkdirSync(join(profile, "skills/later"));
  writeFileSync(join(profile, "skills/later/SKILL.md"), "나중");
  assert.equal(apply().status, 0);

  const restored = run("restore", dir);
  assert.equal(restored.status, 0, restored.stderr);
  assert.equal(read(at("CLAUDE.md")), "원래 지침");
  assert.equal(read(at("settings.json")), '{"model":"mine","keep":1}');
  assert.equal(read(at(`hooks/bin/${exe("claude-hooks")}`)), "옛 훅");
  assert.equal(read(at("history.jsonl")), "기록");
  for (const path of ["skills/later/SKILL.md", "agents/code-locator.md", ".agent-core.json"]) assert.equal(existsSync(at(path)), false, path);
  assert.match(read(join(dir, "after/0/CLAUDE.md")), /Acme/, "되돌리기 직전 모습도 남긴다");
  assert.match(run("restore", dir).stderr, /이미 되돌린/);

  // 사본이 여럿이면 최근 것부터 되돌리고, 되돌린 플러그인은 다시 빌드한다.
  const [one, two] = ["one", "two"].map((name) => join(home, name));
  for (const path of [one, two]) assert.equal(apply("--backup", path).status, 0);
  assert.match(run("restore", one).stderr, /최근 것부터[\s\S]*two/);
  assert.equal(run("restore", two).status, 0);
  assert.ok(json(at(".agent-core.json")).unbuilt.includes("CLAUDE.md"));
  assert.equal(run("restore", one).status, 0);
  assert.equal(read(at("CLAUDE.md")), "원래 지침");
});
