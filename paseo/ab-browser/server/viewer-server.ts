import { execFile, type ExecFileOptions } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { delimiter, join } from "node:path";
import { childEnv, PATH, WINDOWS } from "./core/system";
import { VIEWER_HTML } from "./viewer-html";

/*
 * 브라우저 패널의 뷰어 페이지와, 뷰어가 부르는 agent-browser 명령 API 를 서빙하는 로컬 HTTP 서버. 127.0.0.1 에서만 듣는다.
 * 주소에 무작위 토큰을 넣어 다른 localhost 페이지가 이 API 로 브라우저를 조작하지 못하게 한다.
 * 화면·입력은 뷰어가 agent-browser 스트림 WebSocket 에 직접 붙어 주고받고, 이 서버는 이동·뷰포트·요소 선택처럼 CLI 가 필요한 일만 한다.
 */

export type ViewerServer = { urlFor(session: string, url?: string): string; close(): Promise<void> };

const BIN = ["/opt/homebrew/bin/agent-browser", "/usr/local/bin/agent-browser"].find((p) => existsSync(p)) ?? "agent-browser";
const SESSION = /^[\p{L}\p{N}_-]{1,64}$/u;

/** npm 이 PATH 의 폴더에 까는 것은 .cmd 라 줄바꿈이 든 인자를 넘길 수 없어, 그것이 부르는 실행 파일을 바로 부른다. 플러그인이 뜬 뒤에 깔아도 되게 부를 때 찾는다. */
function windowsExe() {
  const places = ["agent-browser.exe", "node_modules/agent-browser/bin/agent-browser-win32-x64.exe", "node_modules/agent-browser/node_modules/@agent-browser/cli-win32-x64-msvc/bin/agent-browser.exe"];
  return PATH.split(delimiter).filter(Boolean).flatMap((dir) => places.map((place) => join(dir, place))).find((file) => existsSync(file));
}

function agentBrowser(args: string[], options: ExecFileOptions, env: Record<string, string> | undefined, done: (error: Error | null, stdout: string, stderr: string) => void) {
  if (!WINDOWS) return void execFile(BIN, args, { ...options, encoding: "utf8", env: env && { ...process.env, ...env } }, done);
  const exe = windowsExe();
  if (!exe) return done(new Error("agent-browser 를 찾지 못했습니다. npm install -g agent-browser 로 설치하세요"), "", "");
  // 명령줄은 32,767자까지라 화면 점검 같은 긴 코드는 표준 입력으로 넘긴다.
  const [name, code, ...rest] = args.slice(args[2] === "--json" ? 3 : 2), long = name === "eval" && code !== undefined && !code.startsWith("-") && !rest.length;
  const child = execFile(exe, long ? [...args.slice(0, -1), "--stdin"] : args, { ...options, encoding: "utf8", env: childEnv(env), windowsHide: true }, done);
  child.stdin?.on("error", () => {});
  child.stdin?.end(long ? code : undefined);
}

type CliResult = { success: boolean; data: unknown; error: string | null };

/** agent-browser 를 --json 으로 돌려 결과 JSON 을 돌려준다. 셸을 거치지 않는다. */
export function cli(session: string, args: string[], timeout = 30_000, env?: Record<string, string>): Promise<CliResult> {
  return new Promise((resolve) => {
    agentBrowser(["--session", session, "--json", ...args], { timeout, maxBuffer: 8 * 1024 * 1024 }, env, (error, stdout) => {
      try {
        resolve(JSON.parse(stdout) as CliResult);
      } catch {
        resolve({ success: false, data: null, error: error?.message ?? (stdout.trim() || "agent-browser 출력이 비었습니다") });
      }
    });
  });
}

