// dispatch-board 의 서버 코드가 이 운영체제에서 도는지. 포트·서버·워크트리는 진짜 프로세스와 git 으로 본다.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { scheduledJobs } from "../../lib/profile.mjs";
import { REPO } from "../fakes.mjs";
import { BIN, command, context, HOME, load, put, WINDOWS } from "./setup.mjs";

const SHARE = join(HOME, ".local/share/agent-core");
const LINUX = process.platform === "linux";
// 워크트리 샌드박스 안에서는 setuid 인 ps 를 실행할 수 없다.
const NO_PS = !WINDOWS && spawnSync("ps", ["-p", "1"]).error && "여기서는 ps 를 실행할 수 없다";
const HOUR_AGO = new Date(Date.now() - 3_600_000).toISOString();
// 홈에 든 한글을 lsof 가 \\x 로 바꿔 내지 않게 한다.
process.env.LC_ALL = "C.UTF-8";
for (const key of Object.keys(process.env)) if (/^(GIT_|PASEO_)/.test(key)) delete process.env[key];

// 데이터 파일을 지켜보는 watch 는 플러그인이 내려갈 때까지 열려 있다. 그것이 테스트가 끝나는 것을 막지 않게 한다.
const { watch } = fs;
fs.watch = (...args) => watch(...args).unref();
syncBuiltinESMExports();

if (WINDOWS) {
  mkdirSync(join(SHARE, "bin"), { recursive: true });
  // rustup 의 설정은 임시 홈이 아니라 쓰는 사람의 홈에 있다.
  execFileSync("rustc", ["--edition", "2024", "-C", "debuginfo=0", "-o", join(SHARE, "bin/win-procs.exe"), join(REPO, "bin/win-procs.rs")], { env: { ...process.env, USERPROFILE: userInfo().homedir } });
}
const server = (name) => load(`dispatch-board/server/${name}.ts`);
const { openPaths, fullPath, samePath } = await server("paths");
openPaths(context("dispatch-board"));

const children = [];
after(() => children.forEach((child) => child.kill()));
function start(file, args, options) {
  const child = spawn(file, args, { stdio: ["ignore", "pipe", "inherit"], ...options, env: { ...process.env, ...options.env } });
  children.push(child);
  return child;
}
const SERVE = "require('node:http').createServer().listen(Number(process.env.PORT ?? 0), '127.0.0.1', function () { console.log(this.address().port) })";
/** 포트를 열고 기다리는 진짜 서버. */
async function serve(cwd, env = {}, ...args) {
  mkdirSync(cwd, { recursive: true });
  const child = start(process.execPath, ["-e", SERVE, ...args], { cwd, env });
  return { child, port: Number(String((await once(child.stdout, "data"))[0])) };
}
const alive = ({ child }) => child.exitCode === null && child.signalCode === null;
const until = async (ok) => {
  for (let tries = 0; !(await ok()); tries++) {
    assert.ok(tries < 200, "시간 초과");
    await new Promise((wait) => setTimeout(wait, 50));
  }
};

/** 데몬 API 대역. 세션과 워크스페이스 목록을 그대로 준다. */
const daemon = ({ agents = [], workspaces = [], ...rest }) => ({
  agents: { list: async () => ({ entries: agents.map((agent) => ({ agent })) }), ref: (id) => ({ refresh: async () => ({ agent: agents.find((a) => a.id === id) }) }) },
  workspaces: { list: async () => ({ entries: workspaces }), ref: (id) => ({ refresh: async () => workspaces.find((w) => w.id === id) ?? null }) },
  ...rest,
});

test("gh 는 설치된 래퍼로 부르고, 레포를 주면 GH_REPO 로 넘긴다", async () => {
  delete process.env.GH_REPO;
  command(join(SHARE, "bin/gh"), 'console.log("wrapper", process.env.GH_REPO ?? "none", ...process.argv.slice(2));');
  const { cli } = await server("exec");
  assert.equal(await cli("gh", ["api", "graphql"], { repo: "octo/r" }), "wrapper octo/r api graphql\n");
  assert.equal(await cli("gh", ["pr", "list"]), "wrapper none pr list\n");
});

test("소유자별로 나누고 순서를 지킨다", async () => {
  const { groupByOwner } = await server("exec");
  assert.deepEqual(groupByOwner(["acme/a", "octo/b", "Acme/c"], (slug) => slug.split("/")[0]), [["acme/a", "Acme/c"], ["octo/b"]]);
});

test("홈 폴더 아래에서 띄운 서버의 포트·폴더·명령줄·환경 변수를 읽는다", async () => {
  const { listDevServers, readEnv, commandOf, winProcs } = await server("ports");
  const cwd = join(HOME, "서버 폴더");
  const inside = await serve(cwd, { PASEO_TERMINAL_ID: "t-1" }, "storybook");
  const outside = await serve(REPO);
  const { servers } = await listDevServers();
  assert.deepEqual(servers.find((s) => s.port === inside.port), { port: inside.port, pid: inside.child.pid, command: LINUX ? "MainThread" : "node", cwd }); // Linux 의 lsof 는 스레드 이름을 낸다.
  assert.ok(!servers.some((s) => s.port === outside.port));
  if (!NO_PS) assert.match(await commandOf(inside.child.pid), /storybook/);
  if (!NO_PS && !LINUX) assert.deepEqual(await readEnv(inside.child.pid, "PASEO_TERMINAL_ID", "PASEO_NONE"), ["t-1", null]);
  if (WINDOWS) assert.ok((await winProcs()).every((found) => !("env" in found)), "환경 변수가 함께 나왔다");
  inside.child.kill();
  await once(inside.child, "exit");
  assert.ok(!(await listDevServers()).servers.some((s) => s.port === inside.port));
  assert.deepEqual(await readEnv(inside.child.pid, "PASEO_TERMINAL_ID"), [null]);
});

