import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { lintCommits, lintTree, rules } from "../lib/lint.mjs";
import { mergeShared } from "../lib/install.mjs";
import { WINDOWS, exe } from "../lib/platform.mjs";
import { ROLES, mergeSettings, readFiles } from "../lib/profile.mjs";
import { windowsSettings } from "../adapters/claude/index.mjs";
import { FAKE_BIN, REPO } from "./fakes.mjs";

// 훅 안에서 돌면 git 이 GIT_DIR·GIT_INDEX_FILE 을 넘겨 임시 레포 대신 이 레포를 건드리므로 지운다.
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];

function sandbox(t) {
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

test("더는 넣지 않는 칸을 사용자가 고쳤으면 그 값을 남긴다", () => {
  const blocked = [];
  assert.deepEqual(mergeShared({ a: 1, b: { c: 1 }, d: [1] }, {}, { a: 2, b: { c: 1 }, d: [1, 2] }, blocked), { a: 2, d: [2] });
  assert.deepEqual(blocked, []);
});

test("모든 모델 역할을 실제 모델로 바꾸고, 그 서비스의 스킬을 함께 설치한다", (t) => {
  const { profile, target, run } = sandbox(t);
  mkdirSync(join(profile, "agents"), { recursive: true });
  const config = JSON.parse(readFileSync(join(profile, "profile.json"), "utf8"));
  const models = { main: "m-main", mid: "m-mid", small: "m-small", review: "m-review" };
  writeFileSync(join(profile, "profile.json"), JSON.stringify({ ...config, models }));
  for (const role of Object.keys(models)) writeFileSync(join(profile, `agents/x-${role}.md`), `---\nmodel: ${role}\n---\n`);
  assert.equal(run("apply").status, 0);
  for (const [role, model] of Object.entries(models)) assert.match(readFileSync(join(target, `agents/x-${role}.md`), "utf8"), new RegExp(`^model: ${model}$`, "m"));
  for (const path of readFiles(join(target, "agents")).keys()) assert.doesNotMatch(readFileSync(join(target, "agents", path), "utf8"), new RegExp(`^model: *(${ROLES.join("|")}) *$`, "m"), path);
  assert.ok(existsSync(join(target, "skills/claude-update-check/SKILL.md")));
  const { mid, ...missing } = models;
  writeFileSync(join(profile, "profile.json"), JSON.stringify({ ...config, models: missing }));
  assert.match(run("plan").stderr, /models\.mid/);
});

test("훅은 소스가 바뀌었을 때만 빌드하고, 설정이 틀리면 설치가 실패한다", (t) => {
  const { profile, target, run } = sandbox(t);
  const builds = () => readFileSync(join(target, "hooks/target/builds"), "utf8").trim().split("\n").length;
  assert.equal(run("apply").status, 0);
  assert.ok(existsSync(join(target, `hooks/bin/${exe("claude-hooks")}`)));
  assert.equal(JSON.parse(readFileSync(join(target, "hooks/config.json"), "utf8")).editInPlace[0], "notes");
  writeFileSync(join(profile, "skills/hello/SKILL.md"), "바뀜");
  assert.equal(run("apply").status, 0);
  assert.equal(builds(), 1);
  rmSync(join(target, `hooks/bin/${exe("claude-hooks")}`));
  assert.equal(run("apply").status, 0);
  assert.equal(builds(), 2);
  const wrong = run("apply", { FAKE_HOOKS_EXIT: "1" });
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /hooks/);
});

test("Windows 설정은 모든 훅 명령을 Git Bash 로 돌리고, 프로필이 정한 값을 남긴다", () => {
  const { env, hooks } = windowsSettings({ ...JSON.parse(readFileSync(join(REPO, "adapters/claude/settings.json"), "utf8")), env: { PYTHONUTF8: "0", MINE: "1" } });
  assert.deepEqual(env, { CLAUDE_CODE_USE_POWERSHELL_TOOL: "0", PYTHONUTF8: "0", MINE: "1" });
  const all = Object.values(hooks).flat().flatMap((group) => group.hooks);
  assert.ok(all.length > 5 && all.every((hook) => hook.type === "command" && hook.shell === "bash" && hook.command));
  const own = { type: "command", command: "x", shell: "powershell" };
  assert.deepEqual(windowsSettings({ hooks: { Stop: [{ hooks: [own] }] } }).hooks.Stop[0].hooks, [own]);
});

