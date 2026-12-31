import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { commandOf } from "../shared/command.ts";
import { resultItem } from "../shared/result.ts";
import { createRuns } from "./runs.ts";

/** PTY 는 /bin/zsh 를 띄운다(pty.ts). 없는 곳에서는 건너뛴다. */
const PTY = { skip: !existsSync("/bin/zsh") };
const place = (code: string) => ({ agentId: "a", messageId: "m", code });
function go(command: string) {
  const runs = createRuns();
  const run = runs.start({ place: place(command), command, cwd: "/tmp", workspaceId: "w", cols: 91, rows: 16 });
  let text = "";
  const waits: (() => void)[] = [];
  let exit: number | null = null;
  runs.watch(run.id, (data, code) => {
    text += data;
    exit = code;
    waits.forEach((w) => w());
  });
  const until = (ok: () => boolean) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`시간 초과: ${JSON.stringify(text)}`)), 15_000);
      const look = () => ok() && (clearTimeout(timer), resolve());
      waits.push(look);
      look();
    });
  return { runs, run, text: () => text, exit: () => exit, until, ended: () => until(() => exit !== null) };
}

test("출력·종료 코드·크기·주석·폴더", PTY, async () => {
  const r = go("# 주석\npwd; stty size\ntest -t 0 && echo 한글tty\n(exit 3)");
  await r.ended();
  assert.match(r.text(), /\/tmp\r\n16 91\r\n한글tty/);
  assert.equal(r.exit(), 3);
});
test("입력", PTY, async () => {
  const r = go('read "x?이름: "; echo "[$x]"');
  await r.until(() => r.text().includes("이름: "));
  r.runs.write(r.run.id, "세계\r");
  await r.ended();
  assert.match(r.text(), /\[세계\]/);
});
test("중지하면 Ctrl+C 로 끝난다", PTY, async () => {
  const r = go("echo go; sleep 60; echo 다음");
  await r.until(() => r.text().includes("go"));
  await new Promise((resolve) => setTimeout(resolve, 300)); // 명령이 앞으로 나와 Ctrl+C 를 받을 시간
  r.runs.stop(r.run.id);
  await r.ended();
  assert.doesNotMatch(r.text(), /다음/);
});
test("Ctrl+C 를 무시해도 꺼진다", PTY, async () => {
  const r = go(`/usr/bin/python3 -c 'import signal,time
for s in (2,1,15): signal.signal(s, signal.SIG_IGN)
print("go", flush=True); time.sleep(60)'`);
  await r.until(() => r.text().includes("go"));
  await new Promise((resolve) => setTimeout(resolve, 300)); // 명령이 앞으로 나와 Ctrl+C 를 받을 시간
  r.runs.stop(r.run.id);
  await r.ended();
});
test("도는 중에 같은 자리를 다시 실행하면 하나만 돈다", PTY, async () => {
  const r = go("sleep 60");
  assert.equal(r.runs.start({ place: place("sleep 60"), command: "sleep 60", cwd: "/tmp", workspaceId: "w", cols: 80, rows: 16 }).id, r.run.id);
  r.runs.closeWorkspace("w");
  assert.equal(r.runs.list().length, 0);
  await r.ended();
});
test("프롬프트가 붙은 예시는 명령만", () => {
  assert.equal(commandOf("$ npm i\nadded 3\n$ echo a \\\n> b\n"), "npm i\necho a \\\nb");
  assert.equal(commandOf("npm i\nnpm test\n"), "npm i\nnpm test");
});
test("세션에 넘길 결과는 끝쪽을 남기고 백틱이 있어도 블록이 깨지지 않는다", () => {
  const run = { id: "r", place: place("cat a.md"), cwd: "/tmp", exit: 1 };
  const { text } = resultItem(run, `${"x".repeat(30_000)}\n\`\`\`js\n끝`);
  assert.match(text, /폴더 \/tmp, 종료 코드 1\./);
  assert.match(text, /끝 20000자만[^]*````\nx+\n```js\n끝\n````$/);
  assert.match(resultItem(run, "").text, /출력은 없었습니다\.$/);
});