/** Windows 의 win-procs 가 낸 목록(found)을 change 로 고쳐 주는 동안 run 을 돌린다. */
async function withWinProcs(change, run) {
  const path = join(SHARE, "bin/win-procs");
  command(path, `
    import { execFileSync } from "node:child_process";
    const args = process.argv.slice(2);
    const found = JSON.parse(execFileSync(${JSON.stringify(`${path}.exe`)}, args, { encoding: "utf8", maxBuffer: 1e8 }));
    ${change}
    console.log(JSON.stringify(found));`);
  const { PATHEXT } = process.env;
  process.env.PATHEXT = `.CMD;${PATHEXT}`; // 옆의 .exe 보다 먼저 찾는다.
  try {
    await run();
  } finally {
    process.env.PATHEXT = PATHEXT;
  }
}

test("보관된 세션이 남긴 서버만 끈다", { skip: NO_PS || (LINUX && "ps 가 환경 변수를 내지 않는다") }, async () => {
  const { findLeftoverServers, stopLeftoverServers } = await server("leftover-servers");
  const agents = [
    { id: "s-done", status: "idle", archivedAt: HOUR_AGO, workspaceId: "s-w1" },
    { id: "s-child", status: "idle", archivedAt: HOUR_AGO, workspaceId: "s-w2", parentAgentId: "s-live" },
    { id: "s-live", status: "idle", archivedAt: null, workspaceId: "s-w3" },
    { id: "s-now", status: "idle", archivedAt: new Date().toISOString(), workspaceId: "s-w4" },
  ];
  const paseo = daemon({ agents, workspaces: [{ id: "s-w3" }] });
  const cwd = join(HOME, "남은 서버");
  const left = await serve(cwd, { PASEO_AGENT_ID: "s-done", PASEO_WORKSPACE_ID: "s-w1" });
  const terminal = await serve(cwd, { PASEO_WORKSPACE_ID: "s-w1" });
  const kept = [
    await serve(cwd, { PASEO_AGENT_ID: "s-child" }), // 살아 있는 상위 세션이 쓸 수 있다.
    await serve(cwd, { PASEO_AGENT_ID: "s-live" }),
    await serve(cwd, { PASEO_AGENT_ID: "s-now" }),
    await serve(cwd, { PASEO_AGENT_ID: "s-unknown" }),
    await serve(cwd),
  ];
  const pids = (found) => found.map((s) => s.pid).sort();
  assert.deepEqual(pids(await findLeftoverServers(paseo)), pids([left.child, terminal.child]));
  await stopLeftoverServers(paseo);
  await until(() => !alive(left) && !alive(terminal));
  assert.ok(kept.every(alive), "남겨야 할 서버를 껐다");
  assert.deepEqual(await findLeftoverServers(paseo), []);
  if (!WINDOWS) return;
  // 주인을 알아보는 사이 같은 번호를 다른 프로세스가 받았다.
  const reused = await serve(cwd, { PASEO_AGENT_ID: "s-done" });
  await withWinProcs('if (args.includes("--pid") && !args.includes("--env")) for (const p of found) p.started += 1;', async () => {
    assert.deepEqual(pids(await findLeftoverServers(paseo)), [reused.child.pid]);
    await stopLeftoverServers(paseo);
  });
  await new Promise((wait) => setTimeout(wait, 500));
  assert.ok(alive(reused), "다른 프로세스가 된 번호를 껐다");
});

const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
const repo = join(HOME, "repos", "app");
const worktrees = join(HOME, ".paseo", "worktrees", "r1");
function makeRepo() {
  if (existsSync(repo)) return;
  mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "-q", "--bare", join(HOME, "origin.git")]);
  git(repo, "init", "-q", "-b", "main");
  put(join(repo, ".gitignore"), "node_modules\n.env\n");
  put(join(repo, "src", "a.txt"), "a\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "처음");
  git(repo, "remote", "add", "origin", join(HOME, "origin.git"));
  git(repo, "push", "-q", "origin", "main");
}
function worktree(name) {
  makeRepo();
  const dir = join(worktrees, name);
  git(repo, "worktree", "add", "-q", "-b", name, dir, "origin/main");
  put(join(dir, ".env"), "A=1\n");
  put(join(dir, "node_modules", "pkg", "index.js"), "");
  return dir;
}

