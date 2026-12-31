// 임시 홈에 설치한 스크립트를 훅·루틴이 부르는 그대로 부른다. claude·paseo 는 가짜라 실제 세션·모델에 닿지 않는다.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { exe, slash } from "../../lib/platform.mjs";
import { BASH, CLAUDE, HOME, SCRIPTS, SHARE, WINDOWS, environment, fake, git, py, run, until } from "./home.mjs";

// 부른 인자를 남기고 FAKE_ANSWERS 를 판정 결과로 낸다.
fake("claude", `printf '%s\\n' "$@" > "$HOME/claude.args"\ncat > "$HOME/claude.stdin"\nprintf '{"structured_output":%s,"usage":{}}' "$FAKE_ANSWERS"`);
// 메시지를 파일로 받으면(--prompt-file) 그 내용까지 남긴다.
fake("paseo", `if [ "$1" = ls ]; then cat "$HOME/agents.json"; exit; fi
printf '%s\\n' "$@" > "$HOME/paseo.tmp"
while [ $# -gt 0 ]; do [ "$1" = --prompt-file ] && cat "$2" >> "$HOME/paseo.tmp"; shift; done
mv "$HOME/paseo.tmp" "$HOME/paseo.args"`);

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
  // Git for Windows 는 받은 파일을 CRLF 로 놓는다.
  const shown = () => readFileSync(join(boss, "a.txt"), "utf8").replaceAll("\r", "");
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

