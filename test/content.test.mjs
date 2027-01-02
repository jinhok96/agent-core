import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { lintCommits, lintTree, rules } from "../lib/lint.mjs";
import { mergeShared } from "../lib/install.mjs";
import { WINDOWS, exe } from "../lib/platform.mjs";
import { ROLES, mergeSettings, readFiles } from "../lib/profile.mjs";
import { windowsSettings } from "../adapters/claude/index.mjs";
import { REPO } from "./fakes.mjs";
import { sandbox } from "./sandbox.mjs";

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
  for (const [name, script] of [["paseo-auto-update", "paseo-auto-update/update.sh"], ["paseo-debug-guard", "paseo-debug-guard/guard.sh"], ["routine-catchup", "routine-gate/catchup.sh"]]) {
    const content = readFileSync(join(share, `task-scheduler/com.example.${name}.xml`));
    assert.deepEqual([...content.subarray(0, 2)], [0xff, 0xfe]);
    const text = content.toString("utf16le");
    assert.doesNotMatch(text, /\{\{/);
    for (const path of [join(share, "bin/agent-task.exe"), join(target, "scripts", script)]) assert.ok(text.includes(path) && existsSync(path), path);
  }
});
