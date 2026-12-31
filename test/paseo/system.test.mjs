import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { BIN, command, ECHO, HOME, load, put, script, WINDOWS } from "./setup.mjs";

const system = await load("session-keeper/server/core/system.ts");
command(join(BIN, "echo-args"), ECHO);

test("홈 폴더와 ~ 를 푼다", () => {
  assert.equal(system.HOME, HOME);
  assert.equal(system.expandHome("~"), HOME);
  assert.equal(system.expandHome("~/a/b.md"), join(HOME, "a/b.md"));
  assert.equal(system.expandHome("~a/b"), "~a/b");
  if (WINDOWS) assert.equal(system.expandHome("~\\a\\b.md"), join(HOME, "a/b.md"));
});

test("폴더 안의 경로를 가린다", () => {
  const dir = join(HOME, "repo");
  for (const path of [dir, join(dir, "a"), join(dir, "..a")]) assert.ok(system.isInside(path, dir), path);
  for (const path of [HOME, `${dir}-2`, join(HOME, "other")]) assert.ok(!system.isInside(path, dir), path);
  if (!WINDOWS) return;
  assert.ok(system.isInside("c:/Repo/a", "C:\\repo"));
  assert.ok(!system.isInside("D:\\repo\\a", "C:\\repo"));
});

test("이름만으로 부르고 인자·입력·폴더·환경을 그대로 넘긴다", async () => {
  const cwd = join(HOME, "작업 폴더");
  mkdirSync(cwd);
  const args = ["--stdin", "", "두 낱말", '{"a":"b c"}', "%PATH%", "a&b|c>d^e!", "끝\\"];
  const got = JSON.parse(await system.run("echo-args", args, { cwd, input: "한글\n입력", env: { EXTRA: "더함" } }));
  assert.deepEqual({ ...got, path: undefined }, { args, cwd, input: "한글\n입력", extra: "더함", path: undefined });
  assert.equal(got.path.split(delimiter)[0], join(HOME, ".local/share/agent-core/bin"));
  assert.deepEqual(Object.keys(system.childEnv()).filter((key) => key.toUpperCase() === "PATH"), ["PATH"]);
});

test("PATH 앞에 다른 gh 가 있어도 래퍼를 부른다", async () => {
  const wrapper = join(HOME, ".local/share/agent-core/bin");
  mkdirSync(wrapper, { recursive: true });
  script(join(BIN, "gh"), "#!/bin/sh\necho real\n");
  script(join(wrapper, "gh"), '#!/bin/sh\necho "wrapper $*"\n');
  assert.equal(await system.run("gh", ["pr", "list"]), "wrapper pr list\n");
});

test("실패하면 종료 코드와 출력을 담아 던진다", async () => {
  command(join(BIN, "fails"), 'console.log("나온 것"); console.error("까닭"); process.exitCode = 3;');
  await assert.rejects(system.run("fails", []), (error) => {
    assert.deepEqual([error.code, error.killed, error.stdout, error.stderr], [3, false, "나온 것\n", "까닭\n"]);
    return /fails[^]*까닭/.test(error.message);
  });
  await assert.rejects(system.run("agent-core-no-such-command", []), { code: "ENOENT" });
});

test("시간이 지나면 .cmd 뒤의 프로세스까지 끈다", async () => {
  const beat = join(HOME, "beat");
  command(join(BIN, "hangs"), `import { writeFileSync } from "node:fs"; setInterval(() => writeFileSync(process.argv[2], String(Date.now())), 50);`);
  await assert.rejects(system.run("hangs", [beat], { timeout: 3000 }), { killed: true });
  await new Promise((wait) => setTimeout(wait, 2000));
  const last = readFileSync(beat, "utf8");
  await new Promise((wait) => setTimeout(wait, 500));
  assert.equal(readFileSync(beat, "utf8"), last, "아직 돌고 있다");
});

test("macOS·Linux 의 PATH 와 시간 초과는 전과 같다", { skip: WINDOWS && "Windows 에는 앞선 동작이 없다" }, async () => {
  const dirs = [join(HOME, ".local/share/agent-core/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", join(HOME, ".local/bin")];
  assert.equal(system.PATH, [...dirs, process.env.PATH].join(":"));
  const ended = join(HOME, "ended");
  const slow = `trap 'sleep 0.5; echo 끝 > "${ended}"; exit 1' TERM; while :; do sleep 0.05; done`;
  await assert.rejects(system.run("/bin/sh", ["-c", slow], { timeout: 300 }), { killed: true });
  assert.equal(readFileSync(ended, "utf8"), "끝\n", "끝나기 전에 알렸다");
  await assert.rejects(system.run(process.execPath, ["-e", "console.log('a'.repeat(2e6))"]), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" });
});

test("로그인 셸로 돌린다", async () => {
  if (!WINDOWS) process.env.SHELL = "/bin/sh";
  const cwd = join(HOME, "셸 폴더");
  mkdirSync(cwd);
  put(join(cwd, "여기.txt"), "");
  const [file, args] = await system.loginShell(`ls; printf '%s|' "$0" 'a  b'`);
  assert.match(await system.run(file, args, { cwd }), /^여기\.txt\n.*\|a {2}b\|$/);
  const odd = String.raw`한 줄 'a\b' "c\\d" \\e *? $HOME` + "\n둘째 줄\\";
  assert.equal(await system.run(...(await system.loginShell(`cat <<'끝'\n${odd}\n끝`))), `${odd}\n`);
  if (!WINDOWS) return;
  assert.match(file, /\\bin\\bash\.exe$/);
  process.env.ORIGINAL_PATH = "/usr/bin"; // Git Bash 에서 뜨면 물려받는다.
  assert.equal(await system.run(...(await system.loginShell("gh pr list"))), "wrapper pr list\n");
});

test("다른 프로그램이 잠깐 열어 둔 파일도 바꿔 끼운다", async () => {
  const file = put(join(HOME, "읽는 파일"), "옛것");
  const reader = await open(file);
  setTimeout(() => reader.close(), 300);
  await system.rename(put(`${file}.tmp`, "새것"), file);
  assert.equal(readFileSync(file, "utf8"), "새것");
  await assert.rejects(system.rename(join(HOME, "없음"), file), { code: "ENOENT" });
});
