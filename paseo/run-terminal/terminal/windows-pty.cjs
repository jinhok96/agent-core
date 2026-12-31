// Windows 에서 명령 하나를 ConPTY 로 돌린다. server/pty-windows.ts 가 띄우고, 표준 입력으로 JSON 한 줄씩 받는다(server/pty.ts 의 python 도우미와 같은 메시지).
// 표준 입력이 닫히면(플러그인이 내려가면) 돌던 명령도 끈다.
// @lydell/node-pty-win32-x64 는 공식 node-pty 에서 Windows x64 파일만 담은 패키지라 macOS·Linux 에는 깔리지 않는다.
const { fork } = require("node:child_process");
const { dirname, join } = require("node:path");
const { createInterface } = require("node:readline");
const PTY = "@lydell/node-pty-win32-x64";

const [cols, rows, file, ...args] = process.argv.slice(2);
const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
const terminal = require(PTY).spawn(file, args, { cols: Number(cols), rows: Number(rows), cwd: process.cwd(), env });

const leave = (code) => process.stdout.write("", () => process.exit(code));
process.stdout.on("error", () => end());
terminal.onData((data) => process.stdout.write(data));
// 대화형 bash 는 Ctrl+C 로 끊기면 130 이 아니라 1 로 끝난다. 화면이 「중지함」으로 보이게 맞춘다.
let lastInput = "";
terminal.onExit(({ exitCode }) => leave(exitCode === 1 && lastInput === "\x03" ? 130 : exitCode));

/**
 * 이 콘솔에 붙은 프로세스를 모두 끈다. node-pty 의 kill 은 콘솔을 먼저 닫아 목록을 놓칠 수 있어 직접 한다.
 * 셸이 이미 끝났으면 목록이 빈다. 그 PID 는 다른 프로세스가 쓰고 있을 수 있어 끄지 않고, 콘솔을 닫아 남은 것을 끝낸다.
 */
let ending = false;
function end() {
  if (ending) return;
  ending = true;
  const close = () => {
    terminal.kill();
    setTimeout(() => leave(1), 1000);
  };
  const late = setTimeout(close, 3000);
  const list = fork(join(dirname(require.resolve(PTY)), "conpty_console_list_agent.js"), [String(terminal.pid)]);
  list.on("error", () => {});
  list.on("message", ({ consoleProcessList }) => {
    if (!consoleProcessList.length) {
      clearTimeout(late);
      return close();
    }
    for (const pid of consoleProcessList)
      try {
        if (pid !== list.pid) process.kill(pid);
      } catch {
        // 이미 끝났다.
      }
  });
}

createInterface({ input: process.stdin })
  .on("line", (line) => {
    const message = JSON.parse(line);
    try {
      if (message.kill) end();
      else if ("data" in message) terminal.write((lastInput = message.data));
      else terminal.resize(message.cols, message.rows);
    } catch {
      // 그사이 끝났다.
    }
  })
  .on("close", end);
