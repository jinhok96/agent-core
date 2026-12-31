import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { type Device, deviceCommands } from "../shared/device";
import { REACT_HOOK_JS } from "../shared/react-hook";
import { closeShots, lockedShot } from "./shot";

/*
 * 네이티브 브라우저 탭. Paseo 앱을 --remote-debugging-port=9333 으로 띄우면(Windows 는 환경 변수 PASEO_ELECTRON_FLAGS) 패널이 탭 안에 진짜 webview 를 붙이고,
 * agent-browser 는 이 프록시를 거쳐 그 webview 에 CDP 로 붙는다.
 * 9333 은 Paseo 창 전체가 보이는 포트라, 프록시가 워크스페이스마다 그 패널 webview 대상만 보이게 거르고
 * 앱을 끄거나 새 창을 여는 명령(Browser.close·Target.createTarget 등)을 막는다.
 * agent-browser 는 워크스페이스마다 만든 설정 파일(AGENT_BROWSER_CONFIG)의 cdp 주소로 이 프록시에 붙는다.
 */

export const UPSTREAM = "127.0.0.1:9333";
const PORT = 9334;
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const BLOCKED_BROWSER = new Set(["Browser.close", "Browser.crash", "Target.createTarget", "Target.createBrowserContext", "Target.disposeBrowserContext"]);
const TARGET_SCOPED = new Set(["Target.attachToTarget", "Target.closeTarget", "Target.activateTarget", "Target.detachFromTarget"]);

type CdpTarget = { id: string; type: string; url: string; webSocketDebuggerUrl?: string };

/**
 * Paseo 앱이 디버깅 포트로 떠 있는지. 세션 env 는 열 때 한 번 정해지므로, 앱이 잠깐 바빠 늦은 것을 「없음」으로 보면
 * 그 세션의 agent-browser 가 끝까지 사용자 탭이 아닌 헤드리스 Chrome 에 붙는다. 그래서 넉넉히 기다리고 한 번 더 묻는다.
 */
export async function nativeAvailable() {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return (await fetch(`http://${UPSTREAM}/json/version`, { signal: (AbortSignal as unknown as { timeout(ms: number): AbortSignal }).timeout(1500) })).ok;
    } catch (error) {
      // 포트가 닫혀 있으면(앱이 포트 없이 뜸) 바로 끝낸다. 시간 초과만 다시 묻는다.
      if ((error as { name?: string }).name !== "TimeoutError") return false;
    }
  }
  return false;
}

const CAPTURE_METHODS = new Set(["Page.captureScreenshot"]);
const CAPTURE_WAIT_MS = 8000;
/** 탭이 뜨기를, 저장한 주소가 응답하기를 기다리는 시간. */
const OPEN_WAIT_MS = 20_000;
const listTargets = (): Promise<CdpTarget[]> => fetch(`http://${UPSTREAM}/json/list`).then((r) => r.json() as Promise<CdpTarget[]>);

/** 재시작해도 설정 파일의 주소가 그대로 맞도록 토큰을 파일에 둔다(이 사용자만 읽음). */
function loadToken(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "token");
  if (existsSync(file)) {
    const saved = readFileSync(file, "utf8").trim();
    // 쓰다 만 빈 파일이면 빈 토큰이 인증을 통과하므로 새로 만든다.
    if (/^[0-9a-f]{32}$/.test(saved)) return saved;
  }
  const token = randomBytes(16).toString("hex");
  writeFileSync(file, token, { mode: 0o600 });
  return token;
}

