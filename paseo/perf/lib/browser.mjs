// 시험용 Electron 창을 띄우고 CDP 로 다룬다.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { CACHE, CDP_PORT, cleanEnv, limit, PERF, sleep, until, URL_BASE } from "./daemon.mjs";
import { alive, savedPid, savePid } from "./proc.mjs";

/** Paseo 0.22.x 가 쓰는 Electron. 앱 버전이 올라가면 packages/desktop/package.json 의 값에 맞춘다. */
const ELECTRON = "44.12.2";

export function ensureElectron() {
  const dir = join(CACHE, "electron");
  const bin = join(dir, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
  const version = join(dir, "node_modules/electron/package.json");
  if (existsSync(bin) && createRequire(import.meta.url)(version).version === ELECTRON) return bin;
  console.error(`Electron ${ELECTRON} 을 ${dir} 에 설치합니다(처음 한 번).`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"private":true}');
  execFileSync("npm", ["i", `electron@${ELECTRON}`, "--no-audit", "--no-fund"], { cwd: dir, stdio: "ignore" });
  execFileSync("node", ["node_modules/electron/install.js"], { cwd: dir, stdio: "ignore" });
  return bin;
}

/** CDP 연결 하나. */
export async function attach(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((ok, fail) => ((ws.onopen = ok), (ws.onerror = () => fail(new Error("CDP 연결 실패")))));
  let next = 1;
  const waits = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    const w = waits.get(m.id);
    waits.delete(m.id);
    if (m.error) w?.fail(new Error(`${w.method}: ${m.error.message}`));
    else w?.ok(m.result);
  };
  ws.onclose = () => waits.forEach((w) => w.fail(new Error("CDP 연결이 끊겼습니다")));
  const send = (method, params = {}) => limit(new Promise((ok, fail) => (waits.set(next, { ok, fail, method }), ws.send(JSON.stringify({ id: next++, method, params })))), `화면 ${method} ${params.expression ?? ""}`.slice(0, 200));
  return {
    send,
    async eval(expression) {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(`화면 스크립트 오류: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
      return r.result.value;
    },
  };
}

export const targets = () => fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json());

/** 떠 있는 시험용 화면에 붙는다. */
export async function openPage() {
  const target = await until(() => targets().then((list) => list.find((t) => t.type === "page"), () => null), "시험용 화면 기동", 30_000);
  const page = await attach(target.webSocketDebuggerUrl);
  return Object.assign(page, {
    /** 진짜 마우스 입력. 요소 가운데를 누른다. */
    async click(selector, button = "left", hold = 0) {
      const at = await page.eval(`(() => { const e = ${selector}; if (!e) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      if (!at) throw new Error(`누를 요소가 없습니다: ${selector}`);
      await page.press(at, button, hold);
    },
    /** hold: 누르고 있는 시간(ms). 앱이 누름을 처리하느라 바빠도 떼는 때가 밀리지 않게, 누름의 답을 기다리지 않고 센다. */
    async press(at, button = "left", hold = 0) {
      await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
      await sleep(80);
      const down = page.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button, clickCount: 1 });
      down.catch(() => {}); // 누르고 있는 동안의 오류는 아래에서 던진다.
      await (hold ? sleep(hold) : down);
      await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button, clickCount: 1 });
      await down;
    },
    async key(key, code, keyCode, modifiers = 0, text) {
      const event = { key, code, windowsVirtualKeyCode: keyCode, modifiers };
      await page.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...event, ...(text ? { text } : {}) });
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
    },
  });
}

export async function startBrowser({ preload = "", storage = {}, path = "/" } = {}) {
  // 다른 디버깅 브라우저가 이 포트를 쓰고 있으면 그 화면을 조작하게 된다.
  if (await targets().then(() => true, () => false)) throw new Error(`포트 ${CDP_PORT} 를 다른 브라우저가 쓰고 있습니다. 앞선 측정이 남았으면 node paseo/perf/run.mjs clean 으로 정리하세요.`);
  const bin = ensureElectron();
  const userData = join(CACHE, "electron-data");
  rmSync(userData, { recursive: true, force: true });
  const child = spawn(bin, ["--no-sandbox", join(PERF, "lib", "electron-main.cjs"), "about:blank", String(CDP_PORT), userData], { env: cleanEnv(), stdio: "ignore" });
  savePid(join(CACHE, "electron.pid"), child.pid);
  const page = await openPage();
  await page.send("Page.enable");
  await page.send("Runtime.enable");
  const seedStorage = `if (location.origin === ${JSON.stringify(URL_BASE)}) for (const [k, v] of Object.entries(${JSON.stringify(storage)})) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);`;
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `${seedStorage}\n${preload}` });
  await page.send("Page.navigate", { url: URL_BASE + path });
  return page;
}

/** 이 스크립트나 앞선 측정이 띄운 화면을 끈다. */
export async function stopBrowser() {
  const file = join(CACHE, "electron.pid");
  const pid = savedPid(file);
  if (pid) {
    process.kill(pid, "SIGTERM");
    await until(() => !alive(pid), "시험용 화면 종료", 5_000).catch(() => process.kill(pid, "SIGKILL"));
  }
  rmSync(file, { force: true });
}

/** 새 화면은 플러그인마다 실행 허용을 묻는다. 모두 허용하고 화면이 잠잠해질 때까지 기다린다. */
export async function allowPlugins(page, count) {
  const button = `[...document.querySelectorAll('[role=button],button')].find((e) => e.textContent.trim() === "허용" || e.textContent.trim() === "Allow")`;
  for (let i = 0; i < count; i++) {
    await until(() => page.eval(`!!(${button})`), "플러그인 허용 창", 30_000);
    await sleep(300);
    await page.click(button);
    await sleep(500);
  }
}
