import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { WINDOWS, launch, removeFile, replaceFile } from "../lib/platform.mjs";
import { buildTools, firstGh, python3Command, registerUserPath } from "../lib/windows.mjs";
import { REPO, script } from "./fakes.mjs";

const only = { skip: !WINDOWS && "Windows 에만 있는 단계" };
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "agent-core-platform-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

test("Windows 가 아니면 명령을 그대로 부른다", { skip: WINDOWS && "Windows 가 아닌 길" }, () => {
  assert.deepEqual(launch("npm", ["ci", 'a"b']), ["npm", ["ci", 'a"b'], {}]);
});

test(".cmd 명령을 cmd.exe 로 부르고, 안전하게 넘길 수 없는 인자는 거절한다", only, (t) => {
  const dir = join(setup(t), "빈 칸 & (괄호)");
  mkdirSync(dir);
  writeFileSync(join(dir, "tool.cmd"), `@node -e "console.log(JSON.stringify(process.argv.slice(1)))" -- %*\r\n@exit /b 3\r\n`);
  const env = { ...process.env, PATH: [dir, process.env.PATH].join(delimiter) };
  const args = ["ci", "--omit=dev", "C:\\a b\\c&d (1)", "한글^", "x;y,z"];
  const [file, argv, options] = launch("tool", args, env);
  const result = spawnSync(file, argv, { encoding: "utf8", env, ...options });
  assert.deepEqual([JSON.parse(result.stdout), result.status], [args, 3], result.stderr);
  for (const bad of ['a"b', "%PATH%", "a\nb"]) assert.throws(() => launch("tool", [bad], env), /넘길 수 없는 글자/);
  const [npm, version, how] = launch("npm", ["--version"]);
  assert.match(execFileSync(npm, version, { encoding: "utf8", ...how }), /^\d+\./);
});

test("실행 중인 파일도 바꾸고 지우며, 치워 둔 옛것은 다음에 지운다", only, async (t) => {
  const dir = setup(t);
  const path = join(dir, "run");
  script(path, "#!/bin/sh\necho started; read x\n");
  const start = async () => {
    const child = spawn(`${path}.exe`, { stdio: ["pipe", "pipe", "inherit"] });
    await once(child.stdout, "data");
    return child;
  };
  const stop = (child) => (child.stdin.end("\n"), once(child, "close"));
  const first = await start();
  assert.throws(() => rmSync(`${path}.exe`));
  writeFileSync(join(dir, "new"), "새것");
  replaceFile(join(dir, "new"), `${path}.exe`);
  assert.equal(readFileSync(`${path}.exe`, "utf8"), "새것");
  await stop(first);
  script(path, readFileSync(path, "utf8"));
  const second = await start();
  removeFile(`${path}.exe`);
  assert.equal(readdirSync(dir).filter((name) => name === "run.exe").length, 0);
  await stop(second);
  removeFile(`${path}.exe`);
  assert.deepEqual(readdirSync(dir), ["run"]);
});

test("새 파일이 잠겨 바꾸지 못하면 있던 파일을 제자리에 둔다", only, async (t) => {
  const dir = setup(t);
  script(join(dir, "new"), "#!/bin/sh\n");
  writeFileSync(join(dir, "old"), "옛것");
  // 다른 프로그램이 공유 없이 열어 둔 파일은 옮길 수 없다.
  const holder = spawn("powershell", ["-NoProfile", "-Command", "$f = [IO.File]::Open($env:HELD, 'Open', 'Read', 'None'); 'held'; [Console]::In.ReadLine()"], { env: { ...process.env, HELD: join(dir, "new") }, stdio: ["pipe", "pipe", "inherit"] });
  await once(holder.stdout, "data");
  assert.throws(() => replaceFile(join(dir, "new"), join(dir, "old")), /EBUSY|EPERM|EACCES/);
  assert.throws(() => replaceFile(join(dir, "new"), join(dir, "none")), /EBUSY|EPERM|EACCES/);
  assert.equal(readFileSync(join(dir, "old"), "utf8"), "옛것");
  assert.deepEqual(readdirSync(dir).filter((name) => name.includes(".old-")), []);
  holder.stdin.end("\n");
  await once(holder, "close");
  replaceFile(join(dir, "new"), join(dir, "old"));
  assert.match(readFileSync(join(dir, "old"), "utf8"), /bin\/sh/);
});

