import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { BEAT, HOME, load, put, shellScript, stopped, WINDOWS } from "./setup.mjs";

if (!WINDOWS) process.env.SHELL = "/bin/sh";
const vault = await load("secret-manager/server/vault.ts");
const { projectPath, projectRoot, runWithSecrets } = await load("secret-manager/server/run.ts");
const { captureValue } = await load("secret-manager/server/capture.ts");
/** macOS 에서 금고를 열면 쓰는 사람의 Keychain 을 건드린다. */
const ONLY_WINDOWS = { skip: !WINDOWS && "Windows 의 키 보관 시험" };

const secret = (name, value) => ({ id: name, name, scope: null, description: "", value, updatedAt: "" });
const shell = (line, options = {}) => runWithSecrets({ command: line, cwd: HOME, secrets: [], agentEnv: {}, timeoutMs: 60_000, signal: new AbortController().signal, ...options });
const capture = (source) => captureValue(source, HOME, new AbortController().signal);
const SHOW = shellScript("show-env.mjs", "console.log(process.argv.slice(2).map((name) => [...(process.env[name] ?? '없음')].join(' ')).join('\\n'));");
const beat = shellScript("beat.mjs", BEAT);

test("저장한 값을 다시 읽고, 파일에는 암호화해 둔다", ONLY_WINDOWS, async () => {
  const dir = join(HOME, "금고");
  vault.openVault(dir);
  assert.deepEqual(await vault.readSecrets(), []);
  assert.ok(!existsSync(dir));
  const id = await vault.upsertSecret({ name: "FAKE", scope: null, description: "시험", value: "가짜 값 1" });
  await vault.upsertSecret({ id, name: "FAKE", scope: null, description: "시험", value: "가짜 값 2" });
  vault.openVault(dir);
  assert.deepEqual((await vault.readSecrets()).map(({ name, value }) => [name, value]), [["FAKE", "가짜 값 2"]]);
  assert.doesNotMatch(readFileSync(join(dir, "vault.enc"), "utf8"), /FAKE|가짜/);
  assert.ok(Buffer.from(readFileSync(join(dir, "vault.key"), "utf8"), "base64").length > 100, "키가 암호화되지 않았다");
});

test("키가 없거나 풀 수 없으면 새 키로 덮어쓰지 않는다", ONLY_WINDOWS, async () => {
  const { protect } = await load("secret-manager/server/windows.ts");
  const dir = join(HOME, "키 없는 금고");
  const [key, enc] = [join(dir, "vault.key"), join(dir, "vault.enc")];
  const save = () => vault.upsertSecret({ name: "NEXT", scope: null, description: "", value: "새 값" });
  vault.openVault(dir);
  await save();
  const [goodKey, sealed] = [readFileSync(key, "utf8"), readFileSync(enc, "utf8")];
  rmSync(key);
  vault.openVault(dir);
  await assert.rejects(vault.readSecrets(), /vault\.key 키가 없어/);
  await assert.rejects(save(), /vault\.key 키가 없어/);
  assert.ok(!existsSync(key));

  const broken = [Buffer.from(goodKey, "base64").fill(0, 60).toString("base64"), "", (await protect(Buffer.alloc(16))).toString("base64")];
  for (const text of broken) {
    writeFileSync(key, text);
    vault.openVault(dir);
    for (const attempt of [vault.readSecrets, save]) await assert.rejects(attempt(), /풀지 못해|길이가 맞지/);
    assert.equal(readFileSync(key, "utf8"), text);
    assert.equal(readFileSync(enc, "utf8"), sealed);
  }
  // 금고가 아직 없어도 마찬가지다.
  rmSync(enc);
  await assert.rejects(save(), /길이가 맞지/);
  assert.deepEqual([readFileSync(key, "utf8"), existsSync(enc)], [broken[2], false]);

  writeFileSync(key, goodKey);
  writeFileSync(enc, sealed);
  vault.openVault(dir);
  assert.equal((await vault.readSecrets())[0].value, "새 값");
});

