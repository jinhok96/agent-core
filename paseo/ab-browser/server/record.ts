import { UPSTREAM } from "./native";

/*
 * 움직임 녹화. 탭 webview 에 CDP 스크린캐스트를 걸어 화면이 바뀔 때마다 온 장면을 모은다(바뀌지 않는 동안은 장면이 없다).
 * 고르기와 이어 붙이기는 앱(client/motion.ts)이 한다.
 */

export type Frame = { at: number; jpeg: string };
type Recording = { stop(): Frame[] };

/** 장면이 이보다 많으면 고르게 솎는다. */
const MAX_FRAMES = 360;
/** 앱이 끝내라고 하지 않아도(앱을 닫음 등) 멈추는 시간. */
const MAX_MS = 15_000;

const recordings = new Map<string, Recording>();

export async function startRecording(workspaceId: string, target: string) {
  recordings.get(workspaceId)?.stop();
  const ws = new WebSocket(`ws://${UPSTREAM}/devtools/page/${target}`);
  let frames: Frame[] = [];
  let id = 0;
  const send = (method: string, params: object = {}) => ws.send(JSON.stringify({ id: ++id, method, params }));
  await new Promise<void>((ok, fail) => {
    ws.onopen = () => {
      send("Page.enable");
      send("Page.startScreencast", { format: "jpeg", quality: 65, maxWidth: 1200, maxHeight: 1600, everyNthFrame: 1 });
    };
    ws.onerror = () => fail(new Error("탭에 연결하지 못했습니다"));
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(String(data)) as { id?: number; error?: { message: string }; method?: string; params?: { data: string; sessionId: number; metadata: { timestamp?: number } } };
      if (m.id === 2) return m.error ? fail(new Error(m.error.message)) : ok();
      if (m.method !== "Page.screencastFrame" || !m.params) return;
      send("Page.screencastFrameAck", { sessionId: m.params.sessionId });
      frames.push({ at: m.params.metadata.timestamp ? m.params.metadata.timestamp * 1000 : Date.now(), jpeg: m.params.data });
      if (frames.length > MAX_FRAMES) frames = frames.filter((_, i) => i % 2 === 0);
    };
  });
  const recording: Recording = {
    stop() {
      clearTimeout(timer);
      ws.close();
      if (recordings.get(workspaceId) === recording) recordings.delete(workspaceId);
      return frames;
    },
  };
  const timer = setTimeout(() => ws.close(), MAX_MS);
  recordings.set(workspaceId, recording);
}

export const stopRecording = (workspaceId: string) => recordings.get(workspaceId)?.stop() ?? [];
