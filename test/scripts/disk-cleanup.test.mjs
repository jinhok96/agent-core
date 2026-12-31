// 정리 스크립트를 임시 홈에서 실제로 돌려 지울 것만 지우는지 본다. 이 컴퓨터의 Docker·패키지 캐시·임시 폴더에 닿지 않게 명령은 가짜를, TMPDIR 는 임시 홈 안을 쓴다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { slash } from "../../lib/platform.mjs";
import { BASH, CLAUDE, HOME, SCRIPTS, WINDOWS, environment, fake, git, run } from "./home.mjs";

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

const script = join(SCRIPTS, "disk-cleanup.test.sh");
const DOCKER = "/Applications/Docker.app/Contents/Resources/bin/docker";
const source = readFileSync(join(SCRIPTS, "disk-cleanup.sh"), "utf8");
assert.ok(source.includes(`\ndocker=${DOCKER}\n`));
writeFileSync(script, source.replace(DOCKER, '"$HOME/.local/bin/docker"'));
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
  writeFileSync(script, readFileSync(script, "utf8").replace("$(win-procs)", '$("$HOME/.local/bin/win-procs")'));
  const { status, log } = clean();
  assert.equal(status, 1);
  assert.match(log, /아무것도 지우지 않음/);
});