test("설정은 객체를 합치고 배열을 잇고 null 을 지운다", () => {
  assert.deepEqual(mergeSettings({ a: [1, 2], b: { c: 1, d: 2 } }, { a: [2, 3], b: { c: null, e: 3 } }), { a: [1, 2, 3], b: { d: 2, e: 3 } });
  assert.deepEqual(mergeSettings({ a: [1, 2] }, { a: { $set: [2] }, b: { c: { $set: [1] } } }), { a: [2], b: { c: [1] } });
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
  for (const text of [["", "Users", "someone", "repos"].join("/"), ["C:", "Users", "someone"].join("\\"), ["ghp", "a".repeat(36)].join("_")]) {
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
  for (const [path, text] of files.filter(([p]) => /^(?:skills|routines)\/[^/]+\/SKILL\.md$/.test(p) || /^agents\/(?!README)[^/]+\.md$/.test(p))) {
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

test("루틴·모델 가이드·스크립트 설정을 core 와 프로필에서 모아 설치한다", (t) => {
  const { profile, target, run } = sandbox(t);
  assert.equal(run("apply").status, 0);
  for (const path of ["scheduled-tasks/weekly-retro/METHOD.md", "scheduled-tasks/hello/SKILL.md", "model-guide/VERSION", "model-guide/work-environment.md"]) assert.ok(existsSync(join(target, path)), path);
  assert.deepEqual(JSON.parse(readFileSync(join(target, "scripts/config.json"), "utf8")), {
    cleanupSkipOwners: ["acme-client"],
    boardRepos: { acme: "Acme App" },
    notHuman: ["^acme v[0-9.]+ 릴리스", "^\\[배포\\]"],
    paseoData: {},
    models: { main: "opus", mid: "sonnet", small: "haiku", review: "opus" },
    core: REPO,
    profile,
  });
  writeFileSync(join(profile, "providers/claude/model-guide/VERSION"), "x\n");
  const clash = run("apply");
  assert.notEqual(clash.status, 0);
  assert.match(clash.stderr, /model-guide.*VERSION|VERSION.*model-guide/);
});

test("launchd plist 는 홈과 라벨을 채워 공유 폴더에 만들고, 등록 폴더는 건드리지 않는다", { skip: WINDOWS && "Windows 는 작업 스케줄러를 쓴다" }, (t) => {
  const { dir, profile, target, run } = sandbox(t);
  const folder = join(dir, ".local/share/agent-core/launchd");
  assert.equal(run("apply").status, 0);
  const names = ["paseo-auto-update", "paseo-debug-guard", "routine-catchup"];
  assert.deepEqual(readdirSync(folder).sort(), names.map((name) => `com.example.${name}.plist`));
  for (const name of names) {
    const path = join(folder, `com.example.${name}.plist`);
    const text = readFileSync(path, "utf8");
    assert.doesNotMatch(text, /\{\{/);
    assert.ok(text.includes(`<string>com.example.${name}</string>`));
    assert.ok(text.includes(`${dir}/Library/Logs/`));
    if (process.platform === "darwin") execFileSync("plutil", ["-lint", path]);
    const script = text.match(/<string>([^<]*\/scripts\/[^<]+)<\/string>/)?.[1];
    if (script) assert.ok(script.startsWith(target) && existsSync(script), script);
  }
  assert.ok(!existsSync(join(dir, "Library")));

  const config = JSON.parse(readFileSync(join(profile, "profile.json"), "utf8"));
  delete config.launchdPrefix;
  writeFileSync(join(profile, "profile.json"), JSON.stringify(config));
  assert.equal(run("apply").status, 0);
  assert.deepEqual(readdirSync(folder).sort(), names.map((name) => `agent-core.${name}.plist`), "접두를 바꾸면 옛 파일은 지운다");
});

test("Windows 는 launchd 대신 작업 스케줄러 정의를 만든다", { skip: !WINDOWS && "Windows 에만 있는 길" }, (t) => {
  const { dir, target, run } = sandbox(t);
  const share = join(dir, ".local/share/agent-core");
  assert.equal(run("apply").status, 0);
  assert.ok(!existsSync(join(share, "launchd")));
  for (const [name, script] of [["paseo-auto-update", "paseo-auto-update/update.sh"], ["routine-catchup", "routine-gate/catchup.sh"]]) {
    const content = readFileSync(join(share, `task-scheduler/com.example.${name}.xml`));
    assert.deepEqual([...content.subarray(0, 2)], [0xff, 0xfe]);
    const text = content.toString("utf16le");
    assert.doesNotMatch(text, /\{\{/);
    for (const path of [join(share, "bin/agent-task.exe"), join(target, "scripts", script)]) assert.ok(text.includes(path) && existsSync(path), path);
  }
});
