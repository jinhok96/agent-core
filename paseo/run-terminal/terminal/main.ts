import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FONT_SIZE, ROWS, type FrameTheme, type FromFrame, type ToFrame } from "../shared/frame";

/* 코드 블록 아래 HtmlFrame 안에서 도는 터미널 페이지. 색은 body 의 data-theme 로 받는다. */

const MIN_ROWS = 1;
const host = document.getElementById("terminal")!;
const post = (message: FromFrame) => window.parent.postMessage(message, "*");
const isLight = (hex: string) => {
  const n = parseInt(hex.slice(1, 7), 16);
  return ((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114 > 140;
};
// Paseo 터미널과 같은 ANSI 색(styles/theme.ts 의 어두운 테마). 밝은 테마는 xterm 의 대비 보정에 맡긴다.
const ANSI: ITheme = {
  red: "#e07070", green: "#5dba80", yellow: "#d4a44a", blue: "#6a9de0", magenta: "#b07ad0", cyan: "#4aabb8", white: "#d4d4d8",
  brightRed: "#e89090", brightGreen: "#7ecf9a", brightYellow: "#e0be6e", brightBlue: "#8ab4e8", brightMagenta: "#c49ae0", brightCyan: "#6ec2cc", brightWhite: "#f0f0f2",
};

const terminal = new Terminal({ rows: ROWS, cols: 80, fontFamily: 'Menlo, Consolas, "DejaVu Sans Mono", monospace', fontSize: FONT_SIZE, lineHeight: 1.3, scrollback: 5000, cursorStyle: "bar", cursorBlink: true, macOptionIsMeta: true });
const paint = (t: FrameTheme) => {
  document.body.style.background = t.background;
  terminal.options.theme = { ...ANSI, background: t.background, foreground: t.foreground, cursor: t.foreground, cursorAccent: t.background, selectionBackground: t.selection };
  terminal.options.minimumContrastRatio = isLight(t.background) ? 4.5 : 1;
};
// ConPTY 는 화면을 스스로 다시 그린다. xterm 이 접힌 줄을 따로 맞추면 폭을 바꿀 때 글이 겹친다.
const conptyBuild = Number(document.body.dataset.conpty);
if (conptyBuild) terminal.options.windowsPty = { backend: "conpty", buildNumber: conptyBuild };
const fit = new FitAddon();
terminal.loadAddon(fit);
terminal.loadAddon(new WebLinksAddon((_event, url) => post({ type: "open", url })));
paint(JSON.parse(document.body.dataset.theme!));
terminal.open(host);

/** 화면에 남은 글(색·진행 막대의 덮어쓰기를 뺀 것). 폭 때문에 접힌 줄은 한 줄로 잇는다. */
const screenText = () => {
  const buffer = terminal.buffer.normal;
  const lines: string[] = [];
  for (let y = 0; y < buffer.length; y++) {
    const line = buffer.getLine(y)!;
    const text = line.translateToString(!buffer.getLine(y + 1)?.isWrapped);
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return lines.join("\n").trimEnd();
};
let ended = false;
let height = 0;
/** 보일 높이를 알린다. 터미널은 늘 ROWS 줄이고, 아직 안 쓴 아래쪽은 페이지 높이로 가린다. */
const measure = () => {
  const buffer = terminal.buffer.active;
  let used = ROWS;
  if (buffer.type === "normal" && buffer.baseY === 0) {
    // 출력이 줄바꿈으로 끝나 커서만 있는 빈 줄은 세지 않는다(한 줄 출력이 끝날 때 높이가 늘었다 줄지 않게).
    used = ended || buffer.cursorX === 0 ? buffer.cursorY : buffer.cursorY + 1;
    for (let y = ROWS - 1; y >= used; y--) if (buffer.getLine(y)?.translateToString(true)) used = y + 1;
  }
  const screen = host.querySelector(".xterm-screen")!.getBoundingClientRect();
  const next = Math.ceil((screen.height / ROWS) * Math.max(MIN_ROWS, used)) + 2 * host.offsetTop;
  if (next !== height) post({ type: "height", height: (height = next) });
};
const resize = () => {
  const cols = fit.proposeDimensions()?.cols;
  if (!cols || cols === terminal.cols) return;
  terminal.resize(cols, ROWS);
  post({ type: "size", cols, rows: ROWS });
};
terminal.onWriteParsed(measure);
terminal.onData((data) => {
  // 지난 출력을 다시 그리는 동안 xterm 이 만드는 응답(커서 위치 등)은 명령에 보내지 않는다.
  if (!ended && !replaying) post({ type: "input", data });
});
let replaying = false;

window.addEventListener("message", (event) => {
  const message = event.data as ToFrame;
  if (message?.type === "output") {
    if (!message.reset) return terminal.write(message.data);
    terminal.reset();
    replaying = true;
    terminal.write(message.data, () => {
      replaying = false;
      measure();
    });
  } else if (message?.type === "exit") {
    ended = true;
    terminal.options.disableStdin = true;
    terminal.write("\x1b[?25l", measure);
    terminal.blur();
  } else if (message?.type === "focus") {
    terminal.focus();
  } else if (message?.type === "copy") {
    post({ type: "text", text: screenText() });
  } else if (message?.type === "theme") paint(message.theme);
});
window.addEventListener("focus", () => !ended && terminal.focus());
new ResizeObserver(resize).observe(host);
resize();
measure();
post({ type: "size", cols: terminal.cols, rows: ROWS });
post({ type: "ready" });
