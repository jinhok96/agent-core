// 정리 스크립트를 임시 홈에서 실제로 돌려 지울 것만 지우는지 본다. 이 컴퓨터의 Docker·패키지 캐시·임시 폴더에 닿지 않게 명령은 가짜를, TMPDIR 는 임시 홈 안을 쓴다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { slash } from "../../lib/platform.mjs";
import { chromePath } from "../../agent/scripts/host.mjs";
import { BASH, CLAUDE, HOME, SCRIPTS, SHARE, WINDOWS, environment, fake, git, py, run, until } from "./home.mjs";

const LOCAL = join(HOME, ".local/bin");
const TEMP = join(HOME, "tmp/T");
for (const dir of [LOCAL, TEMP, join(HOME, "Library/Logs"), join(CLAUDE, "state")]) mkdirSync(dir, { recursive: true });
const write = (path, text = "내용\n", days = 0) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  age(path, days);
};
const age = (path, days) => {
  const when = Date.now() / 1000 - days * 86400;
  utimesSync(path, when, when);
};
for (const name of ["docker", "npm", "yarn", "pnpm"]) fake(name, `echo "${name} $*" >> "$HOME/called"`, LOCAL);
fake("curl", "exit 0", LOCAL);
// Windows 에는 앱이 두는 paseo.cmd 를 놓고 paseo.exe 로 부른다.
if (WINDOWS) writeFileSync(join(LOCAL, "paseo.cmd"), '@type "%USERPROFILE%\\agents.json"\r\n');
else fake("paseo", `cat "$HOME/agents.json"`, LOCAL);
if (!WINDOWS) fake("df", "printf 'head\\ndisk 1 2 99999999\\n'", LOCAL);
// 정리 스크립트는 버려진 크롬을 끈다. 이 컴퓨터의 진짜 프로세스가 보이지 않게 한다.
if (!WINDOWS) fake("ps", "exit 0", LOCAL);
// Windows 는 진짜 win-procs 의 결과에서 시험이 띄우지 않은 크롬을 빼고, 시험이 적어 둔 값(procs.json, 번호마다 바꿀 칸)을 얹는다.
const changes = join(HOME, "procs.json");
writeFileSync(changes, "{}");
writeFileSync(join(HOME, "procs.mjs"), `import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
const changes = JSON.parse(readFileSync(${JSON.stringify(changes)}, "utf8"));
const all = JSON.parse(execFileSync(${JSON.stringify(join(SHARE, "bin/win-procs.exe"))}, { encoding: "utf8", maxBuffer: 1 << 26 }));
console.log(JSON.stringify(all.filter(({ pid, command }) => changes[pid] || !command?.includes("--remote-debugging-port")).map((proc) => ({ ...proc, ...changes[proc.pid] }))));
`);
if (WINDOWS) fake("win-procs", 'node "$HOME/procs.mjs"', LOCAL);

const script = join(SCRIPTS, "disk-cleanup.test.sh");
const DOCKER = "/Applications/Docker.app/Contents/Resources/bin/docker";
const source = readFileSync(join(SCRIPTS, "disk-cleanup.sh"), "utf8");
assert.ok(source.includes(`\ndocker=${DOCKER}\n`));
writeFileSync(script, source.replace(DOCKER, '"$HOME/.local/bin/docker"').replaceAll("$(win-procs)", '$("$HOME/.local/bin/win-procs")'));
const log = join(HOME, WINDOWS ? ".claude/state/disk-cleanup.log" : "Library/Logs/disk-cleanup.log");
const clean = (env = {}) => {
  writeFileSync(log, "");
  const result = run(BASH, [script], { env: { TMPDIR: TEMP, ...env } });
  return { ...result, log: readFileSync(log, "utf8") };
};

const repo = join(HOME, "repos/app");
mkdirSync(repo, { recursive: true });
git(repo, "init", "-q", "-b", "main");
write(join(repo, ".gitignore"), "node_modules\n.next\n.turbo\n");
git(repo, "add", ".");
git(repo, "commit", "-qm", "처음");
run("git", ["init", "-q", "--bare", join(HOME, "origin.git")]);
git(repo, "remote", "add", "origin", join(HOME, "origin.git"));
git(repo, "push", "-q", "origin", "main");
const worktree = (path, branch) => {
  git(repo, "worktree", "add", "-q", "-b", branch.replaceAll(" ", "-"), path);
  return path;
};

