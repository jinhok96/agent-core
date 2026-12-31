import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import { onLocalStorageWrite } from "./local-storage";

/*
 * 사이드바를 한 호스트로 고정했을 때 그 호스트의 것만 보이게 한다(웹·데스크톱).
 * 고정은 Paseo 의 호스트 거르기를 그대로 쓴다. Paseo 는 그것을 로컬 저장소에 두고 플러그인 API 로는 열지 않는다.
 * 플러그인은 붙은 호스트마다 따로 돌므로, 다른 호스트로 고정된 동안에는 자기 화면을 스스로 내린다.
 * 고정하지 않았거나 호스트가 하나면 아무것도 바뀌지 않는다.
 */
declare const window: { localStorage: { getItem(key: string): string | null } };

export const SIDEBAR_VIEW_KEY = "sidebar-view";

function read(raw: string | null): string | null {
  try {
    const hosts: unknown = raw ? JSON.parse(raw)?.state?.hostFilters : null;
    return Array.isArray(hosts) && hosts.length === 1 && typeof hosts[0] === "string" ? hosts[0] : null;
  } catch {
    return null;
  }
}

/** 창마다 고정한 호스트가 다를 수 있어, 지켜보기 시작할 때 한 번 읽은 뒤에는 이 창이 쓴 것만 따른다. */
let pinned: string | null = null;
const listeners = new Set<() => void>();
let stopWatching: (() => void) | null = null;

/** 사이드바를 고정한 호스트의 id. 고정하지 않았으면 null. */
export const getPinnedHost = () => pinned;

export function subscribePinnedHost(listener: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  listeners.add(listener);
  if (!stopWatching) {
    pinned = read(window.localStorage.getItem(SIDEBAR_VIEW_KEY));
    stopWatching = onLocalStorageWrite(SIDEBAR_VIEW_KEY, (raw) => {
      const next = read(raw);
      if (next === pinned) return;
      pinned = next;
      for (const l of [...listeners]) l();
    });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    stopWatching?.();
    stopWatching = null;
  };
}

const RETRY_MS = 3_000;

/**
 * 다른 호스트로 고정된 동안에는 start 가 돌려준 함수로 멈추고, 돌아오면 다시 시작한다.
 * 호스트마다 도는 같은 플러그인은 화면의 요소·스타일·전역을 함께 쓴다. 그래서 고정이 바뀌면 보이는 호스트의 것까지 모두 멈춘 뒤에 시작한다.
 * 그러지 않으면 늦게 멈추는 쪽이 남아야 할 것을 지운다.
 */
export function whileShown(client: PluginClientContext, start: (client: PluginClientContext) => PluginCleanup): PluginCleanup {
  if (Platform.OS !== "web") return start(client);
  /** 이 플러그인이 붙은 호스트. 화면 밖에서는 물어봐야 안다. */
  let own: string | null = null;
  let stop: (() => void) | null = null;
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const startIfShown = () => {
    if (!stopped && !stop && (pinned === null || pinned === own)) stop = startTracked(client, start);
  };
  const restart = () => {
    stop?.();
    stop = null;
    // 다른 호스트의 것은 이 저장을 알리는 동안 차례로 멈춘다. 그 뒤에 시작한다.
    queueMicrotask(startIfShown);
  };
  const askOwn = () =>
    client.paseo.hosts.list().then(
      ({ self }) => {
        own = self.serverId;
        startIfShown();
      },
      // 연결이 끊긴 호스트는 다시 붙을 때까지 묻는다.
      () => {
        if (!stopped) retry = setTimeout(askOwn, RETRY_MS);
      },
    );
  const off = subscribePinnedHost(restart);
  startIfShown();
  void askOwn();
  return () => {
    stopped = true;
    clearTimeout(retry);
    off();
    stop?.();
    stop = null;
  };
}

/** Paseo 는 플러그인을 끌 때 남은 등록을 스스로 뺀다. 켜 둔 채 멈출 때도 같게 하려고 등록할 때마다 빼는 함수를 모은다. */
function startTracked(client: PluginClientContext, start: (client: PluginClientContext) => PluginCleanup): () => void {
  const removals: (() => unknown)[] = [];
  const track = (method: (...args: unknown[]) => unknown) => (...args: unknown[]) => {
    const added = method(...args);
    if (typeof added === "function") removals.push(added as () => unknown);
    else if (added && typeof (added as { remove?: unknown }).remove === "function") removals.push(() => (added as { remove(): unknown }).remove());
    return added;
  };
  const entries = Object.entries(client).map(([name, value]) => [name, typeof value === "function" && /^add[A-Z]/.test(name) ? track(value.bind(client)) : value]);
  const cleanup = start(Object.fromEntries(entries) as PluginClientContext);
  return () => {
    void cleanup();
    for (const remove of removals) void remove();
  };
}
