// Windows 의 예약 작업. 만든 정의를 작업 스케줄러에 실제로 등록해 돌리고, 작업이 부르는 스크립트를 가짜 Paseo 앱으로 끝까지 돌린다.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BASH, CLAUDE, HOME, REPO, SCRIPTS, SHARE, WINDOWS, environment, fake, run, until } from "./home.mjs";

const only = { skip: !WINDOWS && "Windows 에만 있는 길" };
const LOCAL = join(HOME, ".local/bin");
const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");
const lines = (path) => read(path).trim().split(/\r?\n/);
// 셸 스크립트가 부르는 명령 가운데 PATH 로 바꿔치기할 수 없는 것. 연결 확인은 늘 되고 시각은 늘 낮이다.
const SHELL = join(HOME, "shell.sh");
writeFileSync(SHELL, `curl() { :; }\ndate() { if [ "$1" = +%H ]; then echo 10; else command date "$@"; fi; }\n`);
/** 앱이 ~/.local/bin 에 두는 CLI 대역. 받은 인자를 남기고 answers 의 파일에 적힌 것을 답한다. */
const answers = join(HOME, "answers");
if (WINDOWS) {
  for (const dir of [LOCAL, answers]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(LOCAL, "paseo.mjs"), `import { appendFileSync, existsSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(HOME, "paseo.log"))}, JSON.stringify(args) + "\\n");
const file = ${JSON.stringify(answers)} + "/" + args.filter((arg) => !arg.startsWith("-")).join("-") + ".json";
if (existsSync(file)) console.log(readFileSync(file, "utf8")); else process.exitCode = args[0] === "ls" ? 1 : 0;\n`);
  writeFileSync(join(LOCAL, "paseo.cmd"), '@node "%~dp0paseo.mjs" %*\r\n');
}
const answer = (name, value) => writeFileSync(join(answers, `${name}.json`), JSON.stringify(value));

test("작업 정의를 등록하면 콘솔 창 없이 스크립트를 돌리고 로그와 종료 코드를 남긴다", only, async (t) => {
  const folder = join(SHARE, "task-scheduler");
  const jobs = { "routine-catchup": "routine-gate/catchup.sh", "paseo-auto-update": "paseo-auto-update/update.sh", "paseo-debug-guard": "paseo-debug-guard/guard.sh" };
  assert.deepEqual(readdirSync(folder).sort(), Object.keys(jobs).map((name) => `com.example.${name}.xml`).sort());
  await Promise.all(Object.entries(jobs).map(async ([name, path]) => {
    const script = join(SCRIPTS, path);
    const original = readFileSync(script);
    writeFileSync(script, `echo "한글 $0"\nPYTHONUTF8=1 python3 -c "import ctypes; print('창', ctypes.windll.user32.IsWindowVisible(ctypes.windll.kernel32.GetConsoleWindow()))"\necho 오류 >&2\nexit 7\n`);
    // 이 컴퓨터에 진짜로 등록한 작업과 이름이 겹치지 않게 한다.
    const task = `agent-core-test-${process.pid}.${name}`;
    const schtasks = (...args) => execFileSync("schtasks", args, { encoding: "utf8" });
    // 시험하는 동안 제 시각이 되어 스스로 돌지 않게, 시작 시각만 먼 뒤로 미룬다.
    const definition = join(HOME, `${name}.xml`);
    writeFileSync(definition, readFileSync(join(folder, `com.example.${name}.xml`), "utf16le").replace("<StartBoundary>2026", "<StartBoundary>2099"), "utf16le");
    schtasks("/create", "/tn", task, "/xml", definition);
    // 작업을 먼저 지운다. 남은 작업이 되돌린 스크립트를 돌리면 이 컴퓨터의 진짜 Paseo 를 본다.
    t.after(() => {
      schtasks("/delete", "/tn", task, "/f");
      writeFileSync(script, original);
    });
    assert.match(schtasks("/query", "/tn", task, "/xml"), new RegExp(`${name}\\.log`));
    const log = join(SHARE, "logs", `${name}.log`);
    mkdirSync(join(SHARE, "logs"), { recursive: true });
    writeFileSync(log, "앞 실행\n");
    schtasks("/run", "/tn", task);
    await until(() => read(log).includes("오류"), 60);
    assert.deepEqual(lines(log), ["앞 실행", `한글 ${script.replaceAll("\\", "/")}`, "창 0", "오류"]);
    const query = `$s = New-Object -ComObject Schedule.Service; $s.Connect(); $t = $s.GetFolder('\\').GetTask('${task}'); "$($t.State) $($t.LastTaskResult)"`;
    await until(() => execFileSync("powershell", ["-NoProfile", "-Command", query], { encoding: "utf8" }).trim() === "3 7", 30);
  }));
});

