import type { TailscaleServe } from "../shared/contracts";
import { WINDOWS } from "./core/system";
import { cli } from "./exec";

/*
 * dev 서버를 Tailscale serve 로 https 에 연결한다. 원격 기기에서 http + IP 로 열면 보안 컨텍스트가 아니라
 * navigator.clipboard 같은 API 가 없으므로, MagicDNS 이름의 https 주소로 연다.
 * tailscaled 가 사용자 모드(--socket=…)로 떠 있으면 같은 소켓으로 CLI 를 부른다. Windows 의 tailscaled 는 늘 서비스로 뜬다.
 */

/** dev 포트에 이 값을 더한 포트를 https 포트로 쓴다(3105 → 13105). 같은 포트를 쓰면 기존 http://<Tailscale IP>:<포트> 가 막힌다. */
const PORT_OFFSET = 10_000;
const FIRST_FREE_PORT = 10_000;

async function socketArgs(): Promise<string[]> {
  if (WINDOWS) return [];
  const out = await cli("ps", ["-ax", "-o", "command"], { timeout: 5_000 });
  const line = out.split("\n").find((l) => /(^|\/)tailscaled\s/.test(l));
  const socket = line?.match(/--socket[= ](\S+)/)?.[1];
  return socket ? [`--socket=${socket}`] : [];
}

async function tailscale(args: string[]) {
  return cli("tailscale", [...(await socketArgs()), ...args], { timeout: 20_000 });
}

interface StatusJson {
  BackendState?: string;
  Self?: { DNSName?: string };
  CertDomains?: string[] | null;
}

interface ServeJson {
  TCP?: Record<string, { HTTPS?: boolean }>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
}

/** https 를 쓸 수 있는 MagicDNS 이름. 못 쓰면 이유를 던진다. */
async function httpsHost(): Promise<string> {
  const status = JSON.parse(await tailscale(["status", "--json"])) as StatusJson;
  if (status.BackendState !== "Running") throw new Error(`Tailscale 이 실행 중이 아닙니다(${status.BackendState ?? "알 수 없음"}).`);
  const host = status.Self?.DNSName?.replace(/\.$/, "");
  if (!host) throw new Error("MagicDNS 이름이 없습니다. Tailscale 관리 화면에서 MagicDNS 를 켜세요.");
  if (!status.CertDomains?.includes(host)) throw new Error("이 tailnet 은 HTTPS 인증서가 꺼져 있습니다. Tailscale 관리 화면에서 HTTPS 를 켜세요.");
  return host;
}

async function serves(host: string): Promise<TailscaleServe[]> {
  const out = (await tailscale(["serve", "status", "--json"])).trim();
  const config = (out ? JSON.parse(out) : {}) as ServeJson;
  const list: TailscaleServe[] = [];
  for (const [port, tcp] of Object.entries(config.TCP ?? {})) {
    if (!tcp.HTTPS) continue;
    const httpsPort = Number(port);
    list.push({ httpsPort, url: httpsUrl(host, httpsPort), target: config.Web?.[`${host}:${port}`]?.Handlers?.["/"]?.Proxy ?? null });
  }
  return list.sort((a, b) => a.httpsPort - b.httpsPort);
}

function httpsUrl(host: string, httpsPort: number) {
  return httpsPort === 443 ? `https://${host}/` : `https://${host}:${httpsPort}/`;
}

function targetPort(target: string | null) {
  const match = target?.match(/^https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/?$/);
  return match ? Number(match[1]) : null;
}

export async function tailscaleStatus() {
  try {
    const host = await httpsHost();
    return { host, error: null, serves: await serves(host) };
  } catch (error) {
    return { host: null, error: error instanceof Error ? error.message : String(error), serves: [] };
  }
}

/** dev 포트를 https 로 연결한다. 같은 dev 포트로 가는 연결이 있으면 그대로 쓰고, 다른 연결은 건드리지 않는다. */
export async function serveTailscale({ port }: { port: number }) {
  const host = await httpsHost();
  const current = await serves(host);
  const existing = current.find((s) => targetPort(s.target) === port);
  if (existing) return { url: existing.url };
  const used = new Set(current.map((s) => s.httpsPort));
  let httpsPort = port + PORT_OFFSET;
  if (httpsPort > 65_535 || used.has(httpsPort)) {
    httpsPort = FIRST_FREE_PORT;
    while (used.has(httpsPort) || httpsPort === port) httpsPort += 1;
  }
  await tailscale(["serve", "--bg", `--https=${httpsPort}`, `http://127.0.0.1:${port}`]);
  return { url: httpsUrl(host, httpsPort) };
}

export async function unserveTailscale({ httpsPort }: { httpsPort: number }) {
  await tailscale(["serve", `--https=${httpsPort}`, "off"]);
  return { ok: true as const };
}