test("끝난 하위 세션의 워크트리만 치우고, 쓰는 중이거나 커밋 안 한 작업이 있으면 남긴다", { skip: NO_PS }, async () => {
  const { findLeftoverWorktrees, removeLeftoverWorktrees } = await server("leftover-worktrees");
  const names = ["a1", "a1b", "named", "dirty", "ahead", "live", "top", "sub"];
  const [a1, a1b, named, dirty, ahead, live, top, sub] = names.map(worktree);
  // 끝난 워크트리의 node_modules 는 바깥 폴더로 이어진 연결과 긴 경로를 품는다. 연결 너머는 남아야 한다.
  const shared = put(join(HOME, "공용", "keep.txt"), "남음");
  symlinkSync(join(HOME, "공용"), join(a1, "node_modules", "linked"), "junction");
  put(join(a1, "node_modules", ...Array(8).fill("d".repeat(40)), "deep.js"), "");
  start(process.execPath, ["-e", "setInterval(() => {}, 1e6)"], { cwd: join(a1b, "src") });
  start(process.execPath, ["-e", "setInterval(() => {}, 1e6)", WINDOWS ? join(named, "src").replaceAll("\\", "/").toUpperCase() : join(named, "src")], { cwd: HOME });
  put(join(dirty, "새 파일.txt"), "");
  put(join(ahead, "b.txt"), "b\n");
  git(ahead, "add", "b.txt");
  git(ahead, "commit", "-qm", "푸시 안 함");
  // 서브모듈 안의 커밋이 푸시됐는지는 알 수 없다.
  git(sub, "init", "-q", "lib");
  git(join(sub, "lib"), "commit", "-q", "--allow-empty", "-m", "안");
  git(sub, "-c", "advice.addEmbeddedRepo=false", "add", "lib");
  git(sub, "commit", "-qm", "서브모듈");
  git(sub, "push", "-q", "origin", "sub");
  // 앞선 점검이 지우다 만 것.
  const removing = join(HOME, ".paseo", "worktrees", ".removing");
  if (WINDOWS) put(join(removing, "left", "node_modules", "a.js"), "");
  const workspaces = names.map((name) => ({ id: `w-${name}`, workspaceKind: "worktree", workspaceDirectory: name === "a1" ? join("~", ".paseo", "worktrees", "r1", name) : join(worktrees, name) }));
  const agents = names.map((name) => ({ id: name, status: "idle", cwd: join(worktrees, name), workspaceId: `w-${name}`, archivedAt: name === "live" ? null : HOUR_AGO, parentAgentId: name === "top" ? null : "parent" }));
  const paseo = daemon({ agents, workspaces });
  // 데몬은 워크스페이스나 폴더로 걸러 준다.
  paseo.agents.list = async ({ filter }) => ({ entries: agents.filter((a) => a.workspaceId === filter.workspaceId || a.cwd === filter.cwd).map((agent) => ({ agent })) });

  await until(async () => (await findLeftoverWorktrees(paseo)).length === 4); // 띄운 프로세스가 목록에 나올 때까지
  const found = await findLeftoverWorktrees(paseo);
  assert.deepEqual(found.map(({ dir, unsaved }) => [dir, unsaved]), [[a1, false], [dirty, true], [ahead, true], [sub, false]]);
  if (WINDOWS) {
    // 셸이나 개발 도구가 어디를 쓰는지 읽을 수 없으면 아무것도 지우지 않는다.
    await withWinProcs('for (const p of found) if (p.command?.includes("setInterval")) p.cwd = null;', () => removeLeftoverWorktrees(paseo));
    for (const dir of [a1, dirty, ahead]) assert.ok(existsSync(join(dir, "node_modules")), dir);
  }
  await removeLeftoverWorktrees(paseo);
  assert.ok(!existsSync(a1) && !existsSync(`${a1}.removing`));
  if (WINDOWS) assert.deepEqual(readdirSync(removing), []);
  assert.equal(readFileSync(shared, "utf8"), "남음");
  assert.ok(!git(repo, "worktree", "list", "--porcelain").split("\n").some((line) => line.endsWith("/a1")), "git 에 기록이 남았다");
  for (const dir of [dirty, ahead]) assert.ok(existsSync(join(dir, ".env")) && !existsSync(join(dir, "node_modules")), dir);
  assert.ok(existsSync(join(dirty, "새 파일.txt")) && existsSync(join(ahead, "b.txt")));
  for (const dir of [a1b, named, live, top, sub]) assert.ok(existsSync(join(dir, "node_modules", "pkg", "index.js")), dir);
});

test("Windows: 목록으로는 알 수 없어도 파일을 연 프로세스가 있으면 워크트리를 하나도 지우지 않는다", { skip: !WINDOWS && "파일을 열어도 폴더를 지울 수 있다" }, async () => {
  const { removeLeftoverWorktrees } = await server("leftover-worktrees");
  const dir = worktree("opened");
  const child = start(process.execPath, ["-e", "require('node:fs').openSync(process.env.OPENED); console.log(1); setInterval(() => {}, 1e6)"], { cwd: HOME, env: { OPENED: join(dir, "src", "a.txt") } });
  await once(child.stdout, "data");
  const agents = [{ id: "opened", status: "idle", cwd: dir, workspaceId: "w-opened", archivedAt: HOUR_AGO, parentAgentId: "parent" }];
  const paseo = daemon({ agents, workspaces: [{ id: "w-opened", workspaceKind: "worktree", workspaceDirectory: dir }] });
  await removeLeftoverWorktrees(paseo);
  for (const path of [".env", "src/a.txt", "node_modules/pkg/index.js"]) assert.ok(existsSync(join(dir, path)), path);
  assert.equal(git(dir, "status", "--porcelain"), "");
  child.kill();
  await once(child, "exit");
  await removeLeftoverWorktrees(paseo);
  assert.ok(!existsSync(dir));
});

