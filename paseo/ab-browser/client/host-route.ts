/*
 * 다른 기기(예: Windows 앱)에서 이 데몬에 붙었을 때의 webview 저장소.
 * 보통 저장소의 webview 는 그 기기에서 바로 나가 127.0.0.1 이 자기 자신을 가리키므로, 데몬 맥의 개발 서버도 빈 페이지도 뜨지 않는다.
 * 내장 브라우저처럼 앱의 호스트 터널(paseoDesktop.browser.ensureHostProxy)에 묶인 저장소를 쓰면 localhost 가 데몬 맥으로 간다.
 */
type Connection = {
  id: string;
  type: string;
  endpoint?: string;
  relayEndpoint?: string;
  useTls?: boolean;
  daemonPublicKeyB64?: string;
  routeId?: string;
  minimumSecurityMode?: string;
};
type HostEntry = { serverId: string; connections?: Connection[]; preferredConnectionId?: string };
type ProxyStatus = { status: string; error: string | null; profilePartitions: Record<string, string> };
type ProxyBridge = {
  ensureHostProxy?(input: { serverId: string; target: string; profileSlug: string; forceReconnect?: boolean }): Promise<ProxyStatus>;
};
declare const window: { paseoDesktop?: { browser?: ProxyBridge } } | undefined;
declare const localStorage: { getItem(key: string): string | null } | undefined;

/** 데몬마다 설정에 적은, 다른 기기에서 그 컴퓨터에 닿는 주소(Tailscale 등). 앱에 직접 연결을 등록하지 않아도 이 주소를 먼저 써 본다. */
const remoteHosts = new Map<string, string>();
let loadRemote: () => Promise<void> = async () => {};
let loading: Promise<boolean> = Promise.resolve(true);

/** 플러그인이 뜰 때 설정을 읽는다. 터널은 읽기가 끝난 뒤에 고르고, 읽지 못했으면 터널을 고를 때 다시 읽는다. */
export function loadRemoteHost(read: () => Promise<{ serverId: string; address: string | null }>) {
  loadRemote = async () => {
    const { serverId, address } = await read();
    if (address) remoteHosts.set(serverId, address);
    else remoteHosts.delete(serverId);
  };
  loading = tryLoad();
}
const tryLoad = () =>
  loadRemote().then(
    () => true,
    (error: unknown) => {
      console.warn("[ab-browser] 다른 기기 주소 설정 읽기 실패", error instanceof Error ? error.message : error);
      return false;
    },
  );

/** 다른 기기에서 그 데몬의 컴퓨터에 닿는 주소. 설정이 없으면 null. */
export const remoteHostOf = (serverId: string) => remoteHosts.get(serverId) ?? null;

/** 앱이 저장한 호스트 목록에서 그 데몬의 연결들. 고른 연결을 앞에 둔다. */
function connectionsOf(serverId: string): Connection[] {
  try {
    const hosts = JSON.parse(localStorage?.getItem("@paseo:daemon-registry") ?? "[]") as HostEntry[];
    const host = hosts.find((h) => h.serverId === serverId);
    return [...(host?.connections ?? [])].sort((a, b) => Number(b.id === host?.preferredConnectionId) - Number(a.id === host?.preferredConnectionId));
  } catch {
    return [];
  }
}

const isLocal = (c: Connection) =>
  c.type === "directSocket" || c.type === "directPipe" || (c.type === "directTcp" && /^(localhost|127\.|\[::1\])/i.test(c.endpoint ?? ""));

/** 이 앱이 데몬과 다른 기기에서 돌고 있는지. 연결 정보가 없으면 같은 기기로 본다. */
export function isRemoteHost(serverId: string): boolean {
  const connections = connectionsOf(serverId);
  return connections.length > 0 && !connections.some(isLocal);
}

/** 터널이 붙을 주소. 앱의 hostConnectionUri 와 같은 형식이다(ssh·경유 연결은 다루지 않는다). */
function targetOf(serverId: string, c: Connection): string | null {
  if (c.type === "directTcp" && c.endpoint) return `tcp://${c.endpoint}${c.useTls ? "?ssl=true" : ""}`;
  if (c.type !== "relay" || !c.relayEndpoint || !c.daemonPublicKeyB64) return null;
  const query = new URLSearchParams({ key: c.daemonPublicKeyB64 });
  if (c.routeId) query.set("route", c.routeId);
  if (c.useTls ?? c.relayEndpoint.endsWith(":443")) query.set("ssl", "true");
  if (c.minimumSecurityMode) query.set("security", c.minimumSecurityMode);
  return `relay://${c.relayEndpoint}/${encodeURIComponent(serverId)}?${query}`;
}

