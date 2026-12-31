import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { REPO } from "../fakes.mjs";
import { BEAT, context, HOME, load, put, shellScript, stopped, WINDOWS } from "./setup.mjs";

// macOS 의 터미널은 paseo/run-terminal/server/runs.test.ts 가 시험한다.
const ONLY_WINDOWS = { skip: !WINDOWS && "ConPTY 는 Windows 에만 있다" };
const PLUGIN = join(REPO, ".build/core/run-terminal");
put(join(HOME, ".paseo/config.json"), JSON.stringify({ plugins: { "run-terminal": { path: PLUGIN } } }));
const beat = shellScript("beat.mjs", BEAT);

const { createRuns } = await load("run-terminal/server/runs.ts");
const { windowsPty } = await load("run-terminal/server/pty-windows.ts");
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

async function go(line, cwd = HOME) {
  const runs = createRuns();
  const place = { agentId: "a", messageId: "m", code: line };
  const run = runs.start({ place, command: line, cwd, workspaceId: "w", cols: 91, rows: 16 }, await windowsPty(context("run-terminal"), line));
  let text = "";
  let exit = null;
  runs.watch(run.id, (data, code) => {
    text += data;
    exit = code;
  });
  const until = async (ok) => {
    for (let tries = 0; !ok(); tries++) {
      if (tries > 400) assert.fail(`시간 초과: ${JSON.stringify(text)}`);
      await wait(50);
    }
  };
  /** 색·커서 이동을 뺀 글. */
  const plain = () => text.replace(/\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07]*\x07)/g, "");
  return { runs, run, plain, raw: () => text, exit: () => exit, until, ended: () => until(() => exit !== null) };
}

test("출력·종료 코드·크기·주석·폴더·환경", ONLY_WINDOWS, async () => {
  const r = await go(`# 주석\nbasename "$PWD"; stty size\ntest -t 0 && echo 한글tty 'a\\\\b' "$PASEO_AGENT_ID" "[$ELECTRON_RUN_AS_NODE]"\n(exit 3)`, put(join(HOME, "작업 폴더/x"), "") && join(HOME, "작업 폴더"));
  await r.ended();
  assert.match(r.plain(), /작업 폴더\s+16 91\s+한글tty a\\\\b a \[\]/);
  assert.equal(r.exit(), 3);
});

test("입력", ONLY_WINDOWS, async () => {
  const r = await go('read -p "이름: " x; echo "[$x]"');
  await r.until(() => r.plain().includes("이름:"));
  r.runs.write(r.run.id, "세계\r");
  await r.ended();
  assert.match(r.plain(), /\[세계\]/);
  assert.equal(r.exit(), 0);
});

test("도는 중에 크기를 바꾼다", ONLY_WINDOWS, async () => {
  const r = await go('echo 준비; read x; stty size');
  await r.until(() => r.plain().includes("준비"));
  r.runs.resize(r.run.id, 60, 20);
  await wait(300);
  r.runs.write(r.run.id, "\r");
  await r.ended();
  assert.match(r.plain(), /20 60/);
});

test("중지하면 Ctrl+C 로 끝난다", ONLY_WINDOWS, async () => {
  for (const line of ["echo go; sleep 60; echo 다음", `echo go; "${process.execPath.replaceAll("\\", "/")}" -e "setTimeout(() => {}, 60000)"; echo 다음`]) {
    const r = await go(line);
    await r.until(() => r.plain().includes("go"));
    await wait(1000);
    r.runs.stop(r.run.id);
    await r.ended();
    assert.doesNotMatch(r.plain(), /다음/);
    assert.equal(r.exit(), 130);
  }
});

test("Ctrl+C 를 무시하는 프로그램과 뒤에 띄운 것까지 끈다", ONLY_WINDOWS, async () => {
  const file = join(HOME, "beat-1").replaceAll("\\", "/");
  const r = await go(`${beat} "${file}.2" & ${beat} "${file}"`);
  await r.until(() => existsSync(file) && existsSync(`${file}.2`));
  r.runs.stop(r.run.id);
  await r.ended();
  await stopped(file);
  await stopped(`${file}.2`);
});

test("셸이 끝난 뒤에도 출력하는 것을 중지로 끝낸다", ONLY_WINDOWS, async () => {
  const file = join(HOME, "beat-4").replaceAll("\\", "/");
  const noisy = shellScript("noisy.mjs", `${BEAT} setInterval(() => console.log("."), 200);`);
  const r = await go(`${noisy} "${file}" & while [ ! -s "${file}" ]; do sleep 0.1; done; echo 셸 끝`);
  await r.until(() => r.plain().includes("셸 끝"));
  await wait(2000);
  if (r.exit() === null) r.runs.stop(r.run.id);
  await r.ended();
  await stopped(file);
});

test("닫으면 하위 프로세스까지 끈다", ONLY_WINDOWS, async () => {
  const file = join(HOME, "beat-3").replaceAll("\\", "/");
  const r = await go(`${beat} "${file}"`);
  await r.until(() => existsSync(file));
  r.runs.closeWorkspace("w");
  assert.equal(r.runs.list().length, 0);
  await r.ended();
  await stopped(file);
});

test("플러그인이 설치된 폴더를 모르면 이유를 알린다", async () => {
  put(join(HOME, "빈/.paseo/config.json"), "{}");
  await assert.rejects(windowsPty({ dataDir: join(HOME, "빈/.paseo/plugin-data/run-terminal") }, "ls"), /run-terminal 플러그인의 폴더/);
});