test("package.json 의 dev 를 로그인 셸로 켜고 그 포트를 찾아낸다", { skip: NO_PS || (LINUX && "zsh 와 환경 변수를 내는 ps 가 없다") }, async (t) => {
  const { startApp, getAppServers, stopApp } = await server("app-servers");
  command(join(HOME, ".local/bin/paseo"), "console.log('[]')");
  if (!WINDOWS) command(join(BIN, "paseo"), "console.log('[]')");
  const dir = join(HOME, "repos", "web");
  put(join(dir, "package.json"), JSON.stringify({ scripts: { dev: "node server.js" } }));
  put(join(dir, "server.js"), SERVE);
  const terminals = [];
  const paseo = daemon({});
  paseo.workspaces.ref = () => ({
    refresh: async () => ({ workspaceDirectory: dir }),
    terminals: {
      list: async () => ({ entries: terminals }),
      create: async ({ name, command, args }) => {
        const child = start(command, args, { cwd: dir, env: { PASEO_TERMINAL_ID: "t-dev" }, detached: !WINDOWS, stdio: "ignore" });
        terminals.push({ id: "t-dev", name, child });
      },
    },
  });
  const stop = async () => {
    const [terminal] = terminals.splice(0);
    if (!WINDOWS) return process.kill(-terminal.child.pid);
    // Paseo 처럼 그 터미널에서 뜬 것을 모두 끈다. Git Bash 가 띄운 것은 부모가 끊겨 있어 프로세스 트리로는 찾지 못한다.
    const { winProcs } = await server("ports");
    for (const { pid, env } of await winProcs("--env", "PASEO_TERMINAL_ID")) if (env?.PASEO_TERMINAL_ID === "t-dev") process.kill(pid);
  };
  t.after(() => terminals.length && stop());
  paseo.terminals = { ref: () => ({ kill: stop }) };
  const target = { workspaceId: "w", name: "dev" };
  assert.equal((await getAppServers(paseo, "w")).apps[0].state, "off");
  const { port, failed } = await startApp(paseo, target);
  assert.equal(failed, null);
  assert.ok(port > 0);
  assert.deepEqual((await getAppServers(paseo, "w")).apps.map(({ name, state, outside }) => [name, state, outside]), [["dev", "on", false]]);
  await stopApp(paseo, target);
  await until(async () => (await getAppServers(paseo, "w")).apps[0].state === "off");
  // 세션이 터미널이나 명령으로 직접 띄운 서버도 알아본다.
  const own = await serve(dir);
  assert.deepEqual((await getAppServers(paseo, "w")).apps.map(({ port, outside }) => [port, outside]), [[own.port, true]]);
});

test("다른 세션이 끝나기를 기다리는 세션은 일하는 중으로 본다", { skip: !WINDOWS && spawnSync("sqlite3", ["-version"]).error && "sqlite3 가 없다" }, async () => {
  mkdirSync(join(HOME, ".paseo"), { recursive: true });
  const db = new DatabaseSync(join(HOME, ".paseo", "paseo.db"));
  db.exec("CREATE TABLE agent_subscriptions (subscriber_agent_id TEXT, target_agent_id TEXT, target_server_id TEXT)");
  db.exec("INSERT INTO agent_subscriptions VALUES ('waits', 'busy', NULL), ('other-host', 'busy', 'srv'), ('over', 'done', NULL)");
  db.close();
  const { findWatchingIds } = await server("watch");
  const agents = [["waits", "idle"], ["other-host", "idle"], ["over", "idle"], ["busy", "running"], ["done", "idle"]].map(([id, status]) => ({ id, status, archivedAt: null }));
  assert.deepEqual([...(await findWatchingIds(daemon({}), agents))], ["waits"]);
});

test("PR 웹훅 전달기를 붙이고, 내려갈 때 gh 가 띄운 프로세스까지 끈다", async () => {
  const beat = join(HOME, "beat");
  command(join(SHARE, "bin/gh"), `
    import { spawn } from "node:child_process";
    if (process.argv[2] === "api") console.log(7);
    else {
      spawn(process.execPath, ["-e", ${JSON.stringify(`setInterval(() => require("node:fs").writeFileSync(${JSON.stringify(beat)}, String(Date.now())), 50)`)}], { stdio: "ignore" });
      console.log("Forwarding Webhook events");
    }`);
  const { startPrWebhooks, forwardRepos, isForwarded } = await server("pr-webhook");
  const nothing = () => {};
  const stop = startPrWebhooks({ onPr: nothing, onConnect: nothing, onDisconnect: nothing, onDependabotPr: nothing, onWorkflowRun: nothing });
  forwardRepos(["octo/r"]);
  await until(() => isForwarded("octo/r") && existsSync(beat));
  stop();
  await new Promise((wait) => setTimeout(wait, 1500));
  const last = statSync(beat).mtimeMs;
  await new Promise((wait) => setTimeout(wait, 500));
  assert.equal(statSync(beat).mtimeMs, last, "아직 돌고 있다");
});

test("Tailscale 의 https 연결을 읽는다", { skip: NO_PS }, async () => {
  command(join(SHARE, "bin/tailscale"), `
    const serve = process.argv.includes("serve");
    console.log(JSON.stringify(serve ? { TCP: { 13105: { HTTPS: true } }, Web: { "pc.example.com:13105": { Handlers: { "/": { Proxy: "http://127.0.0.1:3105" } } } } } : { BackendState: "Running", Self: { DNSName: "pc.example.com." }, CertDomains: ["pc.example.com"] }));`);
  const { tailscaleStatus } = await server("tailscale");
  assert.deepEqual(await tailscaleStatus(), { host: "pc.example.com", error: null, serves: [{ httpsPort: 13105, url: "https://pc.example.com:13105/", target: "http://127.0.0.1:3105" }] });
});