test("도는 중에 키가 지워지면 그 키로 금고를 쓰지 않는다", ONLY_WINDOWS, async () => {
  const dir = join(HOME, "지운 금고");
  const save = (name) => vault.upsertSecret({ name, scope: null, description: "", value: "값" });
  vault.openVault(dir);
  await save("OLD");
  const sealed = readFileSync(join(dir, "vault.enc"), "utf8");
  rmSync(join(dir, "vault.key"));
  await assert.rejects(save("LOST"), /vault\.key 키가 없어/);
  assert.equal(readFileSync(join(dir, "vault.enc"), "utf8"), sealed);
  // 둘 다 지우면 새로 시작하고, 새 키는 파일에 남는다.
  rmSync(join(dir, "vault.enc"));
  await save("NEW");
  const { unprotect } = await load("secret-manager/server/windows.ts");
  assert.equal((await unprotect(Buffer.from(readFileSync(join(dir, "vault.key"), "utf8"), "base64"))).length, 32);
  assert.deepEqual((await vault.readSecrets()).map(({ name }) => name), ["NEW"]);
});

test("PowerShell 7 에서 띄운 데몬에서도 키를 풀고 명령을 돌린다", ONLY_WINDOWS, async (t) => {
  const before = process.env.PSModulePath;
  t.after(() => (process.env.PSModulePath = before));
  process.env.PSModulePath = `C:\\Program Files\\PowerShell\\7\\Modules;${before}`;
  const { protect, unprotect } = await load("secret-manager/server/windows.ts");
  assert.equal((await unprotect(await protect(Buffer.from("가짜 키")))).toString(), "가짜 키");
  const got = await shell('echo "$PSModulePath"');
  assert.equal(got.exitCode, 0, got.output);
  assert.match(got.output, /PowerShell\\7\\Modules/);
});

test("시크릿을 env 로 넣고 출력에서 가린다", async () => {
  process.env.fake_token = "다른 값";
  const secrets = [secret("FAKE_TOKEN", "/abc/def"), secret("QUOTED", `a"b'c\\d %PATH% $x`)];
  const got = await shell(`echo "$FAKE_TOKEN"; printf '%s\\n' "$QUOTED" >&2; ${SHOW} FAKE_TOKEN QUOTED AGENT; exit 3`, { secrets, agentEnv: { AGENT: "a1" } });
  assert.equal(got.exitCode, 3, got.output);
  const lines = got.output.trim().split(/\r?\n/).sort();
  // 다른 프로그램이 받은 값은 글자를 띄워 찍어 가려지지 않게 했다.
  assert.deepEqual(lines, ["***FAKE_TOKEN***", "***QUOTED***", "/ a b c / d e f", [...secrets[1].value].join(" "), "a 1"].sort());
});

test("Windows 프로그램이 CRLF 로 바꿔 낸 여러 줄 값도 가린다", ONLY_WINDOWS, async () => {
  const crlf = shellScript("crlf.mjs", 'process.stdout.write(process.env.FAKE_PEM.replaceAll("\\n", "\\r\\n"));');
  const got = await shell(crlf, { secrets: [secret("FAKE_PEM", "-----BEGIN-----\n짧다\n가짜 본문\n-----END-----")] });
  assert.equal(got.output, "***FAKE_PEM***");
});

