import type { PluginAttachmentItem } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";
import { resultSource, runsList, watchRun, type Place, type Run } from "../shared/contracts";

/** 이 호스트의 실행 목록. 코드 블록마다 따로 구독하지 않고 하나를 나눠 쓴다. */
export interface RunStore {
  use(place: Place): Run | undefined;
  watch(id: string, onEvent: (event: { reset: boolean; data: string; exit: number | null; gone: boolean }) => void): () => void;
  /** 그 세션 작성창에 첨부한다. 작성창이 화면에 없으면 false. */
  attach(agentId: string, item: PluginAttachmentItem): boolean;
  /** 그 실행의 마지막 화면 높이. 대화가 다시 그려질 때 높이가 튀지 않게 한다. */
  heights: Map<string, number>;
  /** 방금 이 화면에서 누른 실행. 뜨면 바로 입력할 수 있게 포커스를 준다. */
  fresh: Set<string>;
}

const RETRY_MS = 2_000;

/** 데몬 쪽에서 닫히면(플러그인 리로드) 다시 건다. 연결 끊김은 Paseo 가 다시 이어 준다. */
function keep(subscribe: (onClosed: () => void) => { release(): void } | (() => void)): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: ReturnType<typeof subscribe> | undefined;
  const open = () => {
    current = subscribe(() => {
      if (!stopped) timer = setTimeout(open, RETRY_MS);
    });
  };
  open();
  return () => {
    stopped = true;
    clearTimeout(timer);
    if (typeof current === "function") current();
    else current?.release();
  };
}

export function createRunStore(client: PluginClientContext): RunStore & { stop(): void } {
  let runs: Run[] = [];
  const listeners = new Set<() => void>();
  const stop = keep((onClosed) =>
    client.subscribe(
      runsList,
      {},
      (event) => {
        runs = event.runs;
        listeners.forEach((listener) => listener());
      },
      { onClosed },
    ),
  );
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  return {
    // 한쪽이라도 메시지를 모르면(휴대폰 앱) 같은 명령이면 같은 자리로 본다.
    use: (place) =>
      useSyncExternalStore(subscribe, () =>
        runs.findLast((r) => r.place.agentId === place.agentId && r.place.code === place.code && (!r.place.messageId || !place.messageId || r.place.messageId === place.messageId)),
      ),
    watch: (id, onEvent) => keep((onClosed) => client.subscribe(watchRun, { id }, onEvent, { onClosed })),
    attach(agentId, item) {
      const composer = client.composers({ agentId })[0];
      composer?.addAttachment({ sourceId: resultSource.id, item });
      return Boolean(composer);
    },
    heights: new Map(),
    fresh: new Set(),
    stop,
  };
}