test("python3.exe 는 Python 3 을 부르고 인자·입력·종료 코드를 잇는다", only, (t) => {
  assert.ok(python3Command());
  const share = setup(t);
  mkdirSync(join(share, "bin"));
  for (const name of ["shim.rs", "win-procs.rs", "agent-task.rs"]) copyFileSync(join(REPO, "bin", name), join(share, "bin", name));
  writeFileSync(join(share, "bin/python3.exe"), "옛것");
  buildTools(share, ["bin/shim.rs"]);
  const code = "import sys; print(sys.version_info[0], sys.argv[1:], sys.stdin.read()); sys.exit(5)";
  const result = spawnSync(join(share, "bin/python3.exe"), ["-c", code, "a b", 'c"d'], { encoding: "utf8", input: "in" });
  assert.deepEqual([result.stdout.trim(), result.status], [`3 ['a b', 'c"d'] in`, 5], result.stderr);
  assert.deepEqual(readdirSync(join(share, "bin")).sort(), ["agent-task.exe", "agent-task.rs", "gh.exe", "paseo.exe", "python3.exe", "shim.rs", "win-procs.exe", "win-procs.rs"]);
});

test("python3 과 python 이 .bat 로만 있어도 자식 프로세스가 부를 python3.exe 를 만든다", only, (t) => {
  const real = execFileSync("python", ["-c", "import sys; sys.stdout.buffer.write(sys.executable.encode())"], { encoding: "utf8" });
  const root = setup(t);
  const share = join(root, "share");
  const shims = join(root, "shims");
  for (const dir of [join(share, "bin"), shims]) mkdirSync(dir, { recursive: true });
  for (const name of ["shim.rs", "win-procs.rs", "agent-task.rs"]) copyFileSync(join(REPO, "bin", name), join(share, "bin", name));
  for (const name of ["python3.bat", "python.bat"]) writeFileSync(join(shims, name), `@"${real}" %*\r\n`);
  const path = process.env.PATH;
  t.after(() => (process.env.PATH = path));
  // py.exe 가 있는 Windows 폴더도 뺀다.
  process.env.PATH = [shims, join(process.env.SystemRoot, "System32")].join(delimiter);
  buildTools(share, []);
  const result = spawnSync(join(share, "bin/python3.exe"), ["-c", "import sys; print(sys.version_info[0])"], { encoding: "utf8" });
  assert.deepEqual([result.stdout.trim(), result.status], ["3", 0], result.stderr);
});

test("사용자 PATH 는 맨 앞에 한 번만 넣고 있던 값은 풀지 않고 남긴다", only, (t) => {
  const dir = join(setup(t), "한글 bin");
  mkdirSync(dir);
  // 이 기기의 PATH 대신 시험용 자리를 쓴다.
  const key = `Software\\agent-core-test-${process.pid}`;
  const reg = (...args) => execFileSync("reg", args, { encoding: "utf8" });
  t.after(() => reg("delete", `HKCU\\${key}`, "/f"));
  reg("add", `HKCU\\${key}`, "/v", "Path", "/t", "REG_EXPAND_SZ", "/d", "%USERPROFILE%\\x;C:\\y");
  const value = () => /Path\s+(REG_\w+)\s+(.*?)\r?\n/.exec(reg("query", `HKCU\\${key}`, "/v", "Path")).slice(1);
  const path = registerUserPath(dir, { key });
  assert.equal(value()[0], "REG_EXPAND_SZ");
  assert.match(value()[1], /bin;%USERPROFILE%\\x;C:\\y$/);
  assert.ok(path.split(delimiter).includes(dir), path);
  assert.ok(path.endsWith(`;${process.env.USERPROFILE}\\x;C:\\y`), path);
  assert.equal(registerUserPath(dir, { key, env: { ...process.env, PSModulePath: "C:\\Program Files\\PowerShell\\7\\Modules" } }), path, "PowerShell 7 에서 불러도 된다");
  assert.equal(value()[1].match(/%USERPROFILE%/g).length, 1);
  writeFileSync(join(dir, "gh.exe"), "");
  assert.equal(firstGh([dir, join(dir, "none")].join(delimiter)), join(dir, "gh.exe"));
});