test("워크트리 샌드박스는 Windows 에서 감싸지 않는다", async () => {
  const { worktreeSandbox } = await server("sandbox");
  const cwd = worktree("sandboxed");
  assert.equal((await worktreeSandbox({ provider: "claude", cwd }))?.wrap[0], WINDOWS ? undefined : "/usr/bin/sandbox-exec");
});

test("워크트리에서 연 세션도 원본 레포의 프로젝트로 본다", async () => {
  const { resolveProject, listRepoCandidates } = await server("projects");
  const { settings } = await server("settings");
  makeRepo();
  assert.equal(settings.reposDir, join(HOME, "repos"));
  assert.deepEqual(await listRepoCandidates(daemon({})), [repo]);
  const projects = [{ id: "other", name: "다른 것", main: join(HOME, "repos", "web"), subs: [] }, { id: "app", name: "앱", main: repo, subs: [] }];
  assert.equal(await resolveProject(projects, worktree("project")), "app");
  assert.equal(await resolveProject(projects, join(worktrees, "지워진 것", "src")), "app");
});

test("「기타」로 정한 카드는 기타 폴더에서 워크트리 없이 연다", async () => {
  const { agentTools } = await server("agent-tools");
  const { getBoard } = await server("board");
  const { startCardSession } = await server("sessions");
  const dir = join(HOME, "scratch");
  const opened = [];
  const agents = { create: async (options) => (opened.push(options), { id: `other-${opened.length}` }) };
  const paseo = daemon({});
  paseo.workspaces.create = async (options) => (opened.push(options.source), { agents });
  const tools = agentTools([]);
  const call = async (name, input) => (await tools.find((tool) => tool.name === name).execute(input, { paseo, agent: { id: "me" } })).text;
  const card = async (title) => (await getBoard(paseo)).cards.find((c) => c.title === title);
  assert.match(await call("board_list", {}), /other\(미분류\)/);
  await call("board_add", { title: "레포 없는 일", body: "", column: "todo", project: "other" });
  const added = await card("레포 없는 일");
  assert.deepEqual([added.project, added.projectManual], [null, true]);
  assert.match(await call("board_list", { project: "other" }), /레포 없는 일 .*프로젝트: other/);
  // 예약은 기타 폴더를 적어 둔다.
  await call("board_update", { id: added.id, startAt: new Date(Date.now() + 3_600_000).toISOString(), isolation: "worktree" });
  const { at: _at, ...scheduled } = (await card("레포 없는 일")).scheduledStart;
  assert.deepEqual(scheduled, { cwd: dir, isolation: "directory", project: null });
  // 없던 폴더를 만들고, 워크트리로 달라고 해도 폴더 그대로 연다.
  assert.equal(existsSync(dir), false);
  const { board } = await startCardSession(paseo, { cardId: added.id, cwd: repo, isolation: "worktree", base: { kind: "pr", number: 1 }, prompt: "해 줘", project: null });
  assert.equal(existsSync(dir), true);
  assert.deepEqual(opened[0], { kind: "directory", path: dir, projectId: undefined });
  // 폴더가 어느 프로젝트의 레포여도 그 프로젝트 안내가 붙지 않는다.
  const { saveProjects, withProjectPrompt } = await server("projects");
  await saveProjects([{ id: "app", name: "앱", main: dir, subs: [] }]);
  const request = { agentId: "first", cwd: dir };
  assert.match((await withProjectPrompt(paseo, request)).appendSystemPrompt[0], /「앱」/);
  assert.equal(await withProjectPrompt(paseo, { ...request, metadata: opened[1].metadata }), undefined);
  await saveProjects([]);
  const linked = board.cards.find((c) => c.id === added.id);
  assert.deepEqual([linked.sessionId, linked.project, linked.projectManual], ["other-2", null, true]);
});

test("레포 목록에 폴더를 더하고 빼며, 프로젝트가 쓰는 레포는 빼지 않는다", async () => {
  const { editRepoList, listRepos, saveProjects } = await server("projects");
  makeRepo();
  const paseo = daemon({});
  const far = join(HOME, "먼 곳", "blog");
  mkdirSync(join(far, "src"), { recursive: true });
  execFileSync("git", ["init", "-q", far]);
  const lists = async () => listRepos(paseo);
  assert.deepEqual(await lists(), { repos: [repo], hidden: [] });
  // 따옴표가 붙은 경로나 레포 안의 폴더를 줘도 레포 하나로 적는다.
  await Promise.all([editRepoList({ path: `"${far}"`, action: "add" }), editRepoList({ path: join(far, "src"), action: "add" })]);
  const added = (await lists()).repos.find((p) => samePath(p, far));
  assert.ok(added);
  assert.equal((await lists()).repos.length, 2);
  await assert.rejects(editRepoList({ path: join(HOME, "먼 곳"), action: "add" }), /git 레포가 아닙니다/);
  // 뺀 뒤 폴더가 지워졌어도 다시 넣어 뺀 목록에서 없앤다.
  const gone = join(HOME, "먼 곳", "지워진 것");
  await editRepoList({ path: gone, action: "remove" });
  assert.deepEqual((await lists()).hidden, [gone]);
  await editRepoList({ path: gone, action: "add" });
  assert.deepEqual([(await lists()).hidden, (await lists()).repos.length], [[], 2]);
  // 저절로 찾은 레포도 뺄 수 있고, 다시 넣을 수 있다.
  await editRepoList({ path: repo, action: "remove" });
  assert.deepEqual((await lists()).hidden, [repo]);
  assert.deepEqual((await lists()).repos, [added]);
  await editRepoList({ path: repo, action: "add" });
  assert.deepEqual((await lists()).hidden, []);
  await saveProjects([{ id: "blog", name: "블로그", main: added, subs: [] }]);
  await assert.rejects(editRepoList({ path: added, action: "remove" }), /「블로그」/);
  await saveProjects([]);
  await editRepoList({ path: added, action: "remove" });
  assert.deepEqual((await lists()).repos, [repo]);
  rmSync(fullPath("~/.paseo/plugin-data/dispatch-board/board-repos.json"));
});

