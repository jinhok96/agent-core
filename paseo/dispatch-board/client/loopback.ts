import type { PluginClientContext } from "@getpaseo/plugin/client";
import { getRemoteHost } from "../shared/contracts";

/*
 * 데몬 컴퓨터의 개발 서버 주소(localhost·127.0.0.1)를 다른 기기의 바깥 브라우저로 열 때 설정 remoteHost(Tailscale 주소 등)로 바꾼다.
 * 앱 안 브라우저는 Paseo 가 원격 호스트 데몬을 거쳐(SOCKS) 내보내므로 반대로 localhost 로 열어야 한다.
 * remoteHost 는 데몬 컴퓨터의 127.0.0.1 로 이어지고 그 컴퓨터 자신은 닿지 못하는 주소여야 한다(userspace 모드의 tailscaled 가 그렇다).
 * 그래서 그 주소에 닿는지로 외부 기기인지 가린다. 설정이 없으면 늘 같은 기기로 본다.
 */
const PROBE_TIMEOUT_MS = 2_000;
const LOOPBACK_URL = /^(https?:\/\/)(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?=[:/?#]|$)/i;

/** 이 플러그인이 도는 데몬과 그 컴퓨터에 다른 기기에서 닿는 주소. 읽기 전이거나 설정이 없으면 null. */
let host: { serverId: string; address: string } | null = null;

let remote = false;

async function probe() {
  if (!host) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    await fetch(`http://${host.address}:6767/api/health`, { mode: "no-cors", signal: controller.signal });
    remote = true;
  } catch {
    remote = false;
  } finally {
    clearTimeout(timer);
  }
}

/** 네트워크 변화를 알리는 창 이벤트. 다시 연결되거나 앱으로 돌아오면 네트워크가 바뀌었을 수 있다. */
const NETWORK_EVENTS = ["online", "offline", "focus"] as const;
declare const globalThis: { addEventListener?(type: string, listener: () => void): void; removeEventListener?(type: string, listener: () => void): void };

/** 외부 기기인지 지금 한 번 확인하고, 네트워크가 바뀌었을 수 있을 때(다시 연결·앱으로 돌아옴) 다시 확인한다. */
export function startRemoteProbe(client: PluginClientContext): () => void {
  client
    .rpc(getRemoteHost, {})
    .then(({ serverId, address }) => {
      host = address ? { serverId, address } : null;
      return probe();
    })
    .catch((error: unknown) => console.warn("[dispatch-board] 다른 기기 주소 설정 읽기 실패", error instanceof Error ? error.message : error));
  const onChange = () => void probe();
  for (const type of NETWORK_EVENTS) globalThis.addEventListener?.(type, onChange);
  return () => {
    for (const type of NETWORK_EVENTS) globalThis.removeEventListener?.(type, onChange);
  };
}

/** 이 앱이 데몬 컴퓨터가 아닌 다른 기기(remoteHost 로 붙은 원격)에서 돌고 있는지. */
export function isRemote() {
  return remote;
}

/** 외부 기기에서 이 데몬의 loopback 주소를 열 때만 remoteHost 주소를 돌려준다. 아니면 null. */
export function tailscaleUrl(url: string, serverId: string | undefined): string | null {
  if (!remote || !host || serverId !== host.serverId || !LOOPBACK_URL.test(url)) return null;
  return url.replace(LOOPBACK_URL, `$1${host.address}`);
}

/** 앱 안 브라우저(호스트 경유)로 이 데몬의 remoteHost 주소를 열 때 localhost 로 되돌린다. 그 컴퓨터는 자기 remoteHost 에 닿지 못한다. */
export function hostUrl(url: string, serverId: string | undefined): string {
  if (!host || serverId !== host.serverId) return url;
  const address = host.address;
  return url.replace(/^(https?:\/\/)([^/:?#]+)/i, (whole, scheme: string, name: string) => (name === address ? `${scheme}localhost` : whole));
}