test("스크립트를 띄우지 못하면 로그에 이유를 남긴다", only, () => {
  const log = join(HOME, "새 폴더/task.log");
  const result = run(join(SHARE, "bin/agent-task.exe"), [log, "x.sh"], { env: { PATH: "C:\\없음" } });
  assert.equal(result.status, 127);
  assert.match(read(log), /x\.sh: git 을 띄우지 못했습니다/);
});

test("catchup 은 실패한 루틴을 한 번 다시 돌리고 루틴에 앞 실행을 알린다", only, () => {
  const at = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();
  answer("schedule-ls", [{ id: "r1", name: "루틴", status: "active", nextRunAt: at(5) }]);
  answer("schedule-logs-r1", [{ id: "1", status: "failed", error: "API Error: 연결 끊김", agentId: "a1", startedAt: at(-3), endedAt: at(-2) }]);
  answer("inspect-a1", { Status: "idle" });
  const catchup = () => run(BASH, [join(SCRIPTS, "routine-gate/catchup.sh")], { env: { BASH_ENV: SHELL } });
  const result = catchup();
  assert.match(result.stdout, /run-once r1 \(실패 재시도 1회째 \(API Error: 연결 끊김\)\)/, result.stderr);
  assert.ok(lines(join(HOME, "paseo.log")).includes('["schedule","run-once","r1"]'));
  assert.ok(!existsSync(join(CLAUDE, "state/routine-catchup.lock")));
  // 다음 실행 시각을 적은 파일이 이미 있어도 바꿔 쓴다.
  assert.equal(catchup().stderr, "");
  assert.match(run(BASH, [join(SCRIPTS, "routine-gate/gate.sh"), "r1"]).stdout, /재실행: 앞 실행\(.*세션 a1\)/);
});

