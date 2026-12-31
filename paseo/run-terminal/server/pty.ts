import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

/*
 * 가상 터미널에서 셸 명령 하나를 돌린다. Paseo 터미널 API 로 만들면 워크스페이스에 터미널 탭이 따로 생겨 직접 띄운다.
 * Node 에는 PTY 가 없어 macOS 의 python3 로 연다. 입력·크기 변경은 표준 입력에 JSON 한 줄씩 보낸다.
 * 표준 입력이 닫히면(플러그인이 내려가면) 돌던 명령도 끈다.
 */
const HELPER = `
import fcntl, json, os, pty, select, signal, struct, sys, termios, time
cols, rows = int(sys.argv[1]), int(sys.argv[2])
def size(fd, c, r): fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
gate_r, gate_w = os.pipe()
pid, fd = pty.fork()
if pid == 0:
    os.close(gate_w); os.read(gate_r, 1); os.close(gate_r)
    os.execvp(sys.argv[3], sys.argv[3:])
os.close(gate_r); size(fd, cols, rows); os.close(gate_w)
def hit(sig):
    for group in {pid, fg()}:
        try: os.killpg(group, sig)
        except OSError: pass
def fg():
    try: return os.tcgetpgrp(fd) or pid
    except OSError: return pid
def out(data):
    while data: data = data[os.write(1, data):]
pending, inputs, status, kills = b"", [0, fd], None, []
def end():
    now = time.time(); kills[:] = [(now, signal.SIGHUP), (now, signal.SIGTERM), (now + 3, signal.SIGKILL)]
while True:
    ready = select.select(inputs, [], [], 0.1)[0]
    if fd in ready:
        try: data = os.read(fd, 65536)
        except OSError: data = b""
        if data:
            try: out(data)
            except OSError: end()
        else: inputs.remove(fd)
    if 0 in ready:
        chunk = os.read(0, 65536)
        if not chunk: inputs.remove(0); end()
        pending += chunk
        *lines, pending = pending.split(b"\\n")
        for line in lines:
            message = json.loads(line)
            if "data" in message:
                data = message["data"].encode()
                try:
                    while data: data = data[os.write(fd, data):]
                except OSError: pass
            elif "cols" in message:
                try: size(fd, message["cols"], message["rows"])
                except OSError: pass
            elif message.get("kill"): end()
    while kills and kills[0][0] <= time.time(): hit(kills.pop(0)[1])
    if status is None:
        done, code = os.waitpid(pid, os.WNOHANG)
        if done: status = code
    if status is not None and fd not in ready: break
sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status))
`;

export interface Pty {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

interface PtyEvents {
  data(text: string): void;
  exit(code: number): void;
}

export type OpenPty = (input: { command: string; cwd: string; cols: number; rows: number; env: Record<string, string> }, on: PtyEvents) => Pty;

export const openPty: OpenPty = (input, on) => {
  // 사용자가 터미널에 붙여 넣은 것과 같게 돌린다: 로그인·대화형 zsh(.zshrc 의 PATH·함수·별칭), 「#」 주석 허용.
  const shell = ["/bin/zsh", "-lic", 'setopt interactivecomments; eval "$1"', "zsh", input.command];
  const child = spawn("/usr/bin/python3", ["-I", "-c", HELPER, String(input.cols), String(input.rows), ...shell], {
    cwd: input.cwd,
    env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", LANG: process.env.LANG ?? "en_US.UTF-8", ...input.env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  return attach(child, on);
};

/** 가상 터미널을 연 도우미 프로세스와 잇는다. Windows 의 도우미(terminal/windows-pty.cjs)도 같은 메시지를 받는다. */
export function attach(child: ChildProcessWithoutNullStreams, on: PtyEvents): Pty {
  const decoder = new StringDecoder("utf8");
  child.stdout.on("data", (chunk: Buffer) => on.data(decoder.write(chunk)));
  child.stderr.on("data", (chunk: Buffer) => on.data(chunk.toString("utf8").replace(/\n/g, "\r\n")));
  child.stdin.on("error", () => {});
  let ended = false;
  const finish = (code: number) => {
    if (ended) return;
    ended = true;
    on.exit(code);
  };
  child.on("error", (error) => {
    on.data(`${error.message}\r\n`);
    finish(127);
  });
  child.on("close", (code) => finish(code ?? 1));
  const send = (message: object) => {
    if (child.stdin.writable) child.stdin.write(`${JSON.stringify(message)}\n`);
  };
  return { write: (data) => send({ data }), resize: (cols, rows) => send({ cols, rows }), kill: () => send({ kill: true }) };
}