test("preview-sync 훅은 바뀐 앱의 서버를 전용 워크트리에 띄우고, 분배 세션이 사라지면 끄고 지운다", async (t) => {
  const repo = join(HOME, "servers");
  mkdirSync(join(repo, "apps/web"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "paseo.json"), JSON.stringify({ worktree: { setup: "echo ok > setup.txt" }, scripts: { web: { type: "service", command: "node apps/web/server.mjs | cat" } } }));
  writeFileSync(join(repo, "apps/web/server.mjs"), `import { readFileSync } from "node:fs";
import { createServer } from "node:http";
createServer((request, response) => response.end(readFileSync("apps/web/page.txt"))).listen(process.env.PASEO_PORT);\n`);
  writeFileSync(join(repo, "apps/web/page.txt"), "old");
  writeFileSync(join(repo, ".gitignore"), "setup.txt\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "처음");
  const work = join(HOME, "servers-work");
  git(repo, "worktree", "add", "-q", "-b", "servers-work", work);
  const worker = { id: "worker-2", cwd: work, labels: { dispatch: "서버", task: "P2", "paseo.parent-agent-id": "parent-2" } };
  writeFileSync(join(HOME, "agents.json"), JSON.stringify([{ id: "parent-2", cwd: repo, labels: {} }, worker]));
  writeFileSync(join(work, "apps/web/page.txt"), "new");
  const hook = () => assert.equal(py("preview-sync-hook.py", [], { input: { tool_name: "Edit", tool_input: { file_path: join(work, "apps/web/page.txt") } }, env: { PASEO_AGENT_ID: "worker-2" } }).stderr, "");
  const servers = join(CLAUDE, "state/preview-sync/서버.servers.json");
  const target = join(repo, ".claude/worktrees/dispatch-서버");
  hook();
  await until(() => existsSync(servers), 30);
  const { pid, port } = JSON.parse(readFileSync(servers, "utf8")).servers.web;
  // 중간에 실패해도 서버를 남기지 않는다.
  t.after(() => existsSync(servers) && process.kill(WINDOWS ? pid : -pid));
  const page = () => fetch(`http://localhost:${port}`).then((response) => response.text(), () => null);
  await until(async () => (await page()) === "new", 30);
  assert.ok(existsSync(join(target, "setup.txt")), "paseo.json 의 준비 명령을 돌린다");

  const outside = join(HOME, "servers-outside/keep");
  mkdirSync(join(outside, ".."));
  writeFileSync(outside, "");
  mkdirSync(join(target, "node_modules"));
  symlinkSync(join(outside, ".."), join(target, "node_modules/link"), "junction");
  writeFileSync(join(HOME, "agents.json"), JSON.stringify([worker]));
  rmSync(join(CLAUDE, "state/preview-sync/gc.at"), { force: true }); // 정리는 10분에 한 번만 한다
  hook();
  await until(() => !existsSync(servers) && !existsSync(target), 30);
  assert.equal(await page(), null, "띄운 서버를 끈다");
  assert.ok(existsSync(outside), "링크가 가리키는 곳은 지우지 않는다");
});

test("wait-ready 는 포트가 열리고 비는 것을 기다린다", async () => {
  const server = createServer((_request, response) => response.end("ok"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  // 이 프로세스의 서버가 답할 수 있게 기다리지 않고 띄운다.
  const wait = (...args) => new Promise((resolve) => execFile(BASH, [join(SCRIPTS, "wait-ready.sh"), ...args], { env: environment() }, (error, stdout, stderr) => resolve([error?.code ?? 0, stdout.trim(), stderr])));
  const [url, open, busy] = await Promise.all([wait("url", `http://127.0.0.1:${port}/`, "10"), wait("port", `${port}`, "10"), wait("free", `1,${port}`, "1")]);
  assert.match(url.join(" "), /^0 ready: .*HTTP 200/);
  assert.match(open.join(" "), /^0 ready: port/);
  assert.match(busy.join(" "), /^1 timeout: free/);
  await new Promise((resolve) => server.close(resolve));
  const [free, closed] = await Promise.all([wait("free", `1,${port}`, "10"), wait("port", `${port}`, "1")]);
  assert.match(free.join(" "), /^0 ready: free/);
  assert.match(closed.join(" "), /^1 timeout: port/);
});

test("보드 카드는 프로필의 repo 표시로 한 번만 넣는다", () => {
  const board = py("paseo_data.py", ["dispatch-board/board.json"]).stdout.trim();
  assert.equal(board, slash(join(HOME, ".paseo/plugin-data/dispatch-board/board.json")));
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
  writeFileSync(join(folder, "00000000-0000-4000-8000-000000000002.jsonl"), readFileSync(transcript(40_000)));
  assert.equal(run("python3", [join(CLAUDE, "skills/claude-update-check/facts.py")]).status, 0);
  assert.match(readFileSync(join(CLAUDE, "state/model-facts.md"), "utf8").replaceAll("\r", ""), /세션 1개.*\n- 세션 최대 컨텍스트: 중앙값 40K/);
});

test("에이전트 평가 집계는 서브에이전트의 실행과 그 뒤에 부모가 한 일을 모은다", () => {
  const folder = join(CLAUDE, "projects/-eval");
  const lines = (...rows) => rows.map((row) => JSON.stringify(row)).join("\n");
  mkdirSync(join(folder, "s1/subagents"), { recursive: true });
  writeFileSync(join(folder, "s1/subagents/agent-a.meta.json"), JSON.stringify({ agentType: "code-reviewer", description: "리뷰", toolUseId: "t1" }));
  writeFileSync(join(folder, "s1/subagents/agent-a.jsonl"), lines(
    { type: "user", timestamp: "2026-02-03T00:00:00Z", message: { role: "user", content: "리뷰해 주세요" } },
    { type: "assistant", timestamp: "2026-02-03T00:00:10Z", message: { id: "m1", role: "assistant", model: "claude-opus-9-1", content: [{ type: "text", text: "문제 없습니다" }], usage: { input_tokens: 10 } } },
  ));
  writeFileSync(join(folder, "s1.jsonl"), lines({ type: "assistant", timestamp: "2026-02-03T00:01:00Z", message: { role: "assistant", content: [{ type: "tool_use", name: "Bash", input: { command: "npm test" } }] } }));
  const collected = py("agent-eval/collect.py", ["2026-02-01"]);
  assert.equal(collected.status, 0, collected.stderr);
  assert.match(collected.stdout, /code-reviewer +1회/);
  const followed = py("agent-eval/follow.py", []);
  assert.equal(followed.status, 0, followed.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(CLAUDE, "state/agent-eval/follow.jsonl"), "utf8")).after, [["Bash", "npm test"]]);
});

test("옮긴 Python 테스트가 설치한 자리에서 통과한다", () => {
  // 루틴을 여는 스크립트(routine-gate)는 아직 Windows 에서 돌지 않는다. 되게 고친 PR 이 이 조건을 지운다.
  for (const path of [...(WINDOWS ? [] : ["routine-gate/test_catchup.py"]), "weekly-retro/test_outcome_metrics.py"]) {
    const result = py(path, []);
    assert.equal(result.status, 0, result.stderr);
  }
});

test("verify 는 패키지의 스크립트를 돌리고 실패하면 로그 자리를 알린다", () => {
  const repo = join(HOME, "packages-repo");
  for (const [name, scripts] of [["좋음", { lint: "x", test: "x" }], ["나쁨", { lint: "x" }]]) {
    mkdirSync(join(repo, "packages", name), { recursive: true });
    writeFileSync(join(repo, "packages", name, "package.json"), JSON.stringify({ name, scripts }));
  }
  git(HOME, "init", "-q", repo);
  fake("pnpm", `[ "$2" = 나쁨 ] && echo "error: 틀림" && exit 1\nexit 0`);
  const result = run(BASH, [join(SCRIPTS, "verify.sh"), "좋음", "나쁨", "--", "lint"], { cwd: repo, env: { TMPDIR: HOME } });
  assert.equal(result.status, 1, result.stderr);
  const [good, bad, line, sum] = result.stdout.trim().split("\n");
  assert.deepEqual([good, line, sum], ["PASS 좋음 lint", "  error: 틀림", "verify: 통과 1 · 실패 1 · 건너뜀 0"]);
  assert.match(readFileSync(/로그: (.+)$/.exec(bad)[1], "utf8"), /틀림/, "Git Bash 밖에서도 열리는 경로를 적는다");
});

test("plugin-reload 는 앱이 남긴 화면 오류를 보여 준다", () => {
  const events = join(HOME, ".paseo/plugin-data/usage-log/events");
  mkdirSync(events, { recursive: true });
  writeFileSync(join(events, "2026-01-01.jsonl"), `${JSON.stringify({ type: "error", t: Date.now(), message: "그리다 멈춤", stack: "at x (/plugins/notes/index.client.js:1:2)" })}\n`);
  const result = run(BASH, [join(SCRIPTS, "plugin-reload.sh"), "--since", "5"]);
  assert.match(result.stdout, /1번 notes: 그리다 멈춤/, result.stderr);
});

test("ab-probe 는 화면을 열고 조용해지기를 기다린 뒤 값을 모은다", () => {
  fake("agent-browser", `echo "$*" >> "$HOME/browser.log"
case "$*" in "session list") printf '→ probe\\n' ;; *"eval --stdin"*) cat > "$HOME/eval.js"; printf '"{\\\\"title\\\\":\\\\"제목\\\\"}"\\n' ;; esac`);
  writeFileSync(join(HOME, "probe.json"), JSON.stringify({ viewports: [[390, 844]], settle: 5, eval: "({ title: document.title })", pages: [{ name: "목록", url: "http://localhost:1/x", actions: [["click", 'text="추가 하기"']] }] }));
  const result = run("node", [join(SCRIPTS, "ab-probe.mjs"), join(HOME, "probe.json")]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(HOME, "probe.last.json"), "utf8")), { "목록@390x844": { title: "제목" } }, result.stdout);
  assert.match(readFileSync(join(HOME, "browser.log"), "utf8"), /set viewport 390 844\n.*open http:\/\/localhost:1\/x\n.*click text="추가 하기"\n/);
  assert.match(readFileSync(join(CLAUDE, "state/ab-settle.jsonl"), "utf8"), /"session":"probe","max_ms":5000,.*"outcome":"settled"/);
});

