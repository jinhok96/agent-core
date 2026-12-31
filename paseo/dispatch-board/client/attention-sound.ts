import type { PluginClientContext } from "@getpaseo/plugin/client";
import { markSeen } from "../shared/contracts";
import { onFileChanges } from "./data";

// 이 패키지는 DOM 타입을 싣지 않으므로 쓰는 것만 선언한다(client/web.ts 와 같은 방식).
interface AudioParamLike {
  value: number;
  setValueAtTime(value: number, time: number): void;
  exponentialRampToValueAtTime(value: number, time: number): void;
}
interface AudioNodeLike {
  connect<T extends AudioNodeLike>(node: T): T;
}
interface AudioContextLike {
  readonly currentTime: number;
  readonly destination: AudioNodeLike;
  resume(): Promise<void>;
  createOscillator(): AudioNodeLike & { type: string; frequency: AudioParamLike; start(time: number): void; stop(time: number): void };
  createGain(): AudioNodeLike & { gain: AudioParamLike };
}
declare const document: { readonly visibilityState: string; hasFocus(): boolean } | undefined;
declare const AudioContext: (new () => AudioContextLike) | undefined;

/*
 * 세션이 질문·권한 요청으로 답을 기다리기 시작하면(서버 푸시 attention) 알림음을 낸다.
 * Paseo 는 앱이 보이고 그 세션을 보고 있으면 알림을 보내지 않아 소리도 나지 않는다. 그 경우만 여기서 울리고,
 * 그 밖에는 Paseo 알림이 소리를 내므로 울리지 않는다(두 번 울리지 않게).
 */
export function startAttentionSound(client: PluginClientContext) {
  if (typeof document === "undefined" || typeof AudioContext === "undefined") return () => {};
  let audio: AudioContextLike | null = null;
  return onFileChanges((kind, keys) => {
    if (kind !== "attention" || !keys || !viewedAgent(client, keys)) return;
    audio ??= new AudioContext!();
    chime(audio);
  });
}

/** 턴이 끝난 세션을 보고 있으면 서버에 읽었다고 알린다(server/compact-attention.ts). */
export function startSeenReport(client: PluginClientContext) {
  if (typeof document === "undefined") return () => {};
  return onFileChanges((kind, keys) => {
    const agentId = kind === "turn-end" && keys ? viewedAgent(client, keys) : undefined;
    if (agentId) client.rpc(markSeen, { agentId }).catch(() => {}); // 못 알리면 표시가 남을 뿐이다.
  });
}

/** agentIds 가운데 지금 앱에서 보고 있는 세션. */
function viewedAgent(client: PluginClientContext, agentIds: string[]) {
  if (typeof document === "undefined" || document.visibilityState !== "visible" || !document.hasFocus()) return undefined;
  // composers 는 세션마다 같은 객체를 돌려주므로, 포커스된 세션의 것과 같으면 그 세션을 보고 있는 것이다.
  const focused = client.composers({ focused: true })[0];
  return focused && agentIds.find((agentId) => client.composers({ agentId })[0] === focused);
}

/** 짧은 두 음(높아지는 딩동). */
function chime(audio: AudioContextLike) {
  audio.resume().catch(() => {}); // 자동재생 정책으로 거부돼도 처리되지 않은 거부로 남기지 않는다
  const start = audio.currentTime;
  for (const [offset, frequency] of [[0, 880], [0.14, 1320]] as const) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = "sine";
    osc.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, start + offset);
    gain.gain.exponentialRampToValueAtTime(0.25, start + offset + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.35);
    osc.connect(gain).connect(audio.destination);
    osc.start(start + offset);
    osc.stop(start + offset + 0.4);
  }
}
