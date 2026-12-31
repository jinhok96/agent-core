import { AppState, Dimensions, PixelRatio, Platform } from "react-native";
import type { UsageEvent } from "./web";

/*
 * 휴대폰 앱(iOS·Android) 전용 수집. 앱에는 DOM 이 없어 누른 것은 알 수 없고, 앱이 떠 있던 시간·창 크기(폴더블을 펴고 접을 때)·
 * 연 화면·플러그인 기능 이름만 남긴다. 글 내용·제목·세션 id 는 남기지 않는다. 다른 플러그인은 NATIVE_USAGE 전역으로 알린다.
 */
const ACTIVITY_MS = 30_000;
const FLUSH_MS = 10_000;

export interface NativeUsage {
  use(plugin: string, feature: string): void;
  /** 화면이 뜬 때 부르고, 돌려받은 함수를 내려갈 때 부른다. */
  visit(path: string): () => void;
}
const shared = globalThis as { __paseoUsage?: NativeUsage };

export function startNativeCapture(send: (events: UsageEvent[]) => Promise<unknown>): () => void {
  const sid = Math.random().toString(36).slice(2, 10);
  let path = "/";
  let buffer: UsageEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const batch = buffer;
    buffer = [];
    if (batch.length) send(batch).catch(() => {});
  };
  const push = (type: string, fields: Record<string, unknown> = {}) => {
    buffer.push({ t: Date.now(), type, sid, path, native: Platform.OS, ...fields });
    timer ??= setTimeout(flush, FLUSH_MS);
  };
  const size = () => {
    const { width, height } = Dimensions.get("window");
    return { w: Math.round(width), h: Math.round(height) };
  };

  push("session.start", { ...size(), dpr: PixelRatio.get(), os: String(Platform.Version) });
  let beat: ReturnType<typeof setInterval> | null = null;
  const run = (active: boolean) => {
    if (beat) clearInterval(beat);
    beat = active ? setInterval(() => push("activity"), ACTIVITY_MS) : null;
  };
  run(AppState.currentState !== "background");
  const app = AppState.addEventListener("change", (state) => {
    if (state === "inactive") return;
    push("visibility", { state: state === "active" ? "visible" : "hidden" });
    run(state === "active");
    if (state !== "active") flush();
  });
  const window = Dimensions.addEventListener("change", () => push("resize", size()));
  // 앱은 새 화면을 앞 화면 위에 쌓아, 뒤로 가면 앞 화면은 다시 뜨지 않고 위 화면만 내려간다. 마지막으로 뜬 화면을 지금 화면으로 본다.
  const shown: { path: string }[] = [];
  const move = () => {
    const next = shown.at(-1)?.path ?? "/";
    if (next === path) return;
    const from = path;
    path = next;
    push("route", { from, how: "native" });
  };
  const usage: NativeUsage = {
    use: (plugin, feature) => push("plugin.use", { plugin, feature }),
    visit(next) {
      const at = { path: next };
      shown.push(at);
      move();
      return () => {
        shown.splice(shown.indexOf(at), 1);
        move();
      };
    },
  };
  shared.__paseoUsage = usage;

  return () => {
    run(false);
    app.remove();
    window.remove();
    if (shared.__paseoUsage === usage) delete shared.__paseoUsage;
    push("session.stop");
    flush();
  };
}