test("set-effort 는 npm exec 로 받은 클라이언트로 루틴의 effort 를 바꾼다", () => {
  const modules = join(HOME, "npx/node_modules");
  const client = join(modules, "@getpaseo/client/dist");
  mkdirSync(client, { recursive: true });
  mkdirSync(join(modules, ".bin"));
  writeFileSync(join(client, "../package.json"), '{"type":"module"}');
  writeFileSync(join(client, "daemon-client.js"), `export class DaemonClient {
  connect() {}
  close() {}
  scheduleUpdate({ id, newAgentConfig }) { return { schedule: { name: "루틴 " + id, target: { config: { model: "m", ...newAgentConfig } } } }; }
}`);
  const result = run("node", [join(CLAUDE, "skills/claude-update-check/set-effort.mjs"), "high", "r1"], { env: { PATH: [join(modules, ".bin"), process.env.PATH].join(delimiter) } });
  assert.equal(result.stdout, "r1 루틴 r1: m high\n", result.stderr);
});

test("모델 가이드 쓰기는 저장한 뒤 쓴 턴과 비용을 알린다", () => {
  const docs = join(HOME, "guide-docs");
  mkdirSync(docs);
  mkdirSync(join(CLAUDE, "state"), { recursive: true });
  writeFileSync(join(CLAUDE, "state/model-facts.md"), "사용 실태\n");
  writeFileSync(join(HOME, "environment.md"), "작업 환경\n");
  fake("claude", `echo 가이드 > guide.md\necho '[{"type":"system"},{"num_turns":7,"total_cost_usd":1.25,"modelUsage":{"b":{},"a":{}}}]'`);
  const result = run(BASH, [join(CLAUDE, "skills/claude-update-check/write-guide.sh"), docs, join(HOME, "guide.md"), join(HOME, "environment.md")]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^턴 7, \$1\.25, 모델 a,b\r?\n/);
  assert.equal(readFileSync(join(HOME, "guide.md"), "utf8").trim(), "가이드");
});