test("도구로 프로젝트를 만들고 고치고 지운다", async () => {
  const { agentTools } = await server("agent-tools");
  const { loadProjects, saveProjects } = await server("projects");
  makeRepo();
  const tools = agentTools([]);
  const call = async (name, input = {}) => (await tools.find((tool) => tool.name === name).execute(input, { paseo: daemon({}) })).text;
  assert.ok((await call("projects_list")).endsWith(`프로젝트에 없는 레포: ${repo}`));
  // 한꺼번에 불러도 서로 덮지 않고, 워크트리를 줘도 원본 레포로 적는다.
  await Promise.all([call("projects_save", { name: "앱", main: worktree("tool") }), call("projects_save", { name: "둘째", main: repo, index: 0 })]);
  const saved = await loadProjects();
  const app = saved.find((p) => p.name === "앱");
  assert.equal(saved.length, 2);
  assert.notEqual(saved[0].id, saved[1].id);
  assert.deepEqual([app.main, app.subs], [repo, []]);
  await call("projects_save", { id: app.id, name: "앱 2", index: 0 });
  assert.deepEqual((await loadProjects())[0], { ...app, name: "앱 2" });
  await assert.rejects(call("projects_save", { name: "둘째", main: repo }), /이미 있습니다/);
  await assert.rejects(call("projects_save", { name: "셋째", main: HOME }), /git 레포가 아닙니다/);
  await assert.rejects(call("projects_save", { name: "셋째" }), /name 과 main/);
  // 화면의 저장과 겹쳐도 도구가 더한 것이 남는다.
  await Promise.all([saveProjects(saved), call("projects_save", { name: "셋째", main: repo })]);
  assert.deepEqual((await loadProjects()).map((p) => p.name).sort(), ["둘째", "셋째", "앱"]);
  for (const { id } of await loadProjects()) await call("projects_delete", { id });
  assert.deepEqual(await loadProjects(), []);
  // 깨진 파일은 덮지 않는다.
  const file = put(fullPath("~/.paseo/plugin-data/dispatch-board/board-projects.json"), "{ 깨짐");
  await assert.rejects(call("projects_save", { name: "앱", main: repo }), /저장하지 않았습니다/);
  assert.equal(readFileSync(file, "utf8"), "{ 깨짐");
  rmSync(file);
});

