/*
 * 다른 기기의 앱(예: Windows)에서 자기 webview 에 테마·기기 흉내를 거는 CDP 연결. 데몬 맥의 프록시는 이 기기의 webview 에 닿지 못한다.
 * 그 기기의 Paseo 를 PASEO_ELECTRON_FLAGS="--remote-debugging-port=9333 --remote-allow-origins=paseo://app" 로 띄워야 한다.
 * remote-allow-origins 가 없으면 Chromium 이 앱 화면(paseo://app)의 WebSocket 을 거부한다.
 */
import { type Device, deviceCommands } from "../shared/device";

const PORT = "127.0.0.1:9333";

type View = { src: string; style: { cssText: string }; setAttribute(name: string, value: string): void; addEventListener(type: string, f: () => void): void; executeJavaScript(code: string): Promise<unknown>; remove(): void };
declare const document: { createElement(tag: string): View; body: { appendChild(node: unknown): void } };
declare const WebSocket: new (url: string) => { readyState: number; send(data: string): void; close(): void; onopen: () => void; onerror: () => void; onclose: () => void; onmessage: (event: { data: unknown }) => void };

const limit = <T>(work: Promise<T>, ms: number) => Promise.race([work, new Promise<never>((_, fail) => setTimeout(() => fail(new Error("이 기기의 Paseo 가 디버깅 포트로 떠 있지 않습니다")), ms))]);

/** 이 기기의 CDP 대상 목록. 앱 화면의 fetch 는 CORS 로 막혀, 숨긴 webview 로 목록 페이지를 열어 읽는다. */
async function listTargets(): Promise<Array<{ id: string; url: string }>> {
  const view = document.createElement("webview");
  view.style.cssText = "position:fixed;left:0;top:0;width:10px;height:10px;opacity:0;pointer-events:none;z-index:-1";
  view.setAttribute("partition", "persist:paseo-browser");
  view.src = `http://${PORT}/json/list`;
  try {
    const text = await limit(
      new Promise<unknown>((ok, fail) => {
        view.addEventListener("dom-ready", () => void view.executeJavaScript("document.body.innerText").then(ok, fail));
        view.addEventListener("did-fail-load", () => fail(new Error("이 기기의 Paseo 가 디버깅 포트로 떠 있지 않습니다")));
        document.body.appendChild(view);
      }),
      4000,
    );
    return JSON.parse(String(text)) as Array<{ id: string; url: string }>;
  } finally {
    view.remove();
  }
}

export type LocalCdp = { setMedia(value: string): Promise<void>; setDevice(device: Device): Promise<unknown>; close(): void };

/** 주소가 url 인 webview 에 붙는다. 테마 흉내는 연결이 살아 있는 동안만 유지되므로 webview 를 쓰는 동안 닫지 않는다. */
export async function connectLocalCdp(url: string): Promise<LocalCdp> {
  const target = (await listTargets()).find((t) => t.url === url);
  if (!target) throw new Error("이 탭의 CDP 대상을 찾지 못했습니다");
  const ws = new WebSocket(`ws://${PORT}/devtools/page/${target.id}`);
  const waits = new Map<number, { ok(): void; fail(error: Error): void }>();
  await limit(
    new Promise<void>((ok, fail) => {
      ws.onopen = ok;
      ws.onerror = () => fail(new Error("디버깅 포트가 연결을 거부했습니다(--remote-allow-origins=paseo://app 확인)"));
    }),
    4000,
  );
  ws.onclose = () => waits.forEach((w) => w.fail(new Error("디버깅 연결이 끊겼습니다")));
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(String(data)) as { id?: number; error?: { message: string } };
    const wait = m.id === undefined ? undefined : waits.get(m.id);
    if (!wait) return;
    waits.delete(m.id!);
    if (m.error) wait.fail(new Error(m.error.message));
    else wait.ok();
  };
  let next = 1;
  const send = (method: string, params: Record<string, unknown>) =>
    new Promise<void>((ok, fail) => {
      if (ws.readyState !== 1) return fail(new Error("디버깅 연결이 끊겼습니다"));
      const id = next++;
      waits.set(id, { ok, fail });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return {
    setMedia: (value) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] }),
    setDevice: (device) => Promise.all(deviceCommands(device).map(([method, params]) => send(method, params))),
    close: () => ws.close(),
  };
}