// 거의 기다리기만 하는 시험이라 함께 돌린다.
describe("프로세스를 끄고 기다리는 시험", { concurrency: true }, () => {
  test("표준 입력은 비어 있고, 명령이 끝나면 남긴 프로세스도 끝난다", async () => {
    const file = join(HOME, "beat-1");
    const got = await shell(`cat; ${beat} "$BEAT" & while [ ! -s "$BEAT" ]; do sleep 0.1; done; echo 끝`, { agentEnv: { BEAT: file } });
    assert.deepEqual([got.exitCode, got.output], [0, "끝\n"]);
    await stopped(file);
  });

  test("시간이 지나거나 멈추면 하위 프로세스까지 끈다", async () => {
    const slow = join(HOME, "beat-2");
    const got = await shell(`${beat} "$BEAT" & ${beat} "$BEAT.2"`, { agentEnv: { BEAT: slow }, timeoutMs: 5000 });
    assert.equal(got.timedOut, true);
    await Promise.all([stopped(slow), stopped(`${slow}.2`)]);

    const abort = new AbortController();
    const file = join(HOME, "beat-3");
    const running = shell(`${beat} "$BEAT"`, { agentEnv: { BEAT: file }, signal: abort.signal });
    while (!existsSync(file)) await new Promise((wait) => setTimeout(wait, 50));
    abort.abort();
    assert.equal((await running).timedOut, false);
    await stopped(file);
  });

  test("명령과 파일에서 값을 가져온다", async () => {
    const from = (line, extra) => capture({ kind: "command", command: line, secrets: [secret("FAKE", "가짜")], agentEnv: {}, timeoutMs: 60_000, ...extra });
    assert.equal(await from(`printf '%s\\n\\n' "$FAKE-값"`), "가짜-값\n");
    await assert.rejects(from(`echo 새는값; echo "새는값 $FAKE 까닭" >&2; exit 4`), (error) => /exit code 4/.test(error.message) && /까닭/.test(error.message) && !/새는값|가짜/.test(error.message));
    await assert.rejects(from("sleep 30", { timeoutMs: 3000 }), /시간 초과/);

    put(join(HOME, "가짜.env"), 'A=1\r\nexport FAKE="따옴표 값"\r\n');
    assert.equal(await capture({ kind: "file", path: "~/가짜.env", envKey: "FAKE" }), "따옴표 값");
    put(join(HOME, "가짜.json"), '{"a":{"b":"필드"}}');
    assert.equal(await capture({ kind: "file", path: "가짜.json", field: "a.b" }), "필드");
    if (!WINDOWS) return;
    put(join(HOME, "utf16.txt"), Buffer.from("\ufeff토큰\r\n", "utf16le"));
    put(join(HOME, "bom.txt"), "\ufeff토큰\r\n");
    for (const path of ["utf16.txt", "bom.txt"]) assert.equal(await capture({ kind: "file", path }), "토큰");
  });
});

// 클립보드를 바꾸고 비우므로, 쓰는 사람의 컴퓨터에서는 돌리지 않는다.
const ONLY_CI = { skip: !(WINDOWS && process.env.CI) && "클립보드를 비우는 시험이라 Windows 에서 CI=1 을 줄 때만 돈다" };
test("클립보드에서 값을 가져온다", ONLY_CI, async () => {
  const clip = (script) => execFileSync("powershell.exe", ["-NoProfile", "-Command", script]);
  clip("Set-Clipboard -Value ([string][char]0xAC00 + ' fake')");
  assert.equal(await capture({ kind: "clipboard" }), "가 fake");
  clip("Set-Clipboard -Value $null");
  await assert.rejects(capture({ kind: "clipboard" }), /비어 있어/);
});

test("프로젝트를 원본 레포의 경로 하나로 가리킨다", async () => {
  const repo = join(HOME, "Repo 1");
  mkdirSync(join(repo, "src"), { recursive: true });
  assert.equal(await projectRoot(HOME), null);
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "처음");
  git("worktree", "add", "-q", join(HOME, "worktree"));
  for (const cwd of [repo, join(repo, "src"), join(HOME, "worktree")]) assert.equal(await projectRoot(cwd), repo);
  assert.equal(await projectPath(repo), repo);
  if (WINDOWS) for (const path of [repo.replaceAll("\\", "/"), repo.toLowerCase()]) assert.equal(await projectPath(path), repo);
});