/** 사용자 설정(~/.agent-browser/config.json)에 cdp 주소만 얹는다. --config 를 쓰면 사용자 설정을 읽지 않기 때문이다. */
function userConfig(): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(join(homedir(), ".agent-browser", "config.json"), "utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** agent-browser 가 붙을 때마다 심는 initScripts 수(읽을 수 없는 파일은 건너뛴다). */
function initScriptCount() {
  const files = userConfig().initScripts;
  return Array.isArray(files) ? files.filter((f) => typeof f === "string" && existsSync(f)).length : 0;
}

const BLANK_HTML = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>새 탭</title>
<style>:root{color-scheme:light dark}body{margin:0;height:100vh;display:grid;place-items:center;font:14px -apple-system,sans-serif;color:#71717a}</style>
</head><body>주소창에 주소를 입력하세요</body></html>`;

function encodeText(text: string) {
  const p = Buffer.from(text);
  let h: Buffer;
  if (p.length < 126) h = Buffer.from([0x81, p.length]);
  else if (p.length < 65536) h = Buffer.from([0x81, 126, p.length >> 8, p.length & 255]);
  else {
    h = Buffer.alloc(10);
    h[0] = 0x81;
    h[1] = 127;
    h.writeBigUInt64BE(BigInt(p.length), 2);
  }
  return Buffer.concat([h, p]);
}

/** 클라이언트(agent-browser)가 보낸 WebSocket 프레임을 글로 푼다. */
function frameDecoder(onText: (text: string) => void, onClose: () => void) {
  let buf = Buffer.alloc(0);
  let parts: Buffer[] = [];
  return (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = buf[0] & 0x80, op = buf[0] & 15, masked = buf[1] & 0x80;
      let len = buf[1] & 127, off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      const start = off + (masked ? 4 : 0), end = start + len;
      if (buf.length < end) return;
      let data = Buffer.from(buf.subarray(start, end));
      if (masked) {
        const mask = buf.subarray(off, off + 4);
        data = Buffer.from(data.map((b, i) => b ^ mask[i & 3]));
      }
      buf = buf.subarray(end);
      if (op === 8) return onClose();
      if (op === 9 || op === 10) continue;
      parts.push(data);
      if (fin) {
        onText(Buffer.concat(parts).toString());
        parts = [];
      }
    }
  };
}

export type Native = {
  /** 그 워크스페이스의 agent-browser 설정 파일 경로(없으면 만든다). */
  configFor(workspaceId: string, session: string): string;
  /** 앱이 webview 에 처음 띄울 빈 페이지 주소. */
  blankUrl: string;
  /** 그 워크스페이스 webview 의 CDP targetId. 없으면 앱에 띄우게 하고 기다린다. */
  targetFor(workspaceId: string): Promise<string>;
  /** 이미 떠 있는 탭의 지금 주소. 떠 있지 않으면 undefined(띄우지 않는다). */
  pageOf(workspaceId: string): Promise<string | undefined>;
  /** 탭 안 개발자도구 주소. */
  devtoolsUrl(targetId: string): string;
  /** 앱이 띄운 webview 의 상태를 받는다. ready 면 url 을 연다. 그 webview 의 targetId 를 돌려준다(모르면 undefined). */
  attached(report: { workspaceId: string; page: string; target?: string; url?: string; state: "ready" | "open" | "done" }): Promise<string | undefined>;
  /** 그 워크스페이스 페이지의 prefers-color-scheme 흉내. 연결을 열어 두는 동안 유지된다. */
  setMedia(workspaceId: string, scheme: "light" | "dark" | "no-preference", page?: string): Promise<void>;
  /** 그 워크스페이스 페이지의 기기 흉내(UA·터치). setMedia 와 같은 연결에 걸어 같이 유지된다. */
  setDevice(workspaceId: string, device: Device, page?: string): Promise<void>;
  close(): Promise<void>;
};

/** 앱 화면(paseo://app)이 가려졌는지(화면 잠금·디스플레이 꺼짐·창 숨김). 모르면 false. */
async function appHidden(): Promise<boolean> {
  const app = (await listTargets().catch(() => [])).find((t) => t.type === "page" && t.url.startsWith("paseo://app") && t.webSocketDebuggerUrl);
  if (!app) return false;
  return new Promise((resolve) => {
    const ws = new WebSocket(app.webSocketDebuggerUrl!);
    const done = (v: boolean) => {
      clearTimeout(timer);
      ws.close();
      resolve(v);
    };
    const timer = setTimeout(() => done(false), 1000);
    ws.onerror = () => done(false);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "document.visibilityState", returnByValue: true } }));
    ws.onmessage = ({ data }) => done((JSON.parse(String(data)) as { result?: { result?: { value?: unknown } } }).result?.result?.value === "hidden");
  });
}

/** 앱 화면이 가려졌는지를 몇 초 동안 기억한다(명령마다 묻지 않게). hiddenLast 는 마지막으로 안 값이다. */
let hiddenAt = 0;
let hiddenLast = false;
let hiddenNow: Promise<boolean> = Promise.resolve(false);
function appHiddenLately() {
  if (Date.now() - hiddenAt > 3000) {
    hiddenAt = Date.now();
    hiddenNow = appHidden().then((hidden) => (hiddenLast = hidden));
  }
  return hiddenNow;
}

/**
 * 화면이 잠기면 Chromium 이 CSS 전환·애니메이션을 시작하지 않아(pending), 여는 모달은 투명한 채로 남고 닫은 모달은 사라지지 않는다.
 * 잠긴 지 오래되면 requestAnimationFrame 도 1초에 한 번만 돈다. 사용자가 휴대폰으로 일을 시키는 동안이 늘 그렇다.
 * 애니메이션은 시작 시각을 적어 주면 화면을 그리지 않아도 시간대로 흘러가 끝나고, 프레임은 20ms 안에 오지 않으면 타이머로 대신 부른다.
 * 마지막 명령 뒤 5초까지만 한다.
 */
const KEEP_MOVING_JS = `(() => { const on = window.__abStart; window.__abStart = performance.now() + 5000; if (on > performance.now()) return;
  if (!window.__abRaf) { const raf = window.__abRaf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window), timers = new Map();
    const drop = (id) => { clearTimeout(timers.get(id)); timers.delete(id); caf(id); };
    window.requestAnimationFrame = (fn) => { if (performance.now() > window.__abStart) return raf(fn); const id = raf((t) => { drop(id); fn(t); }); timers.set(id, setTimeout(() => { drop(id); fn(performance.now()); }, 20)); return id; };
    window.cancelAnimationFrame = drop; }
  const seen = new WeakMap(), run = () => { const now = performance.now(); for (const a of document.getAnimations()) { if (!a.pending) continue; const at = seen.get(a) ?? (seen.set(a, now), now); if (now - at > 80 && a.timeline) a.startTime = a.timeline.currentTime; } if (now < window.__abStart) setTimeout(run, 40); }; run(); })()`;
/** 화면을 바꿀 수 있는 명령. */
const ACTS = /^(Input\.|Runtime\.(evaluate|callFunctionOn)$)/;

/**
 * agent-browser 가 붙을 때와 이동하기 바로 전(Fetch.enable, open --headers)에 보내는 준비 명령. 첫 주소가 뜨기 전에도 바로 Chromium 에 보낸다.
 * 여기와 ANSWER 에 없는 명령은 첫 주소가 뜬 뒤에 돌리므로, agent-browser 가 바뀌어 모르는 준비 명령이 생겨도 늦어질 뿐 틀린 답이 가지 않는다.
 */
const SETUP = /^(Page\.(enable|addScriptToEvaluateOnNewDocument)|(Runtime|Network|WebMCP|Fetch)\.enable|Runtime\.runIfWaitingForDebugger)$/;
const isSetup = (m: { method: string; params?: { expression?: string } }) => SETUP.test(m.method) || (m.method === "Runtime.evaluate" && m.params?.expression === "1");
/** 첫 주소가 뜨는 중에도 미루지 않는 명령. 가로챈 요청과 열린 alert 에 답하는 명령이라, 미루면 그 답을 기다리는 페이지가 뜨지 못한다. */
const ANSWER = /^(Fetch\..+|Page\.handleJavaScriptDialog)$/;
/** 첫 주소가 뜨는 중에 confirm·prompt 가 열리면 로드가 멈춰 미뤄 둔 명령이 끝나지 못하므로 이 오류로 바로 답한다. 창의 답은 사용자나 에이전트가 고른다. */
const ASKING = "페이지가 연 창이 답을 기다립니다. dialog accept 나 dialog dismiss 로 답한 뒤 다시 하세요";
/** relay 가 스스로 보내는 명령의 id. agent-browser 는 1 부터 센다. */
const STOP_ID = 2_000_000_000;
const FIRST_ID = STOP_ID + 1;
const INFO_ID = STOP_ID + 2;

/** webview 가 처음 열 주소(저장한 주소). 다 뜨거나 다른 주소로 옮기면 잊는다. */
type First = {
  url: string;
  /** 이동 명령을 보냈으면 그 명령이 나간 때. 아직 빈 페이지에 있으면 없다. */
  sent?: Promise<void>;
  /** 문서가 바뀌었는지. 그 전에는 Chromium 이 페이지로 가는 명령을 멈춰 둔다. */
  committed: boolean;
  done: Promise<void>;
  finish(): void;
};

type Navigated = { error?: unknown; result?: { errorText?: string } };

/**
 * dir: 토큰과 워크스페이스마다 만드는 agent-browser 설정을 두는 폴더.
 * requestReload: 앱에 그 워크스페이스 webview 의 reload()·reloadIgnoringCache() 를 부르게 한다. 받을 앱이 없으면 false.
 * onNavigate: agent-browser 가 붙어 있는 동안 페이지가 옮겨 간 주소(페이지 안 이동 포함).
 */
export function startNative(
  dir: string,
  requestShow: (workspaceId: string, blankUrl: string) => void,
  requestReload: (workspaceId: string, ignoreCache: boolean) => boolean,
  onNavigate: (workspaceId: string, url: string) => void,
): Promise<Native> {
  const token = loadToken(dir);
  const targets = new Map<string, string>(); // workspaceId -> targetId
  const conns = new Map<string, Set<() => void>>(); // workspaceId -> 연결 끊기
  let shut = false; // close() 뒤에는 새 relay 를 만들지 않는다.

  const dropConns = (workspaceId: string) => {
    for (const end of conns.get(workspaceId) ?? []) end();
    conns.delete(workspaceId);
  };

  const blankUrl = `http://127.0.0.1:${PORT}/${token}/blank`;
  const blanks = new Map<string, string>(); // webview 마다 다른 빈 페이지 주소 -> targetId
  const firsts = new Map<string, First>(); // targetId -> 아직 다 뜨지 않은 첫 주소
  const preparing = new Map<string, number>(); // workspaceId -> 붙어서 준비를 마치지 않은 에이전트 수
  const finding = new Map<string, Promise<string>>();
  const arrivals = new Map<string, (targetId: string) => void>(); // targetFor 가 기다리는 workspaceId
  const alive = async (targetId: string) => (await listTargets()).some((t) => t.id === targetId);

  /** 그 워크스페이스 webview 의 targetId. 모르거나 사라졌으면 앱에 webview 를 띄우게 하고, 앱이 attached 로 알릴 때까지 기다린다. */
  async function targetFor(workspaceId: string): Promise<string> {
    const known = targets.get(workspaceId);
    if (known && (await alive(known))) return known;
    const running = finding.get(workspaceId);
    if (running) return running;
    const search = new Promise<string>((ok, fail) => {
      const timer = setTimeout(() => fail(new Error("브라우저 탭이 열리지 않았습니다. Paseo 데스크톱 앱이 켜져 있는지 확인하세요")), OPEN_WAIT_MS);
      arrivals.set(workspaceId, (targetId) => (clearTimeout(timer), ok(targetId)));
      requestShow(workspaceId, blankUrl);
    }).finally(() => {
      finding.delete(workspaceId);
      arrivals.delete(workspaceId);
    });
    finding.set(workspaceId, search);
    return search;
  }

  /*
   * 첫 주소는 앱이 아니라 서버가 연다. 서버의 응답을 기다리는 주소로 옮기는 동안 Chromium 은 페이지로 가는 명령을 모두 멈춰,
   * 앱이 먼저 열면 에이전트가 준비 명령의 답을 받지 못해 다음 이동(open)도 못 보낸다. 그래서 에이전트가 붙는 중이면
   * 빈 페이지에서 준비를 마치게 한 뒤 그 연결로 첫 주소를 연다(relay). 이동 순서도 한 연결 안에서 정해져 첫 주소가 open 을 덮지 않는다.
   */
  const openFirst = (id: string, first: First) => {
    const sent = (first.sent = new Promise((ok) => {
      const ws = new WebSocket(`ws://${UPSTREAM}/devtools/page/${id}`);
      ws.onopen = () => (ws.send(JSON.stringify({ id: 1, method: "Page.navigate", params: { url: first.url } })), ok());
      ws.onmessage = ({ data }) => (ws.close(), ended(id, sent, JSON.parse(String(data)) as Navigated));
      ws.onclose = () => ok();
    }));
  };
  /** 첫 주소의 이동 명령이 답했다. 문서를 바꾸지 않고 끝나는 주소(다운로드·204·잘못된 주소)는 더 기다릴 것이 없다. */
  const ended = (id: string, sent: First["sent"], { error, result }: Navigated) => {
    // 멈추고 다시 연 것이면 sent 가 바뀌어 있다.
    if ((error || result?.errorText === "net::ERR_ABORTED") && firsts.get(id)?.sent === sent) forget(id);
  };
  const forget = (id: string) => {
    const first = firsts.get(id);
    firsts.delete(id);
    first?.finish();
  };
  /** 에이전트가 준비를 마치거나 떠날 때 부를 함수를 돌려준다. 아무도 첫 주소를 열지 않았으면 여기서 연다. */
  const prepare = (workspaceId: string) => {
    preparing.set(workspaceId, (preparing.get(workspaceId) ?? 0) + 1);
    let left = false;
    return () => {
      if (left) return;
      left = true;
      const rest = preparing.get(workspaceId)! - 1;
      if (rest) return void preparing.set(workspaceId, rest);
      preparing.delete(workspaceId);
      const id = targets.get(workspaceId), first = id && firsts.get(id);
      if (first && !first.sent && !shut) openFirst(id, first);
    };
  };

  const attached: Native["attached"] = async ({ workspaceId, page, target, url, state }) => {
    const id = target ?? blanks.get(page);
    if (!id) return undefined;
    let first = firsts.get(id);
    if (state === "done") forget(id);
    else if (state === "open" && first) first.committed = true;
    else if (state === "ready" && url) {
      if (first) Object.assign(first, { url, sent: undefined });
      else {
        let finish = () => {};
        const done = new Promise<void>((r) => (finish = r));
        firsts.set(id, (first = { url, committed: false, done, finish }));
      }
    }
    let spare = false;
    if (targets.get(workspaceId) !== id) {
      const live = (await listTargets()).map((t) => t.id);
      // 닫힌 webview 가 남긴 늦은 알림이면 이 탭의 대상으로 삼지 않는다.
      if (!live.includes(id)) return void forget(id);
      const known = targets.get(workspaceId);
      // 앱 창 둘이 같은 워크스페이스를 띄우면 먼저 붙은 webview 를 계속 쓴다.
      spare = !!known && known !== id && !arrivals.has(workspaceId) && live.includes(known);
      if (!spare && known !== id) {
        if (known) dropConns(workspaceId);
        targets.set(workspaceId, id);
      }
    }
    // 첫 주소를 열기 전에 붙어 갈고리를 심는다. 붙지 못해도 주소는 연다.
    if (!spare) await Promise.race([hold(workspaceId, id).ready, new Promise((r) => setTimeout(r, 500))]).catch(() => {});
    if (state === "ready" && first && (spare || !preparing.has(workspaceId))) openFirst(id, first);
    if (!spare) arrivals.get(workspaceId)?.(id);
    return id;
  };

  function relay(workspaceId: string, allowed: string, upstreamUrl: string, req: IncomingMessage, sock: Duplex, prepared: () => void) {
    const accept = createHash("sha1").update(String(req.headers["sec-websocket-key"]) + WS_GUID).digest("base64");
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const upstream = new WebSocket(upstreamUrl);
    const sessions = new Set<string>(); // 허용된 대상(과 그 안의 iframe·worker)의 sessionId
    const pending = new Map<number, string>();
    const abandoned = new Set<number>(); // 먼저 답한 요청(늦은 응답은 버린다)
    const queue: string[] = [];
    const ok = (id: unknown) => id === allowed;
    let closed = false;
    // 첫 주소로 옮겨 가기 전이면 빈 페이지에 세워 두고 준비 명령의 답을 받게 한다. 준비의 끝은 설정에 적힌 initScripts 를 다 심은 때다.
    let settingUp = firsts.get(allowed)?.committed === false;
    if (!settingUp) prepared();
    let resumed = false;
    let scripts = settingUp ? initScriptCount() : 0;
    let pageSession: string | undefined;
    let opened: Promise<void> | undefined; // 이 연결로 연 첫 주소의 sent
    let asking = false; // 답을 기다리는 confirm·prompt 창이 열려 있는지
    const held = new Set<(message: string) => void>(); // 미뤄 둔 명령을 오류로 끝내는 함수
    const end = () => {
      closed = true;
      prepared();
      upstream.close();
      sock.end();
    };
    const set = conns.get(workspaceId) ?? new Set();
    conns.set(workspaceId, set);
    set.add(end);
    const toClient = (m: unknown) => sock.write(encodeText(JSON.stringify(m)));
    const refuse = (id: number, sessionId: string | undefined, message: string) => toClient({ id, sessionId, error: { code: -32000, message } });

    const send = (text: string) => (upstream.readyState === WebSocket.OPEN ? upstream.send(text) : void queue.push(text));

    /** 준비가 끝났다. 준비 중인 다른 연결이 없으면 첫 주소를 연다(있으면 마지막에 마친 쪽이 연다). 바로 뒤에 open 이 오면 그 이동이 이 이동을 취소한다. */
    const startFirst = () => {
      settingUp = false;
      const first = firsts.get(allowed);
      if (first && !first.sent && pageSession && preparing.get(workspaceId) === 1) {
        first.sent = opened = Promise.resolve();
        send(JSON.stringify({ id: FIRST_ID, sessionId: pageSession, method: "Page.navigate", params: { url: first.url } }));
        // 붙을 때 받아 간 제목은 빈 페이지의 것이고 Chromium 은 제목이 바뀐 것을 알리지 않아, 다 뜬 뒤의 정보를 넘겨준다(tab 목록).
        void first.done.then(() => !closed && opened && send(JSON.stringify({ id: INFO_ID, method: "Target.getTargetInfo", params: { targetId: allowed } })));
      }
      prepared();
    };
    /** 페이지를 읽거나 만지는 명령은 첫 주소가 다 뜬 뒤에 돌린다. */
    const hold = (first: First, id: number, sessionId: string, text: string) => {
      if (asking) return refuse(id, sessionId, ASKING);
      const drop = (message: string) => {
        clearTimeout(timer);
        held.delete(drop);
        if (!closed) refuse(id, sessionId, message);
      };
      const timer = setTimeout(() => {
        // 문서는 떴는데 로드가 끝나지 않는 페이지(끝나지 않는 이미지 등)면 그대로 돌린다.
        if (first.committed) return forget(allowed);
        drop("탭에 저장된 주소가 응답하지 않습니다. open 으로 다른 주소를 열거나 서버를 확인하세요");
      }, OPEN_WAIT_MS);
      held.add(drop);
      void first.done.then(() => {
        clearTimeout(timer);
        if (held.delete(drop) && !closed) handle(text);
      });
    };

    const handle = (text: string) => {
      let m: { id: number; method: string; sessionId?: string; params?: { targetId?: string; expression?: string } };
      try {
        m = JSON.parse(text);
      } catch {
        // 깨진 프레임이 데몬 예외로 번지지 않게 연결만 끊는다.
        return end();
      }
      if (m.sessionId && !sessions.has(m.sessionId)) return refuse(m.id, m.sessionId, "이 브라우저 탭 밖의 대상입니다");
      if (!m.sessionId && BLOCKED_BROWSER.has(m.method)) return refuse(m.id, undefined, `${m.method} 는 Paseo 브라우저 탭에서 쓸 수 없습니다`);
      if (!m.sessionId && TARGET_SCOPED.has(m.method) && m.params?.targetId && !ok(m.params.targetId)) return refuse(m.id, undefined, "이 브라우저 탭 밖의 대상입니다");
      const first = m.sessionId ? firsts.get(allowed) : undefined;
      if (first && m.method === "Page.navigate") {
        // 첫 주소를 버리고 옮겨 간다. 미뤄 둔 명령은 이 이동 뒤에 돈다.
        opened = undefined;
        settingUp = false;
        forget(allowed);
        prepared();
      } else if (first && !isSetup(m) && !ANSWER.test(m.method) && !m.method.startsWith("Target.")) {
        hold(first, m.id, m.sessionId!, text);
        // 준비가 끝났다고 보기 전에 다른 명령이 왔다(initScripts 수가 설정과 다름). getFrameTree 는 agent-browser 가 준비하는 사이 뒤에서 따로 보낸다.
        if (settingUp && m.method !== "Page.getFrameTree") startFirst();
        return;
      } else if (settingUp && m.method === "Runtime.runIfWaitingForDebugger") {
        resumed = true;
        if (scripts <= 0) setImmediate(() => settingUp && startFirst());
      }
      // Chromium 은 GuestView(webview)에 온 Page.reload 를 바깥 WebContents 로 넘겨 Paseo 앱 전체가 새로고침된다.
      // 그래서 앱이 webview 의 reload() 를 부르게 한다(브라우저가 시작한 새로고침이라 data: 주소도 되고 캐시 무시도 된다).
      // 받을 앱이 없으면 페이지 안 location.reload() 로 대신한다.
      if (m.method === "Page.reload" && requestReload(workspaceId, !!(m.params as { ignoreCache?: boolean } | undefined)?.ignoreCache))
        return toClient({ id: m.id, sessionId: m.sessionId, result: {} });
      pending.set(m.id, m.method);
      if (m.sessionId && ACTS.test(m.method)) {
        const move = JSON.stringify({ id: STOP_ID, sessionId: m.sessionId, method: "Runtime.evaluate", params: { expression: KEEP_MOVING_JS } });
        // 이미 잠긴 것을 알면 이 명령보다 먼저 보내, 명령이 시작하는 움직임도 이어지게 한다.
        const first = hiddenLast;
        if (first) send(move);
        void appHiddenLately().then((hidden) => hidden && !first && !closed && send(move));
      }
      // 화면이 잠기거나 디스플레이가 꺼지면 webview 가 프레임을 내지 않아 캡처가 끝없이 기다린다. 앱 화면이 가려져 있으면
      // 페이지를 떠서 헤드리스에서 찍어 준다(shot.ts). 찍는 중에 잠겼을 수도 있어 오래 걸리면 다시 본다(늦게 온 응답은 버린다).
      if (CAPTURE_METHODS.has(m.method)) {
        const locked = () => {
          pending.delete(m.id);
          lockedShot(`ws://${UPSTREAM}/devtools/page/${allowed}`, m.params ?? {}).then(
            (result) => !closed && toClient({ id: m.id, sessionId: m.sessionId, result }),
            (error: unknown) => !closed && refuse(m.id, m.sessionId, `Paseo 앱 화면이 잠겨 있거나 꺼져 있고, 페이지를 따로 떠서 찍는 것도 실패했습니다(${error instanceof Error ? error.message : String(error)}). snapshot·get·eval·click·audit·watch 는 됩니다`),
          );
        };
        const watch = () =>
          setTimeout(() => {
            // 연결이 끝났으면 감시도 끝낸다(앱 페이지에 CDP 연결을 계속 여는 루프가 남지 않게).
            if (closed || !pending.has(m.id)) return;
            void appHidden().then((hidden) => {
              if (!pending.has(m.id)) return;
              if (!hidden) return void watch();
              abandoned.add(m.id);
              locked();
            });
          }, CAPTURE_WAIT_MS);
        return void appHidden().then((hidden) => {
          if (closed) return;
          if (hidden) return locked();
          send(text);
          watch();
        });
      }
      // 브라우저 수준 자동 attach 가 디버거를 기다리게 하면, 이벤트를 걸러 받는 이 연결은 풀어 줄 수 없어 다른 워크스페이스의 새 탭이 멈춘다.
      const out = !m.sessionId && m.method === "Target.setAutoAttach" && (m.params as { waitForDebuggerOnStart?: boolean } | undefined)?.waitForDebuggerOnStart
        ? JSON.stringify({ ...m, params: { ...m.params, waitForDebuggerOnStart: false } })
        : m.method === "Page.reload"
          ? JSON.stringify({ id: m.id, sessionId: m.sessionId, method: "Runtime.evaluate", params: { expression: "location.reload()" } })
          : text;
      send(out);
    };
    sock.on("data", frameDecoder(handle, end));
    sock.on("end", end); // 닫는 프레임 없이 죽은 클라이언트
    sock.on("close", () => {
      closed = true;
      prepared();
      upstream.close();
      set.delete(end);
    });
    sock.on("error", () => upstream.close());
    upstream.onopen = () => queue.splice(0).forEach((t) => upstream.send(t));
    upstream.onclose = () => {
      closed = true;
      sock.end();
    };
    upstream.onmessage = ({ data }) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(data));
      } catch {
        return;
      }
      const m = parsed as {
        id?: number; method?: string; sessionId?: string; error?: unknown;
        params?: { sessionId?: string; targetId?: string; targetInfo?: { targetId: string; url: string }; frame?: { id: string; url: string }; frameId?: string; url?: string; type?: string };
        result?: { sessionId?: string; errorText?: string; targetInfos?: { targetId: string; url: string }[] };
      };
      if (m.id === STOP_ID) return;
      if (m.id === FIRST_ID) return ended(allowed, opened, m);
      if (m.id === INFO_ID) return m.result && toClient({ method: "Target.targetInfoChanged", params: m.result });
      const p = m.params ?? {};
      const child = !!m.sessionId && sessions.has(m.sessionId);
      if (m.method === "Target.attachedToTarget") {
        if (!ok(p.targetInfo?.targetId) && !child) return;
        sessions.add(p.sessionId!);
      } else if (m.method?.startsWith("Target.") && !m.sessionId) {
        const id = p.targetInfo?.targetId ?? p.targetId;
        if (id !== undefined && !ok(id)) return;
        // 패널이 닫혀 webview 가 없어지면 연결을 끊는다. agent-browser 는 다음 명령 때 다시 붙고, 그때 탭을 다시 띄운다.
        if (m.method === "Target.targetDestroyed" && ok(id)) {
          if (targets.get(workspaceId) === allowed) targets.delete(workspaceId);
          setTimeout(end, 0);
        }
      }
      if (m.sessionId && !child) return;
      // 페이지의 최상위 frame id 는 대상(target) id 와 같다.
      const moved = m.method === "Page.frameNavigated" ? p.frame : m.method === "Page.navigatedWithinDocument" ? { id: p.frameId, url: p.url } : undefined;
      if (moved?.url && moved.id === allowed && !firsts.has(allowed) && !moved.url.startsWith(blankUrl)) onNavigate(workspaceId, moved.url);
      // 빈 페이지는 첫 주소를 열려고 잠깐 거치는 자리라, 탭 목록에는 열고 있는 주소로 보인다.
      const first = firsts.get(allowed);
      for (const t of [p.targetInfo, ...(m.result?.targetInfos ?? [])]) if (first && t && ok(t.targetId) && t.url.startsWith(blankUrl)) t.url = first.url;
      if (m.id !== undefined && abandoned.delete(m.id)) return;
      if (m.id !== undefined) {
        const method = pending.get(m.id);
        pending.delete(m.id);
        if (method === "Target.getTargets" && m.result?.targetInfos) m.result.targetInfos = m.result.targetInfos.filter((t) => ok(t.targetId));
        if (method === "Target.attachToTarget" && m.result?.sessionId) {
          sessions.add((pageSession = m.result.sessionId));
          // 이미 첫 주소로 옮기는 중이면 멈춘다. 멈추지 않으면 그 서버가 답할 때까지 준비 명령도 답이 없다.
          if (settingUp && first) {
            first.sent = undefined;
            send(JSON.stringify({ id: STOP_ID, sessionId: pageSession, method: "Page.stopLoading" }));
          }
        }
        if (settingUp && method === "Page.addScriptToEvaluateOnNewDocument") scripts--;
        if (method === "Page.reload" && m.result) m.result = {};
      }
      toClient(m);
      // alert 은 agent-browser 가 스스로 닫아 로드가 이어진다. 창이 열렸다는 알림을 먼저 넘겨야 agent-browser 가 오류에 창 안내를 붙인다.
      if (m.method === "Page.javascriptDialogOpening" && (p.type === "confirm" || p.type === "prompt")) {
        asking = true;
        for (const drop of [...held]) drop(ASKING);
      } else if (m.method === "Page.javascriptDialogClosed") asking = false;
      // 마지막 initScripts 의 답을 넘긴 뒤에 연다. 그래야 첫 주소의 요청이 agent-browser 가 다음 명령을 시작한 뒤에 보인다(wait --load networkidle).
      if (settingUp && resumed && scripts <= 0) startFirst();
    };
  }

  const server = createServer(async (_req, res) => {
    const url = new URL(_req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === `/${token}/blank`) {
      // 이 주소를 기다리는 webview 가 곧 이 탭의 CDP 대상이다. 답하기 전에 찾아 두면 페이지가 어떤 상태든 대상을 안다.
      const list = await listTargets().catch(() => undefined);
      if (list) {
        const gone = (id: string) => !list.some((t) => t.id === id);
        for (const [page, id] of blanks) if (gone(id)) blanks.delete(page);
        for (const id of firsts.keys()) if (gone(id)) forget(id);
        const view = list.find((t) => t.type === "webview" && t.url === blankUrl + url.search);
        if (view) blanks.set(view.url, view.id);
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(BLANK_HTML);
    }
    res.writeHead(404);
    res.end();
  });

  server.on("upgrade", (req: IncomingMessage, sock: Duplex) => {
    const [, first, workspaceId, devtoolsTarget] = new URL(req.url ?? "/", "http://127.0.0.1").pathname.split("/");
    // 탭 안 개발자도구: Paseo(Electron)는 출처가 붙은 연결을 거부해, 9333 이 서빙한 devtools 화면의 연결만 출처를 떼고 그대로 잇는다.
    if (first === token && workspaceId === "devtools") {
      if (req.headers.origin !== `http://${UPSTREAM}` || ![...targets.values()].includes(devtoolsTarget)) return void sock.destroy();
      const [host, port] = UPSTREAM.split(":");
      const up = connect(Number(port), host, () => {
        const headers = Object.entries(req.headers)
          .filter(([k]) => !["origin", "host"].includes(k))
          .map(([k, v]) => `${k}: ${String(v)}`);
        up.write([`GET /devtools/page/${devtoolsTarget} HTTP/1.1`, `host: ${UPSTREAM}`, ...headers, "", ""].join("\r\n"));
        up.pipe(sock).pipe(up);
      });
      up.on("error", () => sock.destroy());
      sock.on("error", () => up.destroy());
      return;
    }
    // 웹 페이지는 출처를 붙여 보내므로, 출처가 있는 연결(브라우저 안 스크립트)은 받지 않는다.
    if (first !== token || !workspaceId || req.headers.origin) return void sock.destroy();
    sock.on("error", () => {});
    const prepared = prepare(workspaceId);
    void (async () => {
      try {
        const allowed = await targetFor(workspaceId);
        const version = (await fetch(`http://${UPSTREAM}/json/version`).then((r) => r.json())) as { webSocketDebuggerUrl: string };
        // 서버가 보내는 중인 첫 주소 이동이 relay 의 멈춤보다 늦게 가지 않게 한다.
        await firsts.get(allowed)?.sent;
        // 탭을 기다리는 사이 클라이언트가 떠났거나 플러그인이 닫혔으면 브라우저 연결을 새로 열지 않는다(정리할 곳이 없다).
        if (sock.destroyed || sock.readableEnded || shut) return void (prepared(), sock.destroy());
        relay(workspaceId, allowed, version.webSocketDebuggerUrl, req, sock, prepared);
      } catch (e) {
        prepared();
        sock.end(`HTTP/1.1 503 Service Unavailable\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${e instanceof Error ? e.message : String(e)}`);
      }
    })();
  });

  /*
   * webview 마다 붙잡아 두는 CDP 연결(워크스페이스마다 하나). 테마 흉내와 페이지가 뜨기 전에 심는 React 갈고리는 연결이 살아 있는 동안만
   * 유지되므로 닫지 않고, 대상이 바뀌면(프로필 전환 등) 새로 연다. 예전엔 테마에 agent-browser CLI(set media)를 띄워 0.6~1초 걸렸다.
   */
  type Hold = { target: string; ws: WebSocket; ready: Promise<void>; send(method: string, params: object): Promise<void> };
  const holds = new Map<string, Hold>();
  const hold = (workspaceId: string, target: string): Hold => {
    const known = holds.get(workspaceId);
    if (known?.target === target && known.ws.readyState <= WebSocket.OPEN) return known;
    known?.ws.close();
    const ws = new WebSocket(`ws://${UPSTREAM}/devtools/page/${target}`);
    const waits = new Map<number, (error?: string) => void>();
    let next = 1;
    const send: Hold["send"] = (method, params) =>
      new Promise((ok, fail) => {
        const id = next++;
        const timer = setTimeout(() => (waits.delete(id), fail(new Error(`${method} 응답이 없습니다`))), 5000);
        waits.set(id, (error) => (clearTimeout(timer), error ? fail(new Error(error)) : ok()));
        ws.send(JSON.stringify({ id, method, params }));
      });
    ws.onmessage = ({ data }) => {
      const msg = JSON.parse(String(data)) as { id?: number; error?: { message: string } };
      const done = msg.id === undefined ? undefined : waits.get(msg.id);
      if (done) (waits.delete(msg.id!), done(msg.error?.message));
    };
    const ready = new Promise<void>((ok, fail) => {
      ws.onopen = () => {
        // 답을 기다리지 않는다. 첫 주소를 여는 명령은 이보다 뒤에 나가고, 이동하는 동안 Chromium 은 답을 미룬다.
        for (const [method, params] of [["Page.enable", {}], ["Page.addScriptToEvaluateOnNewDocument", { source: REACT_HOOK_JS }]] as const) void send(method, params).catch(() => {});
        ok();
      };
      ws.onerror = () => fail(new Error("탭 연결 실패"));
    });
    ready.catch(() => {});
    const m = { target, ws, ready, send };
    holds.set(workspaceId, m);
    return m;
  };
  const emulate = async (workspaceId: string, page: string | undefined, commands: Array<[string, Record<string, unknown>]>) => {
    // 앱은 첫 주소를 열 준비가 됐다고 알리기 전에 흉내를 걸므로, 아직 targets 에 없는 webview 는 빈 페이지 주소로 찾는다.
    const m = hold(workspaceId, (page && blanks.get(page)) || (await targetFor(workspaceId)));
    await m.ready;
    await Promise.all(commands.map(([method, params]) => m.send(method, params)));
  };

  const native: Native = {
    configFor(workspaceId, session) {
      const file = join(dir, `${session}.json`);
      // noWebmcp: open 이 이동하기 전에 frame 과 똑같은 Page.getFrameTree 를 보내지 않게 한다(relay 가 둘을 가릴 수 없다).
      // Paseo webview 에는 페이지가 도구를 등록할 WebMCP API(modelContext)가 없어 잃는 것이 없고, webmcp list 는 그대로 된다.
      writeFileSync(file, JSON.stringify({ ...userConfig(), noWebmcp: true, cdp: `ws://127.0.0.1:${PORT}/${token}/${workspaceId}` }), { mode: 0o600 });
      return file;
    },
    blankUrl,
    targetFor,
    pageOf: async (workspaceId) => {
      const id = targets.get(workspaceId), url = id && (await listTargets().catch(() => [])).find((t) => t.id === id)?.url;
      return url && /^http/.test(url) && !url.startsWith(blankUrl) ? url : undefined;
    },
    devtoolsUrl: (targetId) => `http://${UPSTREAM}/devtools/devtools_app.html?ws=127.0.0.1:${PORT}/${token}/devtools/${targetId}`,
    attached,
    setMedia: (workspaceId, scheme, page) => emulate(workspaceId, page, [["Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme === "no-preference" ? "" : scheme }] }]]),
    setDevice: (workspaceId, device, page) => emulate(workspaceId, page, deviceCommands(device)),
    close: () =>
      new Promise((done) => {
        shut = true;
        closeShots();
        for (const m of holds.values()) m.ws.close();
        for (const id of [...conns.keys()]) dropConns(id);
        server.close(() => done());
      }),
  };

  // 플러그인을 다시 불러오면 앞 서버가 포트를 놓기 전일 수 있어 잠깐 다시 시도한다.
  return new Promise((resolve, reject) => {
    let tries = 0;
    server.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code === "EADDRINUSE" && ++tries < 20) setTimeout(() => server.listen(PORT, "127.0.0.1"), 250);
      else reject(e);
    });
    server.listen(PORT, "127.0.0.1", () => resolve(native));
  });
}