/**
 * 직접 연결이 지금 닿는지. 앱 화면은 다른 출처의 응답을 못 읽지만, 답이 오는지는 알 수 있다.
 * 쉬던 Tailscale 경로는 깨어나는 동안 첫 요청이 사라지거나 늦을 수 있고, 여기서 놓치면 훨씬 느린 릴레이로 간다.
 * 그래서 한 번으로 정하지 않고 PROBE_AT 시각마다 새 요청을 겹쳐 보내 PROBE_LIMIT 안에 하나라도 답하면 닿는 것으로 본다.
 */
const PROBE_AT = [0, 250, 600, 1200, 2000, 3000];
const PROBE_LIMIT = 5000;
function reachable(c: Connection): Promise<boolean> {
  const abort = new AbortController();
  const url = `http${c.useTls ? "s" : ""}://${c.endpoint}/api/health?t=`;
  return new Promise((resolve) => {
    const finish = (ok: boolean) => {
      timers.forEach(clearTimeout);
      abort.abort();
      resolve(ok);
    };
    const timers = PROBE_AT.map((at) =>
      setTimeout(() => void fetch(url + at, { mode: "no-cors", signal: abort.signal }).then(() => finish(true), () => {}), at),
    );
    timers.push(setTimeout(() => finish(false), PROBE_LIMIT));
  });
}

/** 연 터널. relay 는 느린 연결로 붙었다는 뜻이고, probeMs 는 직접 연결이 닿는지 보는 데 걸린 시간이다. */
export type HostRoute = { partition: string; relay: boolean; probeMs: number };

/**
 * 데몬마다 터널은 하나이고 워크스페이스 탭들이 같이 쓴다. 릴레이로 붙는 도중에 직접 연결을 요청하면 앱은 대상만 바꾸고
 * 실제 연결은 릴레이로 둔 채, 그 뒤 직접 연결 요청을 모두 「이미 됨」으로 본다. 그래서 닿는지 확인은
 * 겹친 요청이 함께 쓰고 터널 열기는 한 줄로 세우며, 이 플러그인이 마지막으로 연 대상과 다르면(플러그인을 새로 불러온 직후 포함) 터널을 새로 연다.
 */
const queues = new Map<string, Promise<unknown>>();
const opened = new Map<string, string>();
const probes = new Map<string, Promise<Candidates>>();
export async function hostPartition(serverId: string, profileSlug: string): Promise<HostRoute> {
  const probe = probes.get(serverId) ?? candidates(serverId).finally(() => probes.delete(serverId));
  probes.set(serverId, probe);
  const found = await probe;
  const run = (queues.get(serverId) ?? Promise.resolve()).then(() => openRoute(serverId, profileSlug, found));
  queues.set(serverId, run.catch(() => {}));
  return run;
}

/** 써 볼 연결들. 지금 닿는 직접 연결이 앞, 릴레이가 뒤다. */
type Candidates = { connections: Connection[]; probeMs: number };
async function candidates(serverId: string): Promise<Candidates> {
  const connections = connectionsOf(serverId);
  if (!(await loading)) await (loading = tryLoad());
  const address = remoteHostOf(serverId);
  const direct = [...connections.filter((c) => c.type === "directTcp"), ...(address ? [{ id: "remote-host", type: "directTcp", endpoint: `${address}:6767` }] : [])];
  const startedAt = Date.now();
  const alive = await Promise.all(direct.map(reachable));
  return { connections: [...direct.filter((_, i) => alive[i]), ...connections.filter((c) => c.type !== "directTcp")], probeMs: Date.now() - startedAt };
}

/**
 * 그 프로필의 호스트 터널 저장소 이름. 터널이 없으면 연다.
 * 릴레이는 먼 서버를 거쳐 요청마다 수백 ms 가 걸리므로(개발 서버 한 화면에 20초 안팎), 직접 연결(LAN·Tailscale)이 닿으면 그쪽을 먼저 쓴다.
 * 이미 열린 터널도 다시 부르면 지금 닿는 연결로 바뀐다. 저장소와 webview 는 그대로다.
 */
async function openRoute(serverId: string, profileSlug: string, { connections, probeMs }: Candidates): Promise<HostRoute> {
  const bridge = window?.paseoDesktop?.browser;
  let error = "이 연결 방식은 지원하지 않습니다";
  for (const connection of connections) {
    const target = targetOf(serverId, connection);
    if (!target || !bridge?.ensureHostProxy) continue;
    const status = await bridge.ensureHostProxy({ serverId, target, profileSlug, forceReconnect: opened.get(serverId) !== target });
    opened.delete(serverId);
    if (status.status === "ready" && status.profilePartitions[profileSlug]) {
      opened.set(serverId, target);
      return { partition: status.profilePartitions[profileSlug], relay: connection.type === "relay", probeMs };
    }
    error = status.error ?? "터널을 열지 못했습니다";
  }
  throw new Error(error);
}
