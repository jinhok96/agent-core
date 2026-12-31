import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { lintCommits, lintTree, rules } from "../lib/lint.mjs";
import { mergeSettings, readFiles } from "../lib/profile.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// 훅 안에서 돌면 git 이 GIT_DIR·GIT_INDEX_FILE 을 넘겨 임시 레포 대신 이 레포를 건드리므로 지운다.
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), "agent-core-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const profile = join(dir, "profile");
  cpSync(join(REPO, "examples/profile"), profile, { recursive: true });
  const target = join(dir, ".claude");
  // 이 기기의 설정이 섞이지 않게 임시 홈의 것만 읽는다.
  const { AGENT_CORE_CONFIG, ...env } = process.env;
  // 플러그인의 build 가 부르는 npm ci 는 여기서 볼 것이 아니다(check:paseo 가 본다).
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin/npm"), "#!/bin/sh\n", { mode: 0o755 });
  env.PATH = `${join(dir, "bin")}:${env.PATH}`;
  const run = (command) => spawnSync("node", [join(REPO, "bin/agent-core.mjs"), command, "--profile", profile, "--home", dir, "--dev"], { encoding: "utf8", env });
  return { dir, profile, target, run };
}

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
  assert.match(again.stderr, /skills\/hello\/SKILL\.md/);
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

test("설정은 객체를 합치고 배열을 잇고 null 을 지운다", () => {
  assert.deepEqual(mergeSettings({ a: [1, 2], b: { c: 1, d: 2 } }, { a: [2, 3], b: { c: null, e: 3 } }), { a: [1, 2, 3], b: { d: 2, e: 3 } });
});

test("오염 검사는 커밋할 내용과, 뒤에서 지운 줄·작성자까지 든 이력을 잡는다", (t) => {
  const { dir, profile } = sandbox(t);
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  git("init", "-q");
  const config = join(dir, "config.json");
  const before = process.env.AGENT_CORE_CONFIG;
  process.env.AGENT_CORE_CONFIG = config;
  t.after(() => (before === undefined ? delete process.env.AGENT_CORE_CONFIG : (process.env.AGENT_CORE_CONFIG = before)));
  assert.throws(() => rules({ publicOnly: false }), /profiles/);
  writeFileSync(config, JSON.stringify({ profiles: [profile] }));
  const all = rules({ publicOnly: false });

  const word = ["Acme", "internal"].join("-");
  writeFileSync(join(repo, "a.md"), `첫 줄\n${word} 배포\n`);
  git("add", ".");
  assert.deepEqual(lintTree(repo, all), ["a.md:2: 프로필 금지어"]);
  git("commit", "-qm", "하나");
  writeFileSync(join(repo, "a.md"), "첫 줄\n");
  git("commit", "-qam", "둘");
  assert.deepEqual(lintTree(repo, all), []);
  assert.equal(lintCommits(repo, ["HEAD"], all).length, 1);

  git("-c", `user.email=${["me", "corp.co.kr"].join("@")}`, "commit", "-q", "--allow-empty", "-m", "셋");
  assert.match(lintCommits(repo, ["HEAD", "^HEAD~1"], all)[0], /작성자: 이메일/);
  for (const text of [["", "Users", "someone", "repos"].join("/"), ["ghp", "a".repeat(36)].join("_")]) {
    writeFileSync(join(repo, "a.md"), text);
    git("add", ".");
    assert.equal(lintTree(repo, rules({ publicOnly: true })).length, 1);
  }
});

test("agent/ 의 문서는 특정 서비스의 모델 이름을 쓰지 않고, 스킬과 에이전트는 이름·설명·역할을 갖춘다", () => {
  const agent = join(REPO, "agent");
  const files = [...readFiles(agent)].map(([path, file]) => [path, file.content.toString()]);
  // agent/scripts 는 서비스 기록을 읽는 코드가 있어 문서만 본다.
  for (const [path, text] of files.filter(([p]) => p.endsWith(".md")))
    assert.doesNotMatch(text, /\b(?:opus|sonnet|haiku|fable|gpt-\d|gemini)\b/i, path);
  const front = (text, key) => text.match(/^---\n([\s\S]*?)\n---\n/)?.[1].match(new RegExp(`^${key}: *(.+)$`, "m"))?.[1];
  for (const [path, text] of files.filter(([p]) => /^skills\/[^/]+\/SKILL\.md$/.test(p) || /^agents\/[^/]+\.md$/.test(p))) {
    const [top, name] = path.replace(/\.md$/, "").split("/");
    assert.equal(front(text, "name"), name, path);
    assert.ok(front(text, "description"), path);
    if (top === "agents") assert.match(front(text, "model") ?? "", /^(?:main|mid|small|review)$/, path);
  }
});

test("프로필은 core 스킬에 profile.md 를 더할 수 있다", (t) => {
  const { target, run } = sandbox(t);
  assert.equal(run("apply").status, 0);
  assert.match(readFileSync(join(target, "skills/commit/profile.md"), "utf8"), /ACME-/);
  assert.match(readFileSync(join(target, "skills/commit/SKILL.md"), "utf8"), /`profile\.md` 가 있으면/);
});