test("Paseo 업데이트 수집은 두 버전 사이의 변경을 폴더에 모은다", (t) => {
  const source = join(HOME, ".cache/paseo-src");
  mkdirSync(join(source, "packages/plugin/src"), { recursive: true });
  git(source, "init", "-q");
  for (const version of ["1.0.0", "1.1.0"]) {
    writeFileSync(join(source, "packages/plugin/src/index.ts"), `export const version = "${version}";\n`);
    writeFileSync(join(source, "packages/plugin/src/index.test.ts"), `test("${version}");\n`);
    git(source, "add", ".");
    git(source, "commit", "-qm", version);
    git(source, "tag", `v${version}`);
  }
  git(source, "remote", "add", "origin", source);
  const plugins = join(HOME, "plugins-repo");
  mkdirSync(join(plugins, "notes"), { recursive: true });
  writeFileSync(join(plugins, "package.json"), JSON.stringify({ devDependencies: { "@getpaseo/plugin": "1.0.0" } }));
  writeFileSync(join(plugins, "notes/index.ts"), 'import { definePlugin, type Plugin } from "@getpaseo/plugin";\ndefinePlugin(() => {});\n');
  fake("gh", `case "$2" in */latest) echo v1.1.0 ;; */tags/*) echo "릴리스 노트" ;; *) printf 'v1.1.0\\nv1.0.0\\n' ;; esac`);
  fake("npm", "echo 1.1.0");
  const result = run(BASH, [join(CLAUDE, "skills/paseo-update-check/collect.sh")], { env: { PASEO_PLUGINS: plugins } });
  assert.equal(result.status, 0, result.stderr);
  const out = result.stdout.trim();
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const text = (name) => readFileSync(join(out, name), "utf8");
  assert.match(text("SUMMARY.txt"), /^from=1\.0\.0 to=1\.1\.0\n[\s\S]*릴리스: 1\.1\.0/);
  assert.match(text("sdk.diff"), /\+export const version = "1\.1\.0"/);
  assert.doesNotMatch(text("sdk.diff"), /index\.test\.ts/);
  assert.match(text("release-notes.md"), /릴리스 노트/);
  assert.match(text("touchpoints.txt"), /definePlugin/);
});

test("모든 스크립트가 문법에 맞는다", () => {
  const files = ["scripts", "scheduled-tasks", "skills"].flatMap((dir) => readdirSync(join(CLAUDE, dir), { recursive: true }).map((path) => join(CLAUDE, dir, path)));
  const only = (...ends) => files.filter((path) => ends.some((end) => path.endsWith(end)));
  const checks = [["python3", "-c", "import ast,sys\nfor p in sys.argv[1:]: ast.parse(open(p,encoding='utf-8').read(),p)", ...only(".py")]];
  for (const path of only(".mjs", ".cjs", ".js")) checks.push(["node", "--check", path]);
  for (const path of only(".sh")) {
    const shell = readFileSync(path, "utf8").split("\n", 1)[0].includes("zsh") ? "zsh" : "bash";
    if (shell === "bash" || run("zsh", ["--version"]).status === 0) checks.push([shell === "bash" ? BASH : shell, "-n", path]);
  }
  for (const [command, ...args] of checks) {
    const result = run(command, args);
    assert.equal(result.status, 0, result.stderr);
  }
});

test("Python 스크립트는 파일과 자식 프로세스의 인코딩을 적는다", () => {
  // 적지 않으면 한국어·영어 Windows 에서 cp949·cp1252 로 읽고 쓰다가 한글에서 죽는다. 이 테스트를 돌리는 컴퓨터가 UTF-8 이어도 알아채게 코드를 본다.
  const check = `
import ast, sys
for path in sys.argv[1:]:
    for node in ast.walk(ast.parse(open(path, encoding="utf-8").read(), path)):
        if not isinstance(node, ast.Call): continue
        given = {key.arg: key.value for key in node.keywords}
        name = node.func.id if isinstance(node.func, ast.Name) else getattr(node.func, "attr", "")
        mode = node.args[1] if len(node.args) > 1 else given.get("mode")
        text = "text" in given or name in ("read_text", "write_text") or (name == "open" and isinstance(node.func, ast.Name) and not (isinstance(mode, ast.Constant) and "b" in mode.value))
        if text and "encoding" not in given: print(f"{path}:{node.lineno}")
`;
  const files = ["scripts", "scheduled-tasks", "skills"].flatMap((dir) => readdirSync(join(CLAUDE, dir), { recursive: true }).map((path) => join(CLAUDE, dir, path)));
  const result = run("python3", ["-c", check, ...files.filter((path) => path.endsWith(".py") && !path.includes("routine-gate"))]);
  assert.deepEqual([result.stdout, result.stderr], ["", ""]);
});

test("정리 스크립트는 PATH 를 다시 정해도 계정을 고르는 gh 래퍼를 먼저 찾는다", () => {
  const head = readFileSync(join(SCRIPTS, "disk-cleanup.sh"), "utf8").split("\nexec >>")[0];
  const found = run(BASH, ["-c", `${head}\n${WINDOWS ? 'cygpath -m "$(command -v gh)"' : "command -v gh"}`]);
  assert.equal(found.stdout.trim(), slash(join(SHARE, "bin", exe("gh"))), found.stderr);
});