/** 에이전트 도구용: agent-browser 를 사람이 읽는 출력으로 돌린다. 출력이 길면 앞부분만 돌려준다. */
export function runText(session: string, args: string[], signal: AbortSignal, env?: Record<string, string>): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolve) => {
    agentBrowser(["--session", session, ...args], { timeout: 5 * 60_000, maxBuffer: 32 * 1024 * 1024, signal }, env, (error, stdout, stderr) => {
      const text = (String(stdout) + (error ? "\n" + String(stderr || error.message) : "")).trim();
      resolve({ ok: !error, text: text.length > 60_000 ? text.slice(0, 60_000) + "\n…(잘림)" : text });
    });
  });
}

/** 스트림 포트. own(워크스페이스 세션)이면 브라우저가 꺼져 있을 때 켠다. */
async function attach(session: string, own: boolean) {
  const status = async () => (await cli(session, ["stream", "status"])).data as { connected?: boolean; port?: number } | null;
  let s = await status();
  if (!s?.connected) {
    if (!own) throw new Error(`${session} 세션 브라우저가 꺼져 있습니다`);
    const opened = await cli(session, ["open"], 60_000);
    if (!opened.success) throw new Error(opened.error ?? "브라우저를 켜지 못했습니다");
    s = await status();
  }
  if (!s?.port) throw new Error("스트림 포트를 받지 못했습니다");
  return { port: s.port };
}

/** 그 세션이 띄운 브라우저의 CDP 주소. */
export async function cdpUrl(session: string, env?: Record<string, string>) {
  const data = (await cli(session, ["get", "cdp-url"], 10_000, env)).data as { cdpUrl?: string; url?: string; result?: string } | string | null;
  return String((typeof data === "string" ? data : (data?.cdpUrl ?? data?.url ?? data?.result)) ?? "");
}

/*
 * 선명한 화면. 헤드리스 Chrome 의 스트림(screencast)은 화면 배율과 상관없이 CSS 픽셀 크기로만 와서 레티나에서 흐리다.
 * 화면이 멈췄을 때 뷰어가 부르면 CDP 로 보이는 영역을 배율 scale 로 찍어 돌려준다(에뮬레이션은 건드리지 않는다).
 */
const cdpPorts = new Map<string, string>();
async function cdpPort(session: string) {
  const known = cdpPorts.get(session);
  if (known) return known;
  const raw = await cdpUrl(session);
  const port = /:(\d+)\//.exec(raw)?.[1];
  if (!port) throw new Error("CDP 주소를 받지 못했습니다");
  cdpPorts.set(session, port);
  return port;
}

export type Cdp = { call(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>; on(event: string, fn: (params: Record<string, unknown>) => void): void; close(): void };
export function openCdp(url: string): Promise<Cdp> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const pending = new Map<number, { ok(v: Record<string, unknown>): void; fail(e: Error): void }>();
    const events = new Map<string, (params: Record<string, unknown>) => void>();
    let id = 0;
    ws.onmessage = (m) => {
      const d = JSON.parse(String(m.data)) as { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message: string } };
      if (d.method) events.get(d.method)?.(d.params ?? {});
      const p = d.id ? pending.get(d.id) : undefined;
      if (!p) return;
      pending.delete(d.id!);
      if (d.error) p.fail(new Error(d.error.message));
      else p.ok(d.result ?? {});
    };
    ws.onerror = () => reject(new Error("CDP 연결 실패"));
    // 탭이 닫히거나 브라우저가 다시 떠 소켓이 끊기면 기다리던 호출을 풀어 준다(안 풀면 HTTP 응답이 영영 안 간다).
    ws.onclose = () => {
      reject(new Error("CDP 연결이 끊겼습니다"));
      for (const p of pending.values()) p.fail(new Error("CDP 연결이 끊겼습니다"));
      pending.clear();
    };
    ws.onopen = () =>
      resolve({
        call: (method, params = {}) =>
          new Promise((ok, fail) => {
            // 이미 끊긴 소켓에 보내면 답도 오류도 오지 않는다.
            if (ws.readyState !== WebSocket.OPEN) return fail(new Error("CDP 연결이 끊겼습니다"));
            pending.set(++id, { ok, fail });
            ws.send(JSON.stringify({ id, method, params }));
          }),
        on: (event, fn) => void events.set(event, fn),
        close: () => ws.close(),
      });
  });
}

