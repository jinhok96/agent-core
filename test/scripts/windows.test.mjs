// Windows 에만 설치되는 실행 파일(win-procs.exe·paseo.exe)과, Windows 에서 다른 길로 도는 스크립트를 실제로 돌린다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { BASH, HOME, SCRIPTS, SHARE, WINDOWS, environment, fake, git, py, run } from "./home.mjs";

const only = { skip: !WINDOWS && "Windows 에만 있는 길" };
const procs = (...args) => {
  const result = run(join(SHARE, "bin/win-procs.exe"), args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

test("win-procs 는 포트·작업 폴더·명령줄을 내고 환경 변수는 받은 이름만 낸다", only, async (t) => {
  const cwd = join(HOME, "서버 폴더");
  mkdirSync(cwd);
  const code = "const s = require('http').createServer(); s.listen(0, '127.0.0.1', () => s.listening && require('http').createServer().listen(0, '::1', function () { console.log(s.address().port, this.address().port) }))";
  const before = Date.now();
  const child = spawn("node", ["-e", code, '한글 "인자"'], { cwd, env: environment({ SHOWN: "값 1", SECRET_KEY: "숨김" }), stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill());
  const ports = String((await once(child.stdout, "data"))[0]).trim().split(" ").map(Number);
  const [found, ...rest] = procs("--listening", "--name", "NODE", "--pid", `${child.pid},999999999`, "--env", "shown,없음");
  assert.deepEqual(rest, []);
  assert.deepEqual([found.pid, found.ppid, found.name.toLowerCase(), found.cwd, found.env], [child.pid, process.pid, "node.exe", cwd, { shown: "값 1" }]);
  assert.ok(found.command.includes("한글"), found.command);
  assert.ok(Math.abs(found.started - before) < 10_000, `${found.started} ${before}`);
  assert.deepEqual(found.ports.map(({ address, port }) => [address, port]).sort(), [["127.0.0.1", ports[0]], ["::1", ports[1]]].sort());
  assert.equal(found.connections, 0);
  const sockets = [connect(ports[0], "127.0.0.1"), connect(ports[1], "::1")];
  await Promise.all(sockets.map((socket) => once(socket, "connect")));
  assert.equal(procs("--pid", `${child.pid}`)[0].connections, 2);
  for (const socket of sockets) socket.on("error", () => {}); // 상대가 꺼지면 끊긴다
  const [plain] = procs("--pid", `${child.pid}`);
  assert.ok(!("env" in plain));
  assert.ok(!JSON.stringify(procs()).includes("숨김"));
  child.kill();
  await once(child, "close");
  assert.deepEqual(procs("--pid", `${child.pid}`), []);
  assert.equal(run(join(SHARE, "bin/win-procs.exe"), ["--모름"]).status, 2);
});

test("paseo.exe 는 앱의 CLI 를 바로 불러 인자를 그대로 넘기고, 넘길 수 없는 인자는 거절한다", only, () => {
  // 앱이 두는 것과 같은 모양이다. ~/.local/bin 의 paseo.cmd 가 앱 안의 paseo.cmd 를 call 로 부른다.
  const app = join(HOME, "앱 (1)/bin");
  mkdirSync(app, { recursive: true });
  mkdirSync(join(HOME, ".local/bin"), { recursive: true });
  writeFileSync(join(app, "paseo.cmd"), '@echo off\r\nsetlocal\r\nnode -e "console.log(JSON.stringify(process.argv.slice(1)))" -- %*\r\nexit /b 3\r\n');
  writeFileSync(join(HOME, ".local/bin/paseo.cmd"), `@echo off\r\nchcp 65001 >nul\r\nset "BUNDLED_CLI=${join(app, "paseo.cmd")}"\r\ncall "%BUNDLED_CLI%" %*\r\n`);
  const paseo = (...args) => run(join(SHARE, "bin/paseo.exe"), args, { env: { PATH: process.env.PATH } });
  const args = ["send", "a b", '따옴표 "안" 100%', "%PATH%", "^&|<>", "끝\\", ""];
  const result = paseo(...args);
  assert.deepEqual([JSON.parse(result.stdout || "null"), result.status], [args, 3], result.stderr);
  // 스킬 문서가 시키는 명령. MSYS_NO_PATHCONV 가 없으면 Git Bash 가 /compact 를 폴더 경로로 바꾼다.
  const command = run(BASH, ["-c", `MSYS_NO_PATHCONV=1 "$HOME/.local/share/agent-core/bin/paseo.exe" send --prompt "/compact 정밀 compact"`]);
  assert.deepEqual(JSON.parse(command.stdout || "null"), ["send", "--prompt", "/compact 정밀 compact"], command.stderr);
  const refused = paseo("send", "한 줄\n두 줄");
  assert.deepEqual([refused.stdout, refused.status], ["", 2]);
  assert.match(refused.stderr, /--prompt-file/);
});

test("ui-diff 는 이 컴퓨터의 Chrome 으로 전·후 화면을 비교한다", only, async (t) => {
  const serve = async (text) => {
    const server = createServer((request, response) => response.setHeader("content-type", "text/html; charset=utf-8").end(`<!doctype html><title>t</title><h1>${request.url === "/same" ? "같은 화면" : text}</h1>`));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => (server.closeAllConnections(), server.close()));
    return `http://127.0.0.1:${server.address().port}`;
  };
  mkdirSync(join(HOME, "AppData/Local"), { recursive: true }); // Chrome 은 홈에 이 폴더가 없으면 디버깅 포트를 열지 않는다
  const out = join(HOME, "ui-diff-out");
  const config = join(HOME, "ui-diff.json");
  writeFileSync(config, JSON.stringify({ before: await serve("옛 제목"), after: await serve("새 제목"), viewports: { pc: [800, 600] }, scenarios: [{ name: "same", path: "/same" }, { name: "changed", path: "/changed" }] }));
  const child = spawn("node", [join(SCRIPTS, "ui-diff/ui-diff.mjs"), config, out], { env: environment({ PATH: [join(process.env.ProgramFiles, "Git/usr/bin"), process.env.PATH].join(delimiter) }), stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (log += data));
  await once(child, "close");
  assert.ok(existsSync(join(out, "report.md")), log);
  const report = readFileSync(join(out, "report.md"), "utf8");
  assert.match(report, /같음 1 · 다름 1/, log + report);
  assert.match(report, /새 제목/);
  const [seen] = readFileSync(join(HOME, ".cache/ui-diff/runs.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(seen.dir, out);
});

test("모델 동기화는 별칭이 가리키는 모델을 적고 Paseo 프로필을 바꾼다", only, () => {
  // 셸 스크립트가 고쳐 쓰는 PATH 에서도 먼저 잡히는 ~/.local/bin 에 가짜를 둔다. paseo 는 앱이 두는 paseo.cmd 모양이고 paseo.exe 가 부른다.
  mkdirSync(join(HOME, ".local/bin"), { recursive: true });
  fake("claude", `printf '{"type":"system","subtype":"init","model":"claude-%s-9-1"}\\n' "$3"`, join(HOME, ".local/bin"));
  writeFileSync(join(HOME, "paseo-cli.mjs"), `import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(process.env.USERPROFILE + "/paseo-cli.jsonl", JSON.stringify(args) + "\\n");
if (args[0] === "provider") console.log(JSON.stringify([{ id: "claude-opus-9-1", model: "Opus 9.1" }]));`);
  writeFileSync(join(HOME, ".local/bin/paseo.cmd"), '@node "%USERPROFILE%\\paseo-cli.mjs" %*\r\n');
  mkdirSync(join(HOME, ".paseo"), { recursive: true });
  writeFileSync(join(HOME, ".paseo/config.json"), JSON.stringify({ daemon: { agentProfiles: [{ name: "Opus 9", provider: "claude", model: "claude-opus-9-0" }] }, agents: { providers: { claude: { shownModels: ["claude-opus-9-0"] } } } }));
  const sync = () => run(BASH, [join(SCRIPTS, "claude-models/sync.sh")]);
  const result = sync();
  assert.equal(result.status, 0, result.stderr);
  const { models } = JSON.parse(readFileSync(join(HOME, ".claude/state/claude-models.json"), "utf8"));
  assert.deepEqual(models, { opus: "claude-opus-9-1", sonnet: "claude-sonnet-9-1", haiku: "claude-haiku-9-1", fable: "claude-fable-9-1" }, result.stdout);
  const called = readFileSync(join(HOME, "paseo-cli.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(called.slice(1, 4), [
    ["daemon", "config", "set", "daemon.agentProfiles", '[{"name":"Opus 9.1","provider":"claude","model":"claude-opus-9-1"}]'],
    ["daemon", "config", "set", "agents.providers.claude.shownModels", '["claude-opus-9-1"]'],
    ["reload"],
  ]);
});

test("모델 자료 수집은 Git Bash 밖에서도 열리는 폴더를 낸다", only, () => {
  // 모델은 위에서 맞춘 상태 파일에서 읽는다. 받지 못한 문서는 「없음」으로 적으므로 네트워크가 없어도 된다.
  const result = run(BASH, [join(HOME, ".claude/skills/claude-update-check/collect.sh")], { env: { TMPDIR: HOME } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(result.stdout.trim(), "INDEX.txt"), "utf8").trim().split("\n").length, 18);
});

test("리뷰 평가의 표본 레포는 다시 만들 수 있다", only, () => {
  // git 의 객체 파일은 읽기 전용이라 그대로는 지워지지 않는다.
  const repo = join(HOME, "eval-repo");
  mkdirSync(repo);
  git(repo, "init", "-q");
  for (const text of ["하나", "둘"]) {
    writeFileSync(join(repo, "a.txt"), `${text}\n`);
    git(repo, "add", ".");
    git(repo, "commit", "-qm", text);
  }
  writeFileSync(join(SCRIPTS, "agent-eval/cases.json"), JSON.stringify({ review: [{ id: "A", repo, commit: "HEAD", edits: [["a.txt", "둘", "셋"]], bugs: ["틀림"] }] }));
  const temp = join(HOME, "eval-tmp");
  mkdirSync(temp);
  for (let i = 0; i < 2; i++) {
    const result = py("agent-eval/mk.py", [], { env: { TMPDIR: temp } });
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(git(join(temp, "agent-eval/A"), "show", "HEAD:a.txt"), "셋");
});
