// 임시 홈에 설치한 스크립트를 훅·루틴이 부르는 그대로 부른다. claude·paseo 는 가짜라 실제 세션·모델에 닿지 않는다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];

const HOME = mkdtempSync(join(tmpdir(), "scripts-home-"));
after(() => rmSync(HOME, { recursive: true, force: true }));
const CLAUDE = join(HOME, ".claude");
const SCRIPTS = join(CLAUDE, "scripts");
const BIN = join(HOME, "fake-bin");
mkdirSync(BIN);
const fake = (name, body) => {
  writeFileSync(join(BIN, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(BIN, name), 0o755);
};
// 부른 인자를 남기고 FAKE_ANSWERS 를 판정 결과로 낸다.
fake("claude", `printf '%s\\n' "$@" > "$HOME/claude.args"\ncat > "$HOME/claude.stdin"\nprintf '{"structured_output":%s,"usage":{}}' "$FAKE_ANSWERS"`);
fake("paseo", `if [ "$1" = ls ]; then cat "$HOME/agents.json"; else printf '%s\\n' "$@" > "$HOME/paseo.tmp" && mv "$HOME/paseo.tmp" "$HOME/paseo.args"; fi`);
// 개발자 환경의 세션 id 등이 섞이지 않게 필요한 것만 넘긴다.
const run = (command, args, { input = "", env = {}, cwd = HOME } = {}) =>
  spawnSync(command, args, { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8", cwd, env: { PATH: `${BIN}:${process.env.PATH}`, HOME, LANG: "C.UTF-8", ...env } });
const py = (path, args, options) => run("python3", [join(SCRIPTS, path), ...args], options);
const until = async (check) => {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail("10초 안에 끝나지 않았습니다");
};

const applied = run("node", [join(REPO, "bin/agent-core.mjs"), "apply", "--profile", join(REPO, "examples/profile"), "--home", HOME, "--dev"], { env: { PATH: `${join(REPO, "test/fake-cargo")}:${process.env.PATH}` } });
assert.equal(applied.status, 0, applied.stderr);

const transcript = (tokens) => {
  const path = join(HOME, `session-${tokens}.jsonl`);
  writeFileSync(path, [
    { type: "user", timestamp: "2026-01-02T00:00:00Z", message: { role: "user", content: "버튼 색을 파랑으로 바꿔 주세요" } },
    { type: "assistant", timestamp: "2026-01-02T00:00:01Z", message: { role: "assistant", content: [{ type: "text", text: "바꿨습니다." }], usage: { input_tokens: tokens } } },
  ].map((line) => JSON.stringify(line)).join("\n"));
  return path;
};
const AGENT = { PASEO_AGENT_ID: "agent-1" };

test("compact 훅은 크기를 알리고, 구간마다 판단하고, 상한을 넘으면 시킨다", () => {
  const hook = (event, tokens, env = AGENT) => {
    const result = py("compact/hook.py", [event], { input: { transcript_path: transcript(tokens) }, env });
    assert.equal(result.stderr, "");
    return result.stdout;
  };
  assert.match(hook("prompt", 120_000), /약 120k 토큰/);
  assert.equal(hook("prompt", 50_000), "");
  assert.match(hook("stop", 360_000), /상한 350k/);
  assert.equal(hook("stop", 360_000, {}), "", "Paseo 밖에서는 시키지 않는다");
  assert.match(hook("stop", 260_000, { ...AGENT, FAKE_ANSWERS: '{"done":true}' }), /작업 경계에서 끝났습니다/);
  assert.match(readFileSync(join(HOME, "claude.args"), "utf8"), /^--model\nhaiku$/m, "프로필의 small 모델로 판정한다");
  assert.equal(hook("stop", 260_000, { ...AGENT, FAKE_ANSWERS: '{"done":false}' }), "");
  assert.match(hook("tool", 360_000), /PostToolUse/);
});

test("compact 앞뒤로 요청 원문·메모를 복원하고 남긴 일로 세션을 깨운다", async () => {
  const env = { PASEO_AGENT_ID: "agent-2" };
  const input = { transcript_path: transcript(300_000), cwd: HOME };
  assert.equal(py("compact/hook.py", ["queued", "PR 을 연다"], { env }).status, 0);
  assert.match(py("compact/hook.py", ["precompact"], { input, env }).stdout, /정밀 compact/);
  writeFileSync(join(CLAUDE, "state/compact/agent-2.notes.md"), "## 4. 현재 진행 상태\n색만 바꿈\n");
  const restored = py("compact/hook.py", ["restore"], { input, env });
  assert.equal(restored.stderr, "");
  for (const text of ["버튼 색을 파랑으로 바꿔 주세요", "색만 바꿈", "PR 을 연다", "compact/recall.py"]) assert.ok(restored.stdout.includes(text), text);
  await until(() => existsSync(join(HOME, "paseo.args")));
  assert.match(readFileSync(join(HOME, "paseo.args"), "utf8"), /^send\nagent-2\n[\s\S]*PR 을 연다/);
  const found = run("python3", [join(SCRIPTS, "compact/recall.py"), input.transcript_path, "파랑"]);
  assert.match(found.stdout, /버튼 색을 파랑으로/);
});

test("ask-guard 판정 스크립트는 작은 모델의 답을 true·false 로 낸다", () => {
  const ask = (answers, args = []) => py("decide/ask_check.py", args, { input: "머지할까요?", env: { FAKE_ANSWERS: answers } });
  assert.equal(ask("null").status, 1, "답이 없으면 훅이 정규식으로 판정하게 실패로 끝난다");
  const [key] = Object.keys(JSON.parse(readFileSync(join(HOME, "claude.args"), "utf8").match(/^--json-schema\n(.+)$/m)[1]).properties);
  assert.equal(ask(JSON.stringify({ [key]: true })).stdout, "true\n");
  assert.equal(ask(JSON.stringify({ [key]: false })).stdout, "false\n");
  assert.equal(ask(JSON.stringify({ [key]: false }), ["propose"]).status, 1, "propose 를 붙이면 묻는 것이 늘어난다");
});

test("preview-sync 훅은 작업 세션의 변경을 분배 세션 워크트리에 얹고, 푸시하면 커밋으로 바꾼다", async () => {
  const repo = join(HOME, "repo");
  const git = (cwd, ...args) => {
    const result = run("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "하나\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "처음");
  run("git", ["init", "-q", "--bare", join(HOME, "origin.git")]);
  git(repo, "remote", "add", "origin", join(HOME, "origin.git"));
  const [boss, work] = ["boss", "work"].map((name) => (git(repo, "worktree", "add", "-q", "-b", name, join(HOME, name)), join(HOME, name)));
  writeFileSync(join(HOME, "agents.json"), JSON.stringify([
    { id: "parent", cwd: boss, labels: {} },
    { id: "worker", cwd: work, labels: { dispatch: "plan", task: "P1", "paseo.parent-agent-id": "parent" } },
  ]));
  const hook = (input) => assert.equal(py("preview-sync-hook.py", [], { input, env: { PASEO_AGENT_ID: "worker" } }).stderr, "");
  const shown = () => readFileSync(join(boss, "a.txt"), "utf8");
  const patch = join(CLAUDE, "state/preview-sync/plan-P1.patch");

  writeFileSync(join(work, "a.txt"), "둘\n");
  hook({ tool_name: "Edit", tool_input: { file_path: join(work, "a.txt") } });
  await until(() => existsSync(patch));
  assert.equal(shown(), "둘\n");
  assert.equal(git(boss, "log", "--format=%s"), "처음", "커밋하지 않고 얹는다");

  git(work, "commit", "-qam", "둘로 바꿈");
  git(work, "push", "-q", "origin", "work");
  hook({ tool_name: "Bash", tool_input: { command: "git push origin work" }, cwd: work });
  await until(() => !existsSync(patch));
  assert.equal(shown(), "둘\n");
  assert.equal(git(boss, "log", "-1", "--format=%s"), "둘로 바꿈");
  assert.equal(git(boss, "status", "--short"), "");
});

test("보드 카드는 프로필의 repo 표시로 한 번만 넣는다", () => {
  const board = py("paseo_data.py", ["dispatch-board/board.json"]).stdout.trim();
  assert.equal(board, join(HOME, ".paseo/plugin-data/dispatch-board/board.json"));
  mkdirSync(join(board, ".."), { recursive: true });
  writeFileSync(board, JSON.stringify({ cards: [] }));
  writeFileSync(join(HOME, "body.md"), "본문");
  const add = () => py("add_board_card.py", ["--title", "제목", "--body-file", join(HOME, "body.md"), "--project", "acme"]);
  const id = add().stdout.trim();
  assert.equal(add().stdout.trim(), id);
  const { cards } = JSON.parse(readFileSync(board, "utf8"));
  assert.deepEqual(cards.map((card) => [card.id, card.repo, card.body]), [[id, "Acme App", "본문"]]);
});

test("집계 스크립트는 기록이 없는 홈에서도 끝까지 돈다", () => {
  const out = join(HOME, "out");
  // PyYAML 은 사용자 폴더에 깔려 있을 수 있는데 임시 홈에서는 보이지 않아 자리를 알려 준다.
  const yaml = spawnSync("python3", ["-c", "import os,yaml;print(os.path.dirname(os.path.dirname(yaml.__file__)))"], { encoding: "utf8" }).stdout.trim();
  mkdirSync(join(CLAUDE, "projects"), { recursive: true });
  for (const [command, ...args] of [
    ["node", join(SCRIPTS, "weekly-retro/signals.mjs"), "2026-01-05", "2026-01-12", out],
    ["python3", join(SCRIPTS, "weekly-retro/config-health.py"), out],
    ["python3", join(SCRIPTS, "weekly-retro/outcome-metrics.py"), "2026-01-05", "2026-01-12", out, "--no-gh"],
    ["python3", join(SCRIPTS, "token-audit.py"), "2026-01-05", "2026-01-12"],
    ["python3", join(SCRIPTS, "memory-dream/prepare.py"), join(out, "dream")],
    ["python3", join(CLAUDE, "scheduled-tasks/paseo-usage-review/paseo-usage.py"), "2026-01-05", "2026-01-12", out],
  ]) {
    const result = run(command, args, { env: yaml ? { PYTHONPATH: yaml } : {} });
    if (!yaml && args[0].endsWith("config-health.py")) assert.match(result.stderr, /pip install --user pyyaml/);
    else assert.equal(result.status, 0, `${args[0]}\n${result.stderr}`);
  }
  if (yaml) assert.match(readFileSync(join(out, "config-health.md"), "utf8"), /상시 로드 추정/);
});

test("프로필의 정규식 목록에 맞는 메시지는 사람 메시지로 세지 않는다", () => {
  const folder = join(CLAUDE, "projects/-repo");
  mkdirSync(folder, { recursive: true });
  const say = (text) => JSON.stringify({ type: "user", timestamp: "2026-02-03T00:00:00Z", cwd: "/repo", message: { role: "user", content: text } });
  writeFileSync(join(folder, "00000000-0000-4000-8000-000000000001.jsonl"), ["버튼 색을 바꿔 주세요", "acme v1.2.3 릴리스", "[배포] acme 완료"].map(say).join("\n"));
  const out = join(HOME, "signals");
  assert.equal(run("node", [join(SCRIPTS, "weekly-retro/signals.mjs"), "2026-02-02", "2026-02-09", out]).status, 0);
  const { sessions } = JSON.parse(readFileSync(join(out, "signals.json"), "utf8"));
  assert.deepEqual(sessions.map((session) => session.c.user_msg), [1]);
});

test("옮긴 Python 테스트가 설치한 자리에서 통과한다", () => {
  for (const path of ["routine-gate/test_catchup.py", "weekly-retro/test_outcome_metrics.py"]) {
    const result = py(path, []);
    assert.equal(result.status, 0, result.stderr);
  }
});

test("모든 스크립트가 문법에 맞는다", () => {
  const files = ["scripts", "scheduled-tasks", "skills"].flatMap((dir) => readdirSync(join(CLAUDE, dir), { recursive: true }).map((path) => join(CLAUDE, dir, path)));
  const only = (...ends) => files.filter((path) => ends.some((end) => path.endsWith(end)));
  const checks = [["python3", "-c", "import ast,sys\nfor p in sys.argv[1:]: ast.parse(open(p,encoding='utf-8').read(),p)", ...only(".py")]];
  for (const path of only(".mjs", ".cjs", ".js")) checks.push(["node", "--check", path]);
  for (const path of only(".sh")) {
    const shell = readFileSync(path, "utf8").split("\n", 1)[0].includes("zsh") ? "zsh" : "bash";
    if (shell === "bash" || run("zsh", ["--version"]).status === 0) checks.push([shell, "-n", path]);
  }
  for (const [command, ...args] of checks) {
    const result = run(command, args);
    assert.equal(result.status, 0, result.stderr);
  }
});

test("정리 스크립트는 PATH 를 다시 정해도 계정을 고르는 gh 래퍼를 먼저 찾는다", () => {
  const line = readFileSync(join(SCRIPTS, "disk-cleanup.sh"), "utf8").match(/^export PATH=.*$/m)[0];
  assert.equal(run("sh", ["-c", `${line}\ncommand -v gh`]).stdout.trim(), join(HOME, ".local/share/agent-core/bin/gh"));
});