/** 그 탭(target)에 CDP 로 붙어 fn 을 돌린다. 브라우저가 다시 떠 포트가 바뀌었으면 한 번 다시 찾는다. */
async function withPage<T>(session: string, targetId: string, fn: (cdp: Cdp) => Promise<T>): Promise<T> {
  if (typeof WebSocket !== "function") throw new Error("이 Node 에는 WebSocket 이 없습니다");
  let cdp: Cdp;
  try {
    cdp = await openCdp(`ws://127.0.0.1:${await cdpPort(session)}/devtools/page/${targetId}`);
  } catch {
    cdpPorts.delete(session);
    cdp = await openCdp(`ws://127.0.0.1:${await cdpPort(session)}/devtools/page/${targetId}`);
  }
  try {
    return await fn(cdp);
  } finally {
    cdp.close();
  }
}

function sharp(session: string, targetId: string, scale: number) {
  return withPage(session, targetId, async (cdp) => {
    const m = (await cdp.call("Page.getLayoutMetrics")).cssVisualViewport as { pageX: number; pageY: number; clientWidth: number; clientHeight: number };
    const shot = await cdp.call("Page.captureScreenshot", {
      format: "jpeg",
      quality: 90,
      clip: { x: m.pageX, y: m.pageY, width: m.clientWidth, height: m.clientHeight, scale },
    });
    return { data: String(shot.data), width: m.clientWidth, height: m.clientHeight };
  });
}

/*
 * macOS 편집 단축키(⌘A·⌘Z·⌘←…)는 렌더러가 아니라 OS 편집 명령으로 처리돼, 키 이벤트만 보내면 페이지에서 아무 일도 없다.
 * agent-browser 스트림은 CDP 의 commands 를 넘기지 않으므로 여기서 CDP 로 직접 보낸다. 명령 이름은 Chrome 편집 명령만 받는다.
 */
const EDIT_COMMANDS = new Set([
  "selectAll", "undo", "redo", "cut", "copy", "delete",
  "moveToBeginningOfLine", "moveToEndOfLine", "moveToBeginningOfDocument", "moveToEndOfDocument", "moveWordLeft", "moveWordRight",
  "moveToBeginningOfLineAndModifySelection", "moveToEndOfLineAndModifySelection",
  "moveToBeginningOfDocumentAndModifySelection", "moveToEndOfDocumentAndModifySelection",
  "moveWordLeftAndModifySelection", "moveWordRightAndModifySelection",
  "deleteToBeginningOfLine", "deleteWordBackward", "deleteWordForward",
]);

