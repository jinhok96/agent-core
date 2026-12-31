import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AppState, Platform, TurboModuleRegistry, type TurboModule } from "react-native";
import { onLocalStorageWrite } from "./local-storage";

/*
 * 사이드바를 한 호스트로 고정했을 때 그 호스트의 것만 보이게 한다.
 * 고정은 Paseo 의 호스트 거르기를 그대로 쓴다. Paseo 는 그것을 저장소에 두고 플러그인 API 로는 열지 않는다.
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

/** 앱의 저장소. 플러그인은 AsyncStorage 를 받지 못해 그 네이티브 모듈로 읽는다. */
interface AppStorage extends TurboModule {
  multiGet(keys: string[], done: (error: unknown, entries?: [key: string, value: string | null][] | null) => void): void;
}

const POLL_MS = 1_000;

/** 고정한 호스트를 지켜본다. 첫 값을 알게 되면 바뀌지 않았어도 알린다. */
function watch(changed: (raw: string | null) => void): () => void {
  if (Platform.OS === "web") {
    changed(window.localStorage.getItem(SIDEBAR_VIEW_KEY));
    // 창마다 고정한 호스트가 다를 수 있어, 처음 한 번 읽은 뒤에는 이 창이 쓴 것만 따른다.
    return onLocalStorageWrite(SIDEBAR_VIEW_KEY, changed);
  }
  const storage = TurboModuleRegistry.get<AppStorage>("RNCAsyncStorage");
  if (!storage) {
    changed(null);
    return () => {};
  }
  // 앱 저장소는 바뀐 것을 알리지 않는다.
  let stopped = false;
  const check = () =>
    storage.multiGet([SIDEBAR_VIEW_KEY], (error, entries) => {
      // 읽지 못했으면 알던 값을 그대로 둔다.
      if (!stopped && (!error || pin.value === undefined)) changed(entries?.[0]?.[1] ?? null);
    });
  check();
  const timer = setInterval(() => void (AppState.currentState === "active" && check()), POLL_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

interface PinnedHost {
  /** 아직 읽지 못했으면 undefined. */
  value: string | null | undefined;
  listeners: Set<() => void>;
  stop: (() => void) | null;
}

/** 앱의 저장소는 물어봐야 알므로, 호스트와 플러그인마다 따로 묻지 않고 하나를 함께 쓴다. 바뀐 것도 한 번에 알린다. */
const shared = globalThis as unknown as { __agentCorePinnedHost?: PinnedHost };
const fresh: PinnedHost = { value: undefined, listeners: new Set(), stop: null };
const pin = Platform.OS === "web" ? fresh : (shared.__agentCorePinnedHost ??= fresh);

/** 사이드바를 고정한 호스트의 id. 고정하지 않았으면 null. */
export const getPinnedHost = () => pin.value ?? null;

export function subscribePinnedHost(listener: () => void): () => void {
  pin.listeners.add(listener);
  pin.stop ??= watch((raw) => {
    const next = read(raw);
    if (next === pin.value) return;
    pin.value = next;
    for (const l of [...pin.listeners])
      try {
        l();
      } catch (error) {
        // 하나가 멈추다 실패해도 나머지는 바뀐 호스트를 따라야 한다.
        console.error("[agent-core] 고정한 호스트를 따르지 못함", error);
      }
  });
  return () => {
    pin.listeners.delete(listener);
    if (pin.listeners.size) return;
    pin.stop?.();
    pin.stop = null;
    pin.value = undefined;
  };
}

const RETRY_MS = 3_000;

/**
 * 다른 호스트로 고정된 동안에는 start 가 돌려준 함수로 멈추고, 돌아오면 다시 시작한다.
 * 호스트마다 도는 같은 플러그인은 화면의 요소·스타일·전역을 함께 쓴다. 그래서 고정이 바뀌면 보이는 호스트의 것까지 모두 멈춘 뒤에 시작한다.
 * 그러지 않으면 늦게 멈추는 쪽이 남아야 할 것을 지운다.
 */
export function whileShown(client: PluginClientContext, start: (client: PluginClientContext) => PluginCleanup): PluginCleanup {
  /** 이 플러그인이 붙은 호스트. 화면 밖에서는 물어봐야 안다. */
  let own: string | null = null;
  let stop: (() => void) | null = null;
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const startIfShown = () => {
    if (!stopped && !stop && (pin.value === null || pin.value === own)) stop = startTracked(client, start);
  };
  /** Paseo 가 진입점의 오류를 받아 주는 것은 바로 시작할 때뿐이다. */
  const startLater = () => {
    try {
      startIfShown();
    } catch (error) {
      console.error("[agent-core] 플러그인을 시작하지 못함", error);
    }
  };
  const restart = () => {
    const stopNow = stop;
    stop = null;
    // 다른 호스트의 것은 이 저장을 알리는 동안 차례로 멈춘다. 그 뒤에 시작한다.
    queueMicrotask(startLater);
    stopNow?.();
  };
  const askOwn = () =>
    client.paseo.hosts.list().then(
      ({ self }) => {
        own = self.serverId;
        startLater();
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
  const remove = () => {
    for (const removeOne of removals) void removeOne();
  };
  let cleanup: PluginCleanup;
  try {
    cleanup = start(Object.fromEntries(entries) as PluginClientContext);
  } catch (error) {
    remove();
    throw error;
  }
  return () => {
    try {
      void cleanup();
    } finally {
      remove();
    }
  };
}
