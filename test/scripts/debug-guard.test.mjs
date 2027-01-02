// Windows 의 paseo-debug-guard. 이 컴퓨터의 진짜 Paseo 대신 가짜 앱과 시험용 포트·환경 변수 자리를 본다.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HOME, REPO, SCRIPTS, WINDOWS, environment, run, until } from "./home.mjs";

const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
/** 포트를 열 수 있으면 번호, 차 있으면 0. */
const open = (port) => new Promise((done) => {
  const server = createServer().once("error", () => done(0)).listen(port, "127.0.0.1", () => {
    const { port: opened } = server.address();
    server.close(() => done(opened));
  });
});

test("가드는 죽은 앱이 남긴 포트를 풀고, 포트 없이 켜진 앱만 다시 연다", { skip: !WINDOWS && "Windows 에만 있는 길" }, async (t) => {
  const app = join(HOME, "앱 폴더");
  const key = `Software\\agent-core-guard-test-${process.pid}`;
  const reg = (...args) => execFileSync("reg", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  mkdirSync(app);
  // rustup 의 설정은 임시 홈이 아니라 쓰는 사람의 홈에 있다.
  execFileSync("rustc", ["--edition", "2024", "-C", "debuginfo=0", "-o", join(app, "Paseo.exe"), join(REPO, "test/fake-app.rs")], { env: { ...process.env, USERPROFILE: homedir() } });
  for (const [name, value] of [["DisplayName", "Paseo 1.0.0"], ["DisplayVersion", "1.0.0"], ["UninstallString", `"${join(app, "Uninstall Paseo.exe")}" /currentuser`]]) reg("add", `HKCU\\${key}\\paseo`, "/v", name, "/d", value, "/f");
  reg("add", `HKCU\\${key}\\env`, "/v", "PASEO_ELECTRON_FLAGS", "/d", "--disable-gpu --remote-debugging-port=1", "/f");
  const port = await open(0);
  const env = { PASEO_UNINSTALL_KEY: key, PASEO_ENVIRONMENT_KEY: `${key}\\env`, PASEO_DEBUG_PORT: String(port) };
  const helper = (command) => run("python3", [join(SCRIPTS, "paseo-auto-update/windows_app.py"), command], { env }).stdout.trim();
  const guard = () => {
    const result = run("python3", ["-X", "utf8", join(SCRIPTS, "paseo-debug-guard/guard.py"), "once"], { env });
    assert.equal(result.stderr, "");
    return result.stdout;
  };
  const started = [];
  t.after(async () => {
    for (const pid of started) if (alive(pid)) process.kill(pid);
    helper("close");
    await until(() => helper("windows") === "", 30);
    rmSync(app, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    reg("delete", `HKCU\\${key}`, "/f");
  });

  // 계속 도는 가드는 하나만 뜨고, stop 으로 끝난다.
  const script = join(SCRIPTS, "paseo-debug-guard/guard.py");
  const daemon = spawn("python3", ["-X", "utf8", script], { env: environment(env) });
  let said = "";
  daemon.stdout.on("data", (chunk) => (said += chunk));
  const quit = new Promise((resolve) => daemon.once("close", resolve));
  await until(() => said.includes("가드 시작"), 30);
  assert.equal(run("python3", ["-X", "utf8", script], { env }).stdout, "", "이미 돌고 있으면 바로 끝난다");
  run("python3", ["-X", "utf8", script, "stop"], { env });
  await quit;
  assert.match(said, /가드 끝/);

  // 포트를 연 프로세스는 끝나고, 소켓을 물려받은 자식만 남는다.
  const leak = join(HOME, "leak.py");
  writeFileSync(leak, `import socket, subprocess, sys
s = socket.socket(); s.bind(("127.0.0.1", ${port})); s.listen(); s.set_inheritable(True)
child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(100)"], close_fds=False)
open(sys.argv[1], "w").write(str(child.pid))\n`);
  // 자식은 출력 파이프도 물려받으므로, 파이프를 주면 자식이 끝날 때까지 기다리게 된다.
  execFileSync("python3", [leak, `${leak}.pid`], { env: environment(), stdio: "ignore" });
  const child = Number(readFileSync(`${leak}.pid`, "utf8"));
  started.push(child);
  assert.equal(await open(port), 0, "자식이 포트를 잡고 있다");
  // 같은 번호를 다른 주소에서 정상으로 쓰는 프로그램(이 시험 자신)은 건드리지 않는다.
  const neighbor = createServer((socket) => socket.end("이웃"));
  await new Promise((resolve) => neighbor.listen(port, "::1", resolve));
  t.after(() => neighbor.close());
  const first = guard();
  assert.match(first, new RegExp(`물려받은 프로세스: .*\\(${child}\\).*\\. 소켓을 닫음, 포트가 비었음`));
  assert.equal(await open(port), port);
  const heard = await new Promise((resolve, reject) => connect(port, "::1").once("data", resolve).once("error", reject));
  assert.equal(String(heard), "이웃");
  assert.ok(alive(child), "물려받은 프로세스는 끄지 않는다");
  assert.match(reg("query", `HKCU\\${key}\\env`), new RegExp(`--disable-gpu --remote-debugging-port=${port} --remote-allow-origins=paseo://app`));
  assert.equal(guard(), "", "할 일이 없으면 아무것도 적지 않는다");

  const logged = () => readFileSync(join(app, "app.log"), "utf8").trim().split(/\r?\n/);
  const other = spawn(process.execPath, ["-e", `require("http").createServer((_, res) => res.end("{}")).listen(${port}, "127.0.0.1")`], { stdio: "ignore" });
  started.push(other.pid);
  spawn(join(app, "Paseo.exe"), { env: environment(), stdio: "ignore" });
  await until(() => helper("windows") !== "", 30);
  await new Promise((resolve) => setTimeout(resolve, 11_000));
  assert.match(guard(), new RegExp(`다른 프로그램이 포트 ${port} 를 쓰고 있음: node\\.exe\\(${other.pid}\\)`));
  assert.deepEqual(logged(), ["열림 깨끗함"], "다시 열어도 소용없으면 그대로 둔다");
  const ended = new Promise((resolve) => other.once("exit", resolve));
  other.kill();
  await ended;
  writeFileSync(join(app, "port"), String(port));
  assert.match(guard(), /포트 없이 열린 Paseo\(pid \d+\): 닫고 다시 엶/);
  await until(() => logged().length === 3, 30);
  assert.deepEqual(logged(), ["열림 깨끗함", "닫힘", "열림 깨끗함"]);
  assert.equal(await open(port), 0);
  assert.equal(guard(), "", "앱이 포트를 열었으면 그대로 둔다");
});

test("포트가 끝내 열리지 않으면 세 번만 다시 열고, 한 번 열리면 다시 센다", { skip: !WINDOWS && "Windows 에만 있는 길" }, () => {
  const code = `import sys; sys.path.insert(0, sys.argv[1]); import guard as g
owner, count = None, 0
def reopen(pid):
    global count
    count += 1
g.reopen, g.set_flags, g.release, g.age, g.port_owner = reopen, lambda: None, lambda: None, lambda pid: 20, lambda: owner
g.windows_app.windows, g.windows_app.installed, g.windows_app.image, g.windows_app.installing = lambda: {1: 7}, lambda: (True, "1", "a.exe"), lambda pid: "A.exe", lambda: False
g.note = lambda text: None
for _ in range(50): g.tick()
owner = 7; g.tick(); owner = None; first = count
for _ in range(50): g.tick()
g.age = lambda pid: 600
g.reopened = 0; g.tick()
print(first, count)`;
  const result = run("python3", ["-X", "utf8", "-c", code, join(SCRIPTS, "paseo-debug-guard")]);
  assert.equal(result.stdout.trim(), "3 6", result.stderr);
});