test("머지됐고 다시 받을 수 있는 워크트리와 오래된 캐시만 지운다", async () => {
  // gh 가짜는 브랜치 이름을 그대로 낸다. git 브랜치에는 빈 칸을 쓸 수 없어 폴더 이름에만 넣는다.
  fake("gh", `[ -f "$HOME/gh-down" ] && exit 1\nprintf 'merged\\ndirty\\nunpushed\\nbusy\\n'`, LOCAL);
  const at = (name) => join(repo, ".claude/worktrees", name);
  const merged = worktree(at("머지 됨 (1)"), "merged");
  const open = worktree(at("열림"), "open");
  const dirty = worktree(at("미커밋"), "dirty");
  const unpushed = worktree(at("미푸시"), "unpushed");
  const busy = worktree(at("사용 중"), "busy");
  write(join(dirty, "새 파일"));
  git(unpushed, "commit", "-q", "--allow-empty", "-m", "푸시 안 함");
  // pnpm 은 node_modules 에 바깥 폴더를 가리키는 링크를 둔다. 지울 때 따라가면 안 된다.
  const outside = join(HOME, "outside/keep");
  write(outside);
  mkdirSync(join(merged, "node_modules/pkg"), { recursive: true });
  symlinkSync(dirname(outside), join(merged, "node_modules/link"), "junction");
  symlinkSync(dirname(outside), join(merged, "node_modules/pkg/link"), "junction");

  const paseo = (name) => worktree(join(HOME, ".paseo/worktrees/abc", name), `paseo-${name}`);
  const [archived, live, liveInside, child, unknown, archivedDirty] = ["archived", "live", "live-inside", "child", "unknown", "archived-dirty"].map(paseo);
  write(join(archivedDirty, "새 파일"));
  const when = "2026-01-01T00:00:00Z";
  writeFileSync(join(HOME, "agents.json"), JSON.stringify([
    { id: "a", cwd: join(archived, "sub"), archivedAt: when, labels: {} },
    { id: "b", cwd: `~${live.slice(HOME.length)}`, archivedAt: null, labels: {} },
    { id: "c", cwd: live, archivedAt: when, labels: {} },
    { id: "d", cwd: child, archivedAt: when, labels: { "paseo.parent-agent-id": "b" } },
    { id: "f", cwd: liveInside, archivedAt: when, labels: {} },
    { id: "g", cwd: join(liveInside, "sub"), archivedAt: null, labels: {} },
    { id: "e", cwd: archivedDirty, archivedAt: when },
  ]));

  const oldNext = join(repo, "apps/old/.next/cache/x");
  const newNext = join(repo, "apps/new/.next/cache/x");
  const busyNext = join(busy, ".next/x");
  write(oldNext, "", 10);
  write(newNext, "", 1);
  write(busyNext, "", 10);
  const [oldTurbo, newTurbo] = [join(repo, ".turbo/cache/old"), join(repo, ".turbo/cache/new")];
  write(oldTurbo, "", 10);
  write(newTurbo, "", 1);
  const dirs = { oldRun: [join(HOME, ".paseo/ui-diff/old"), 20], newRun: [join(HOME, ".paseo/ui-diff/new"), 5], oldTemp: [join(TEMP, "ui-diff-old"), 20], newTemp: [join(TEMP, "ui-diff-new"), 5], tempWorktree: [join(TEMP, "ui-diff-before"), 20], other: [join(TEMP, "other"), 20] };
  for (const [dir, days] of Object.values(dirs)) {
    write(join(dir, "x"));
    if (dir === dirs.tempWorktree[0]) write(join(dir, ".git"), "gitdir: x\n");
    age(dir, days);
  }

  const sleeper = spawn("node", ["-e", "console.log('on'); setInterval(() => {}, 1000)"], { cwd: join(busy), env: environment(), stdio: ["ignore", "pipe", "inherit"] });
  await once(sleeper.stdout, "data");
  let result;
  try {
    result = clean();
  } finally {
    sleeper.kill();
    await once(sleeper, "close");
  }
  const kept = Object.fromEntries(Object.entries({ merged, open, dirty, unpushed, busy, archived, live, liveInside, child, unknown, archivedDirty, oldNext, newNext, busyNext, oldTurbo, newTurbo, outside, ...Object.fromEntries(Object.entries(dirs).map(([key, [dir]]) => [key, dir])) }).map(([key, path]) => [key, existsSync(path)]));
  assert.deepEqual(kept, {
    merged: false, open: true, dirty: true, unpushed: true, busy: true,
    archived: false, live: true, liveInside: true, child: true, unknown: true, archivedDirty: true,
    oldNext: false, newNext: true, busyNext: true, oldTurbo: false, newTurbo: true, outside: true,
    oldRun: false, newRun: true, oldTemp: false, newTemp: true, tempWorktree: WINDOWS, other: true,
  }, result.log + result.stderr);
  for (const [why, path] of [["미커밋", dirty], ["미푸시", unpushed], ["사용 중", busy], ["미커밋", archivedDirty]]) assert.ok(result.log.includes(`건너뜀(${why}): ${slash(path)}`), result.log);
  assert.doesNotMatch(result.log, /헤드리스 크롬/);
  assert.match(result.log, /완료: -?\d+MB 확보 \(여유 \d+GB\)/);
  assert.deepEqual(readFileSync(join(HOME, "called"), "utf8").trim().split("\n"), ["docker info", "docker builder prune -f --filter until=96h", "docker image prune -a -f --filter until=96h", "docker volume prune -f", "npm cache clean --force", "yarn cache clean", "pnpm store prune"]);
});

