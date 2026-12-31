import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { WINDOWS, exe, slash } from "../lib/platform.mjs";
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

test("bootstrap 은 로그인하지 않았거나 도구가 없으면 할 일을 알리고 아무것도 만들지 않는다", (t) => {
  const { home, run } = setup(t);
  const result = run("bootstrap", "--profile", "someone/their-profile");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /someone 계정으로 로그인[\s\S]*gh auth login/);
  assert.equal(existsSync(join(home, ".gitconfig")), false);
  assert.equal(existsSync(join(home, ".config")), false);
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