function editKey(session: string, targetId: string, body: Record<string, unknown>) {
  const command = String(body.command ?? "");
  if (!EDIT_COMMANDS.has(command)) throw new Error("모르는 편집 명령입니다");
  const key = { key: String(body.key ?? ""), code: String(body.code ?? ""), windowsVirtualKeyCode: num(body.vk) || 0, modifiers: num(body.modifiers) || 0 };
  return withPage(session, targetId, async (cdp) => {
    await cdp.call("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key, commands: [command] });
    await cdp.call("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    return true;
  });
}

/**
 * 마우스 아래 요소의 커서. 스트림에는 커서가 오지 않아 페이지의 CSS cursor 를 읽어 뷰어 커서로 쓴다.
 * auto 는 브라우저처럼 링크면 pointer, 글 입력칸·글자 위면 text 로 푼다.
 */
function cursorScript(x: number, y: number) {
  return `(() => { const el = document.elementFromPoint(${x}, ${y}); if (!el) return "default";
  const c = getComputedStyle(el).cursor; if (c && c !== "auto") return c;
  if (el.closest("a[href], button, [role=button], label[for], summary, select")) return el.closest("a[href]") ? "pointer" : "default";
  if (el.closest("input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]), textarea, [contenteditable=''], [contenteditable=true]")) return "text";
  const r = document.caretRangeFromPoint && document.caretRangeFromPoint(${x}, ${y});
  if (r && r.startContainer.nodeType === 3 && r.startContainer.textContent.trim()) {
    const b = r.getBoundingClientRect(); if (Math.abs(b.top + b.height / 2 - ${y}) < Math.max(b.height, 12)) return "text"; }
  return "default"; })()`;
}

/** 지금 고른 글자. 입력칸 안의 선택도 읽는다. */
const SELECTION_JS = `(() => { const a = document.activeElement;
  if (a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA") && typeof a.selectionStart === "number") return a.value.slice(a.selectionStart, a.selectionEnd);
  return String(getSelection()); })()`;

/** 뷰어 좌표(CSS px)의 요소 정보. commit 이면 붙여 넣을 상세 정보까지 만든다. */
function pickScript(x: number, y: number, commit: boolean) {
  return `(() => {
  const el = document.elementFromPoint(${x}, ${y});
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const cls = typeof el.className === "string" ? el.className.trim().split(/\\s+/).filter(Boolean) : [];
  const name = el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + cls.slice(0, 3).map((c) => "." + c).join("");
  const out = { label: name, w: Math.round(r.width), h: Math.round(r.height), rect: { x: r.x, y: r.y, width: r.width, height: r.height } };
  if (!${commit}) return out;
  const path = [];
  for (let n = el; n && n.nodeType === 1 && path.length < 6; n = n.parentElement) {
    if (n.id) { path.unshift(n.tagName.toLowerCase() + "#" + CSS.escape(n.id)); break; }
    const p = n.parentElement;
    const same = p ? Array.from(p.children).filter((c) => c.tagName === n.tagName) : [];
    path.unshift(n.tagName.toLowerCase() + (same.length > 1 ? ":nth-of-type(" + (same.indexOf(n) + 1) + ")" : ""));
  }
  const cs = getComputedStyle(el);
  const styles = ["display", "position", "width", "height", "color", "background-color", "font-size", "padding", "margin", "gap", "overflow"]
    .map((k) => k + ": " + cs.getPropertyValue(k)).join("; ");
  const text = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 200);
  const copy = document.implementation.createHTMLDocument("").importNode(el, true), KEEP_OUT = "input:not([type=button], [type=submit], [type=reset], [type=checkbox], [type=radio])";
    // 입력 칸에 적은 것은 value 속성에 남는다(React). 비밀번호일 수 있어 요청 글에 싣지 않는다.
    for (const e of [copy, ...copy.querySelectorAll(KEEP_OUT)]) if (e.matches(KEEP_OUT)) e.removeAttribute("value");
    const html = copy.outerHTML.length > 600 ? copy.outerHTML.slice(0, 600) + "…" : copy.outerHTML;
  out.detail = ["[브라우저 요소] " + location.href, "element: " + name + " (" + out.w + "×" + out.h + ")", "selector: " + path.join(" > "),
    text ? "text: " + text : "", "styles: " + styles, "html: " + html].filter(Boolean).join("\\n");
  return out;
})()`;
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk;
      if (body.length > 64 * 1024) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(body ? (JSON.parse(body) as Record<string, unknown>) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : NaN);

function target(body: Record<string, unknown>) {
  const id = String(body.targetId ?? "");
  if (!/^[A-Fa-f0-9]{8,64}$/.test(id)) throw new Error("탭 id 가 잘못됐습니다");
  return id;
}

/** 뷰어가 부를 수 있는 명령. 임의 인자를 넘기지 않고 여기 있는 것만 만든다. */
async function command(session: string, body: Record<string, unknown>): Promise<unknown> {
  switch (body.op) {
    case "sessions":
      return ((await cli(session, ["session", "list"])).data as { sessions?: string[] } | null)?.sessions ?? [];
    case "attach":
      return attach(session, body.own === true);
    case "open": {
      const url = String(body.url ?? "").trim();
      if (!url) throw new Error("주소가 비었습니다");
      return cli(session, ["open", url], 60_000);
    }
    case "back":
    case "forward":
    case "reload":
      return cli(session, [body.op]);
    case "viewport": {
      const [w, h, s] = [num(body.width), num(body.height), num(body.scale)].map(Math.round);
      if (!(w >= 200 && h >= 150 && w <= 4000 && h <= 4000 && s >= 1 && s <= 3)) throw new Error("뷰포트 값이 잘못됐습니다");
      return cli(session, ["set", "viewport", String(w), String(h), String(s)]);
    }
    case "pick": {
      const [x, y] = [num(body.x), num(body.y)];
      if (Number.isNaN(x) || Number.isNaN(y)) throw new Error("좌표가 잘못됐습니다");
      const r = await cli(session, ["eval", `JSON.stringify(${pickScript(x, y, body.commit === true)})`], 10_000);
      const result = (r.data as { result?: unknown } | null)?.result;
      return typeof result === "string" ? JSON.parse(result) : null;
    }
    case "sharp": {
      const scale = num(body.scale);
      if (!(scale > 0 && scale <= 4)) throw new Error("배율이 잘못됐습니다");
      return sharp(session, target(body), scale);
    }
    case "selection":
      return withPage(session, target(body), async (cdp) => {
        const r = (await cdp.call("Runtime.evaluate", { expression: SELECTION_JS, returnByValue: true })).result as { value?: unknown };
        return typeof r?.value === "string" ? r.value : "";
      });
    case "key":
      return editKey(session, target(body), body);
    case "insert": {
      const text = String(body.text ?? "");
      if (!text || text.length > 200_000) throw new Error("붙여 넣을 글이 비었거나 너무 깁니다");
      return withPage(session, target(body), (cdp) => cdp.call("Input.insertText", { text }).then(() => true));
    }
    case "cursor":
      return withPage(session, target(body), async (cdp) => {
        const x = num(body.x), y = num(body.y);
        if (Number.isNaN(x) || Number.isNaN(y)) return "default";
        const r = (await cdp.call("Runtime.evaluate", { expression: cursorScript(x, y), returnByValue: true })).result as { value?: unknown };
        return typeof r?.value === "string" ? r.value : "default";
      });
    case "media": {
      const scheme = String(body.scheme ?? "");
      if (!["dark", "light", "no-preference"].includes(scheme)) throw new Error("테마가 잘못됐습니다");
      return cli(session, ["set", "media", scheme]);
    }
    case "devtools": {
      // inspector.html 은 원격 대상이면 페이지 미리보기를 왼쪽에 하나 더 붙여, 미리보기가 없는 devtools_app.html 을 쓴다.
      const port = await cdpPort(session);
      return `http://127.0.0.1:${port}/devtools/devtools_app.html?ws=127.0.0.1:${port}/devtools/page/${target(body)}`;
    }
    default:
      throw new Error("모르는 명령입니다");
  }
}

export function startViewerServer(): Promise<ViewerServer> {
  const token = randomBytes(16).toString("hex");
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const [, first, rest] = url.pathname.split("/");
    if (first !== token) return send(res, 404, { error: "not found" });
    if (req.method === "GET" && !rest) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(VIEWER_HTML);
    }
    if (req.method === "POST" && rest === "api") {
      try {
        const body = await readJson(req);
        const session = String(body.session ?? "");
        if (!SESSION.test(session)) return send(res, 400, { error: "세션 이름이 잘못됐습니다" });
        return send(res, 200, { result: await command(session, body) });
      } catch (e) {
        return send(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
    }
    send(res, 404, { error: "not found" });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        urlFor: (session, start) => {
          const q = new URLSearchParams({ session });
          if (start) q.set("url", start);
          return `http://127.0.0.1:${port}/${token}/?${q}`;
        },
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}