test("띄운 스크립트가 없고 접속도 없는 하루 넘은 헤드리스 크롬만 끈다", { skip: WINDOWS && "macOS 에만 있는 길" }, async () => {
  const PORT = "--remote-debugging-port=0";
  const shell = `/x/chrome-headless-shell ${PORT}`;
  // [부모, 떠 있던 시간, 명령줄, lsof 가 내는 접속 상태]
  const cases = {
    orphan: [1, "01-04:40:17", shell, "TST=LISTEN"],
    fullChrome: [1, "15-08:18:46", `/x/Google Chrome --headless=new ${PORT}`, "TST=LISTEN"],
    parentAlive: [500, "01-04:40:17", shell, "TST=LISTEN"],
    young: [1, "23:59:59", shell, "TST=LISTEN"],
    connected: [1, "01-04:40:17", shell, "TST=LISTEN\\nTST=ESTABLISHED"],
    unreadable: [1, "01-04:40:17", shell, ""],
    agentBrowser: [1, "03-00:00:00", `/x/Google Chrome --headless=new ${PORT} --user-data-dir=/t/agent-browser-chrome-1`, "TST=LISTEN"],
    agentBrowserProfile: [1, "03-00:00:00", `/h/.agent-browser/browsers/chrome-1/Google Chrome for Testing --headless=new ${PORT} --user-data-dir=/h/.my-profile`, "TST=LISTEN"],
    windowed: [1, "03-00:00:00", `/x/Google Chrome ${PORT}`, "TST=LISTEN"],
    noPort: [1, "03-00:00:00", "/x/chrome-headless-shell --remote-debugging-pipe", "TST=LISTEN"],
  };
  const procs = Object.fromEntries(Object.keys(cases).map((name) => [name, spawn("sleep", ["60"], { stdio: "ignore" })]));
  const rows = Object.entries(cases).map(([name, [ppid, etime, command]]) => `${procs[name].pid} ${ppid} ${etime} ${command}`);
  const tcp = Object.entries(cases).map(([name, [, , , state]]) => `*"-p ${procs[name].pid} -iTCP"*) printf '${state}\\n';;`);
  fake("ps", `cat <<'E'\n${rows.join("\n")}\nE`, LOCAL);
  fake("lsof", `case "$*" in ${tcp.join(" ")} *"-d cwd"*) echo n/work;; esac`, LOCAL);
  try {
    const { log } = clean();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const ended = Object.keys(procs).filter((name) => procs[name].signalCode);
    assert.deepEqual(ended, ["orphan", "fullChrome"], log);
    assert.equal(log.match(/^헤드리스 크롬 종료\(.+\): \/work$/gm)?.length, 2, log);
  } finally {
    for (const proc of Object.values(procs)) proc.kill();
    fake("ps", "exit 0", LOCAL);
    rmSync(join(LOCAL, "lsof"));
  }
});