test("자동 업데이트는 도는 세션이 없고 자리를 비웠을 때만 앱을 닫고, 설치가 끝난 뒤 다시 연다", only, async (t) => {
  const app = join(HOME, "앱 폴더");
  const key = `Software\\agent-core-test-${process.pid}`;
  const reg = (...args) => execFileSync("reg", args, { stdio: "ignore" });
  mkdirSync(app);
  // rustup 의 설정은 임시 홈이 아니라 쓰는 사람의 홈에 있다.
  execFileSync("rustc", ["--edition", "2024", "-C", "debuginfo=0", "-o", join(app, "Paseo.exe"), join(REPO, "test/fake-app.rs")], { env: { ...process.env, USERPROFILE: homedir() } });
  copyFileSync(join(app, "Paseo.exe"), join(app, "Paseo-Setup-1.1.0.exe"));
  writeFileSync(join(app, "key"), `HKCU\\${key}\\paseo`);
  for (const [name, value] of [["DisplayName", "Paseo 1.0.0"], ["DisplayVersion", "1.0.0"], ["UninstallString", `"${join(app, "Uninstall Paseo.exe")}" /currentuser`]]) reg("add", `HKCU\\${key}\\paseo`, "/v", name, "/d", value, "/f");
  // 설치기를 먼저 지워야 앱이 닫히며 다시 띄우지 않는다. 도는 중인 실행 파일은 지워지지 않아, 지워지면 끝난 것이다.
  const removed = (path) => until(() => {
    try {
      rmSync(path, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  }, 30);
  t.after(async () => {
    await removed(join(app, "Paseo-Setup-1.1.0.exe"));
    helper("close");
    await removed(app);
    reg("delete", `HKCU\\${key}`, "/f");
  });

  mkdirSync(join(HOME, "core"));
  writeFileSync(join(HOME, "core/package.json"), JSON.stringify({ devDependencies: { "@getpaseo/plugin": "1.0.0" } }));
  writeFileSync(join(SCRIPTS, "config.json"), JSON.stringify({ core: join(HOME, "core") }));
  writeFileSync(join(SCRIPTS, "claude-models/sync.sh"), "exit 0\n");
  fake("claude", 'echo "2.0.0 (Claude Code)"');
  fake("npm", "echo 2.0.0");
  fake("gh", "echo v1.1.0");
  const env = { BASH_ENV: SHELL, LOCALAPPDATA: join(HOME, "AppData/Local"), PASEO_UNINSTALL_KEY: key, IDLE_MIN: "0", UPDATE_ONLY: "새어 나감" };
  const helper = (command) => run("python3", [join(SCRIPTS, "paseo-auto-update/windows_app.py"), command], { env });
  const update = (extra = {}) => {
    const result = run(BASH, [join(SCRIPTS, "paseo-auto-update/update.sh")], { env: { ...env, ...extra } });
    assert.equal(result.stderr, "");
    return result.stdout;
  };
  const reopen = join(HOME, ".cache/paseo-auto-update/reopen");
  const pending = join(env.LOCALAPPDATA, "@getpaseodesktop-updater/pending");
  mkdirSync(pending, { recursive: true });
  answer("ls", [{ status: "idle" }]);
  assert.match(update(), /앱이 아직 내려받지 않음/);
  writeFileSync(join(pending, "Paseo-Setup-1.1.0-x64.exe"), "");
  assert.match(update(), /떠 있는 Paseo 창을 찾지 못함/);

  spawn(join(app, "Paseo.exe"), { env: environment(), stdio: "ignore" });
  await until(() => helper("windows").stdout !== "", 30);
  answer("ls", [{ status: "running" }, { status: "idle" }]);
  assert.match(update(), /실행 중인 세션 1개/);
  writeFileSync(join(answers, "ls.json"), "깨진 답");
  const broken = run(BASH, [join(SCRIPTS, "paseo-auto-update/update.sh")], { env });
  assert.match(broken.stdout, /실행 중인 세션 조회 실패/);
  answer("ls", [{ status: "idle", title: "한글 제목" }]);
  assert.match(update({ IDLE_MIN: "99999999" }), /사용자 활동 중/);
  assert.match(update({ DRY_RUN: "1" }), /\[DRY_RUN\] 새 버전 1\.1\.0: 조건 충족/);
  assert.deepEqual(lines(join(app, "app.log")), ["열림 깨끗함"], "여기까지는 앱을 닫지 않는다");

  const out = update();
  assert.match(out, /Paseo 종료\(설치 1\.0\.0\)[\s\S]*다시 열림: 설치 버전 1\.1\.0[\s\S]*체크 세션 띄움: 1\.0\.0 → 1\.1\.0/);
  await until(() => helper("windows").stdout !== "", 30);
  assert.deepEqual(lines(join(app, "app.log")), ["열림 깨끗함", "닫힘", "설치 끝 1.1.0", "열림 깨끗함"], "설치기가 끝난 뒤에, 이 작업의 환경 변수 없이 연다");
  assert.ok(!existsSync(reopen));
  const [session] = lines(join(HOME, "paseo.log")).map((line) => JSON.parse(line)).filter(([command]) => command === "run");
  assert.ok(session.includes("Paseo 1.1.0 업데이트 체크"), String(session));
  assert.match(session.at(-1), /~\/\.claude\/scripts\/paseo-auto-update\/update\.sh/);

  // 지난 실행이 앱을 닫고 열지 못했으면 다음 실행이 연다. 이미 떠 있으면 표시만 지운다.
  writeFileSync(reopen, `${join(app, "Paseo.exe")}\n`);
  assert.doesNotMatch(update(), /엶/);
  assert.ok(!existsSync(reopen));
  rmSync(join(app, "Paseo-Setup-1.1.0.exe"));
  helper("close");
  await until(() => helper("windows").stdout === "", 30);
  writeFileSync(reopen, `${join(app, "Paseo.exe")}\n`);
  assert.match(update(), /지난 업데이트 뒤 열지 못한 앱을 엶/);
  await until(() => helper("windows").stdout !== "", 30);
});