test("도구로 분배 계획을 읽고 세션 보관을 풀며, 볼 배포가 없으면 그렇다고 한다", async () => {
  const { agentTools } = await server("agent-tools");
  const { planDir } = await server("plans");
  const tools = agentTools([]);
  const call = async (name, input = {}, paseo = daemon({})) => (await tools.find((tool) => tool.name === name).execute(input, { paseo })).text;
  assert.equal(await call("plans_list"), "분배 계획이 없습니다.");
  const file = put(join(planDir(), "결제.md"), "목표: 결제 정리\n\n| ID | 제목 | 의존 | PR | 상태 |\n| --- | --- | --- | --- | --- |\n| A | 버튼 | | https://github.com/o/r/pull/3 | 머지됨 |\n| B | 폼 | A | | 진행 |\n");
  assert.match(await call("plans_list"), /^- 결제: 결제 정리 \(작업 2개: 머지됨 1, 진행 1,/);
  assert.match(await call("plans_list", { name: "결제" }), /- A 버튼 \[머지됨\] PR: https:\/\/github\.com\/o\/r\/pull\/3,.*\n- B 폼 \[진행\] PR: 없음, 세션: 없음, 의존: A$/);
  rmSync(file);
  assert.match(await call("deploy_status", { refresh: false }), /볼 배포 대상이 설정에 없습니다/);
  const agent = { id: "a", archivedAt: "2026-01-01T00:00:00Z" };
  const ref = () => ({ refresh: async () => ({ agent }), unarchive: async () => void (agent.archivedAt = null) });
  assert.match(await call("session_unarchive", { agentId: "a" }, { agents: { ref } }), /보관을 풀었습니다/);
  assert.match(await call("session_unarchive", { agentId: "a" }, { agents: { ref } }), /보관돼 있지 않습니다/);
});

test("세션이 적은 경로를 절대 경로로 바꾼다", () => {
  assert.equal(fullPath("~/a/b.html"), join(HOME, "a", "b.html"));
  assert.equal(fullPath("b", join(HOME, "a")), join(HOME, "a", "b"));
  assert.ok(samePath(HOME, HOME) && !samePath(HOME, join(HOME, "a")));
  if (!WINDOWS) return assert.equal(fullPath("/c/a"), "/c/a");
  assert.equal(fullPath("/c/Users/runner/a.html"), "C:\\Users\\runner\\a.html");
  assert.equal(fullPath("C:/Users/runner"), "C:\\Users\\runner");
  assert.ok(samePath("c:/Repo", "C:\\repo\\"));
});

test("화면과 함께 쓰는 경로 함수는 어느 컴퓨터의 경로든 받는다", async () => {
  const { fileName, pathWithin, repoName, shortHome } = await load("dispatch-board/shared/paths.ts");
  for (const [path, name] of [["/a/b.ts", "b.ts"], ["/a/b/", "b"], ["C:\\a\\b.ts", "b.ts"], ["C:/a/b\\", "b"], ["~\\a\\b", "b"], ["/a/b\\c", "b\\c"]]) assert.equal(fileName(path), name, path);
  for (const cwd of ["/Users/runner/repos/app", "/Users/runner/repos/app/.claude/worktrees/x/src", "C:\\Users\\runner\\repos\\app", "C:\\Users\\runner\\repos\\app\\.claude\\worktrees\\x"]) assert.equal(repoName(cwd), "app", cwd);
  assert.deepEqual(["/Users/runner/a", "C:\\Users\\runner\\a", "/opt/Users/runner"].map(shortHome), ["~/a", "~\\a", "/opt/Users/runner"]);
  assert.equal(pathWithin("/a/b/c", "/a/"), "b/c");
  assert.equal(pathWithin("/a", "/a"), "");
  assert.equal(pathWithin("/ab", "/a"), null);
  assert.equal(pathWithin("/A/b", "/a"), null);
  assert.equal(pathWithin("c:\\Repo\\src\\a.ts", "C:/repo"), "src/a.ts");
});

test("답변에 적힌 HTML 파일을 찾아 레포 안의 자산만 실어 준다", async (t) => {
  const { htmlPathsIn } = await load("dispatch-board/shared/html-file.ts");
  assert.deepEqual(htmlPathsIn("`~/a.html` (C:\\b\\c.html) [보기](C:/d/e.htm) https://x.y/z.html"), ["~/a.html", "C:\\b\\c.html", "C:/d/e.htm"]);
  makeRepo();
  /** 같은 파일을 Windows 의 네트워크 폴더로 적은 것. */
  const share = (path) => `\\\\localhost\\${path.replace(":", "$")}`;
  put(join(repo, "out", "style.css"), "body { color: red }");
  put(join(HOME, "밖.css"), "body { color: blue }");
  const page = put(join(repo, "out", "page.html"), '<link rel="stylesheet" href="style.css"><link rel="stylesheet" href="/out/style.css"><link rel="stylesheet" href="../../../밖.css">' + `<link rel="stylesheet" href="${share(join(HOME, "밖.css"))}">`);
  const { readHtmlFile, appendHtmlCards } = await server("html-file");
  const { html } = await readHtmlFile({ path: page });
  assert.equal(html.match(/color: red/g).length, 2);
  assert.ok(!html.includes("color: blue"));

  const cards = [];
  const paseo = { agents: { ref: () => ({ timeline: { append: async (row) => cards.push(row.data.path) } }) } };
  // 답변의 경로는 빈칸에서 끝나 임시 홈에 둘 수 없다.
  const plain = mkdtempSync(join(tmpdir(), "cards-"));
  t.after(() => rmSync(plain, { recursive: true }));
  const [picked, report] = ["picked.html", "report.html"].map((name) => put(join(plain, name), ""));
  const bash = (path) => (WINDOWS ? path.replaceAll("\\", "/").replace(/^([A-Z]):/, (_, drive) => `/${drive.toLowerCase()}`) : path);
  await appendHtmlCards(paseo, "a", [
    { type: "tool_call", name: "design_pick", detail: { input: { paths: [picked] } } },
    { type: "assistant_message", text: [bash(picked), bash(report), ...(WINDOWS ? [share(report).replaceAll("\\", "/")] : [])].map((path) => `\`${path}\``).join("\n") },
  ]);
  assert.deepEqual(cards, [report]);
});

test("컴포넌트를 esbuild 로 묶어 카드로 띄운다", async () => {
  put(join(HOME, ".paseo/config.json"), JSON.stringify({ plugins: { "dispatch-board": { path: join(REPO, ".build/core/dispatch-board") } } }));
  const dir = join(HOME, "컴포넌트");
  const stub = "export const jsx = 1, jsxs = 1, Fragment = 1, createElement = 1, createRoot = 1;";
  for (const file of ["react/index.js", "react/jsx-runtime.js", "react-dom/client.js"]) put(join(dir, "node_modules", file), stub);
  const entry = put(join(dir, "badge.tsx"), 'export const Badge = ({ tone }: { tone: "red" | "blue" }) => <b className={`묶음 ${tone}`} />;');
  const { componentPlayground } = await server("playground");
  const rows = [];
  const paseo = { agents: { ref: () => ({ timeline: { append: async (row) => rows.push(row) }, refresh: async () => null, setMetadata: async () => {} }) } };
  const result = await componentPlayground.execute({ title: "배지", entry, exportName: "Badge" }, { agent: { id: "a" }, paseo });
  assert.ok(!result.isError, result.text);
  assert.deepEqual(rows[0].data.controls.map(({ name, options }) => [name, options]), [["tone", ["red", "blue"]]]);
});

test("Windows: 줄바꿈이 든 글과 CRLF 파일, 파일 이름에 못 쓰는 글자를 다룬다", { skip: !WINDOWS && "Windows 에만 있는 차이" }, async () => {
  const { updateSchedule } = await server("schedules");
  const updated = [];
  await updateSchedule({ schedules: { update: async (...args) => updated.push(args) } }, { id: "s1", name: "", cron: "0 9 * * *", timezone: "Asia/Seoul", prompt: "첫 줄\n둘째 줄" });
  assert.deepEqual(updated, [["s1", { name: null, prompt: "첫 줄\n둘째 줄", cadence: { type: "cron", expression: "0 9 * * *", timezone: "Asia/Seoul" } }]]);

  const { getEditApprovals } = await server("edit-approval");
  const file = put(join(HOME, "crlf.txt"), "a\r\nb\r\n");
  const pendingPermissions = [{ id: "p", kind: "tool", name: "Edit", input: { file_path: file, old_string: "a\nb", new_string: "c" } }];
  const { items } = await getEditApprovals(daemon({ agents: [{ id: "e", cwd: HOME, pendingPermissions }] }), { agentId: "e" });
  assert.deepEqual([items[0].error, items[0].after], [null, "c\n"]);

  const { attachmentPath } = await server("board");
  assert.ok(attachmentPath("card", { id: "12345678", name: "화면 9:41?.png" }).endsWith("12345678-화면 9_41_.png"));
});

test("Windows: 작업 스케줄러에 등록한 작업의 일정·결과·로그를 목록과 달력에 보인다", { skip: !WINDOWS && "다른 운영체제는 launchd 를 읽는다" }, async (t) => {
  const { listAutomations } = await server("automations");
  const { listRunCalendar } = await server("run-calendar");
  const prefix = `agent-core-test-${process.pid}`;
  const schtasks = (...args) => execFileSync("schtasks", args, { stdio: "ignore" });
  const add = (name, ...args) => {
    schtasks("/create", "/tn", `${prefix}.${name}`, ...args);
    t.after(() => schtasks("/delete", "/tn", `${prefix}.${name}`, "/f"));
  };
  const target = join(HOME, ".claude");
  for (const [path, file] of scheduledJobs(REPO, { provider: "claude", launchdPrefix: prefix }, { home: HOME, target }))
    if (path.includes("routine-catchup")) add("routine-catchup", "/xml", (put(join(SHARE, path), file.content), join(SHARE, path)));
  const script = put(join(target, "scripts/routine-gate/catchup.sh"), "#!/bin/bash\n# 루틴을 다시 돌린다.\n");
  const log = put(join(SHARE, "logs/routine-catchup.log"), "2026-12-30 09:05:01 run-once r1\n2026-12-30 09:20:01 run-once r1 실패: 한글\n");
  add("daily", "/sc", "daily", "/st", "03:30", "/tr", "cmd /c exit 3");
  add("weekly", "/sc", "weekly", "/d", "MON,FRI", "/st", "09:05", "/tr", "cmd /c exit 0");
  schtasks("/change", "/tn", `${prefix}.weekly`, "/disable");
  schtasks("/run", "/tn", `${prefix}.daily`);
  const jobs = async () => Object.fromEntries((await listAutomations()).jobs.filter((job) => job.label.startsWith(prefix)).map((job) => [job.label.slice(prefix.length + 1), job]));
  await until(async () => (await jobs()).daily.lastExit === 3);
  const { daily, weekly, "routine-catchup": catchup } = await jobs();
  assert.deepEqual((await listAutomations()).jobs.map((job) => job.label).filter((label) => !label.startsWith("agent-core")), [], "launchdPrefix 를 정하지 않으면 다른 프로그램의 작업은 보이지 않는다");
  assert.deepEqual([daily.schedule, daily.loaded, daily.running], ["매일 03:30", true, false]);
  assert.deepEqual([weekly.schedule, weekly.loaded, weekly.lastExit], ["매주 월요일 09:05, 매주 금요일 09:05", false, null]);
  assert.deepEqual(
    [catchup.schedule, catchup.loaded, catchup.lastExit, catchup.script, catchup.logPath, catchup.description, catchup.logTail.length],
    ["15분마다", true, null, script, log, "루틴을 다시 돌린다.", 2],
  );

  const calendar = async (from, to) => {
    const { lanes, events } = await listRunCalendar(daemon({}), { from: from.toISOString(), to: to.toISOString() });
    return { lanes: lanes.filter(({ id }) => id.startsWith(prefix)), events: (name) => events.filter(({ lane }) => lane === `${prefix}.${name}`) };
  };
  const past = await calendar(new Date(2026, 11, 30), new Date(2026, 11, 31));
  assert.deepEqual(past.lanes.map(({ source, note }) => [source, note]), [["task-scheduler", null], ["task-scheduler", null], ["task-scheduler", "꺼짐"]]);
  assert.deepEqual(past.events("routine-catchup").filter(({ log }) => log).map(({ at, state }) => [new Date(at).getHours(), state]), [[9, "ok"], [9, "failed"]]);
  const next = await calendar(new Date(), new Date(Date.now() + 86_400_000));
  assert.deepEqual(next.events("daily").map(({ at, state }) => [new Date(at).getHours(), new Date(at).getMinutes(), state]), [[3, 30, "next"]]);
  const [approx] = next.events("routine-catchup");
  assert.deepEqual([approx.state, new Date(approx.at).getMinutes() % 15], ["approx", 5], "작업 스케줄러가 알려 준 다음 실행 시각");
  assert.deepEqual(next.events("weekly"), []);
});