test("Windows 의 판정은 하나라도 어긋나거나 읽지 못하면 버려진 크롬으로 보지 않는다", () => {
  const DAY = 86_400_000;
  const now = Date.now();
  const chrome = { ppid: 9999, started: now - 1.5 * DAY, cwd: "C:\\repo\\app", command: '"C:\\x\\chrome.exe" --headless=new --remote-debugging-port=0', ports: [{ address: "127.0.0.1", port: 9222 }], connections: 0 };
  const agentBrowser = chrome.command.replace("C:\\x", "C:\\h\\.agent-browser\\browsers");
  const cases = {
    orphan: {},
    headlessShell: { command: "C:\\x\\Chrome-Headless-Shell.exe --remote-debugging-port=9222", cwd: null },
    profile: { command: `${chrome.command} --user-data-dir=C:\\t\\p1 about:blank` },
    profileWithSpace: { command: `${chrome.command} "--user-data-dir=C:\\t\\p 2" about:blank` },
    parentReused: { ppid: 1001 },
    parentAlive: { ppid: 1000 },
    parentUnreadable: { ppid: 1002 },
    young: { started: now - DAY + 60_000 },
    startUnreadable: { started: null },
    connected: { connections: 1 },
    notListening: { ports: [] },
    agentBrowser: { command: agentBrowser },
    windowed: { command: chrome.command.replace("--headless=new ", "") },
    pipe: { command: chrome.command.replace("port=0", "pipe") },
    commandUnreadable: { command: null },
  };
  const other = { ppid: 0, cwd: null, command: null, ports: [], connections: 0 };
  const parents = [{ pid: 1000, started: now - 2 * DAY }, { pid: 1001, started: now - DAY }, { pid: 1002, started: null }].map((parent) => ({ ...other, ...parent }));
  const list = [...parents, ...Object.values(cases).map((change, index) => ({ ...chrome, ...change, pid: index + 1 }))];
  const { stdout, stderr } = py("disk-cleanup.py", ["orphans"], { input: list });
  const lines = stdout.trimEnd().split("\n").map((line) => line.split("\t"));
  assert.deepEqual(lines.map(([pid]) => Object.keys(cases)[pid - 1]), ["orphan", "headlessShell", "profile", "profileWithSpace", "parentReused"], stdout + stderr);
  assert.match(lines[0][1], /^01-12:00:\d\d$/);
  assert.deepEqual(lines.map(([, , folder]) => folder?.replaceAll("\\", "/")), ["C:/repo/app", "", "C:/t/p1", "C:/t/p 2", "C:/repo/app"]);
  assert.equal(py("disk-cleanup.py", ["orphans"], { input: parents }).stdout, "");
  // 칸이 없는 옛 win-procs 의 결과로는 아무것도 고르지 않는다.
  const old = py("disk-cleanup.py", ["orphans"], { input: [{ ...chrome, pid: 1, connections: undefined }] });
  assert.deepEqual([old.stdout, old.status], ["", 1]);
});

test("Windows 에서 버려진 헤드리스 크롬만 끈다", { skip: !WINDOWS && "Windows 에만 있는 길" }, async (t) => {
  const all = () => JSON.parse(run(join(SHARE, "bin/win-procs.exe"), []).stdout);
  const work = join(HOME, "크롬 작업");
  mkdirSync(work);
  mkdirSync(join(HOME, "AppData/Local"), { recursive: true }); // Chrome 은 홈에 이 폴더가 없으면 디버깅 포트를 열지 않는다
  // 포트를 열고 기다리는 가짜. 이름표로 찾는다.
  const code = "require('http').createServer().listen(0, '127.0.0.1')";
  const listen = (name, ...args) => ["node", "-e", code, "--", `--label=${name}`, "--headless=new", "--remote-debugging-port=0", ...args];
  const commands = {
    orphan: listen("orphan"),
    connected: listen("connected"),
    young: listen("young"),
    agentBrowser: listen("agentBrowser", "--user-data-dir=C:\\t\\agent-browser-chrome-1"),
    parentAlive: listen("parentAlive"),
    chrome: [chromePath(), "--label=chrome", "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${join(HOME, "chrome-profile")}`, "--no-first-run", "about:blank"],
  };
  // 띄우고 바로 끝나는 부모. parentAlive 의 부모만 남는다.
  const parent = `const [stay, file, ...args] = JSON.parse(process.argv[1]);
    require('child_process').spawn(file, args, { detached: true, stdio: 'ignore' }).unref();
    if (stay) setInterval(() => {}, 1000);`;
  const start = (name) => spawn("node", ["-e", parent, JSON.stringify([name === "parentAlive", ...commands[name]])], { cwd: work, env: environment(), stdio: "ignore" });
  const found = {};
  const parents = {};
  let socket;
  t.after(() => {
    socket?.destroy();
    parents.parentAlive?.kill();
    const now = new Map(all().map((proc) => [proc.pid, proc.started]));
    for (const { pid, started } of Object.values(found)) if (now.get(pid) === started) process.kill(pid);
    writeFileSync(changes, "{}");
  });
  for (const name of Object.keys(commands)) {
    parents[name] = start(name);
    if (name !== "parentAlive") await once(parents[name], "close");
  }
  await until(() => {
    // 부모의 명령줄에도 이름표가 있으므로 포트를 연 것만 본다.
    for (const proc of all()) for (const name of Object.keys(commands)) if (proc.ports.length && proc.command?.includes(`--label=${name}`)) found[name] = proc;
    return Object.keys(found).length === Object.keys(commands).length;
  }, 30);
  socket = connect(found.connected.ports[0].port, "127.0.0.1");
  await once(socket, "connect");
  // 하루를 기다릴 수 없어 떠 있던 시간만 바꾼다. 나머지는 win-procs 가 본 그대로다.
  const old = (started) => ({ started: started - 2 * 86_400_000 });
  const aged = Object.entries(found).map(([name, proc]) => [proc.pid, name === "young" ? {} : old(proc.started)]);
  const alive = all().find((proc) => proc.pid === parents.parentAlive.pid);
  writeFileSync(changes, JSON.stringify(Object.fromEntries([...aged, [alive.pid, old(alive.started)]])));

  const { log, status } = clean();
  assert.equal(status, 0, log);
  // 끝난 번호는 곧 다시 쓰이므로 시작한 때까지 견준다.
  const left = new Map(all().map((proc) => [proc.pid, proc.started]));
  assert.deepEqual(Object.keys(found).filter((name) => left.get(found[name].pid) !== found[name].started), ["orphan", "chrome"], log);
  assert.equal(log.match(/^헤드리스 크롬 종료\(02-00:\d\d:\d\d\): .+$/gm)?.length, 2, log);
  for (const folder of [work, join(HOME, "chrome-profile")]) assert.ok(log.includes(`): ${slash(folder)}\n`), log);
  // 크롬이 띄운 자식들도 따라 끝난다.
  await until(() => !all().some((proc) => proc.command?.includes("chrome-profile")));
});

test("GitHub 를 읽지 못하면 그 레포를 건너뛴다", () => {
  const path = worktree(join(repo, ".claude/worktrees/again"), "merged-again");
  writeFileSync(join(HOME, "gh-down"), "");
  const { log } = clean();
  assert.ok(existsSync(path));
  assert.match(log, /gh 실패, 건너뜀/);
});

test("세션 목록을 읽지 못하면 세션 워크트리를 지우지 않는다", () => {
  const path = worktree(join(HOME, ".paseo/worktrees/abc/unread"), "unread");
  const archived = JSON.stringify([{ id: "z", cwd: path, archivedAt: "2026-01-01T00:00:00Z", labels: {} }]);
  for (const broken of [archived.slice(0, -1), `${archived} x`, "[1]", "{}"]) {
    writeFileSync(join(HOME, "agents.json"), broken);
    const { log } = clean();
    assert.ok(existsSync(path), `${broken}\n${log}`);
  }
  writeFileSync(join(HOME, "agents.json"), archived);
  const { log } = clean();
  assert.ok(!existsSync(path), log);
});

test("프로세스를 조회하지 못하면 아무것도 지우지 않는다", { skip: !WINDOWS && "Windows 에만 있는 길" }, () => {
  fake("win-procs", "exit 1", LOCAL);
  const { status, log } = clean();
  assert.equal(status, 1);
  assert.match(log, /아무것도 지우지 않음/);
});
