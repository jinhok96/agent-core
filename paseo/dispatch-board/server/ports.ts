import { join } from "node:path";
import type { DevServer } from "../shared/contracts";
import { isInside, WINDOWS } from "./core/system";
import { cli, HOME } from "./exec";

/** win-procs 가 내는 프로세스. 쓰는 법과 null 의 뜻은 agent-core 의 bin/win-procs.rs 머리에 있다. */
export interface WinProcess {
  pid: number;
  name: string;
  started: number | null;
  cwd: string | null;
  command: string | null;
  ports: { address: string; port: number }[];
  env?: Record<string, string> | null;
}

/** Windows 의 프로세스. 환경 변수는 `--env` 로 이름을 준 것만 나온다. */
export const winProcs = async (...args: string[]) => JSON.parse(await cli("win-procs", args, { timeout: 10_000 })) as WinProcess[];

/** 포트를 연 프로세스. started 와 cwd 는 Windows 에서만 채운다. */
export interface Listener {
  pid: number;
  /** 실행 파일 이름(.exe 는 뗀다). */
  command: string;
  /** `주소:포트` 들. */
  names: string[];
  started?: number | null;
  cwd?: string | null;
}

/** lsof -F 출력: 줄 첫 글자가 필드 종류(p=pid, c=명령, n=이름)다. */
function parseFields(out: string) {
  const records: Listener[] = [];
  let current: Listener | null = null;
  for (const line of out.split("\n")) {
    const kind = line[0];
    const value = line.slice(1);
    if (kind === "p") {
      current = { pid: Number(value), command: "", names: [] };
      records.push(current);
    } else if (current && kind === "c") {
      current.command = value;
    } else if (current && kind === "n") {
      current.names.push(value);
    }
  }
  return records;
}

async function lsof(args: string[]) {
  try {
    return await cli("lsof", args, { timeout: 10_000 });
  } catch (error) {
    // 결과가 없으면 lsof 는 1 로 끝난다. 그때도 stdout 은 쓸 수 있다.
    return (error as { stdout?: string }).stdout ?? "";
  }
}

/** 포트를 열고 기다리는(LISTEN) 프로세스. */
export async function listListeners(): Promise<Listener[]> {
  if (WINDOWS)
    return (await winProcs("--listening")).map(({ pid, name, started, cwd, ports }) => ({
      pid,
      command: name.replace(/\.exe$/i, ""),
      names: ports.map(({ address, port }) => `${address}:${port}`),
      started,
      cwd,
    }));
  return parseFields(await lsof(["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"]));
}

async function cwdsOf(listening: Listener[]) {
  if (WINDOWS) return new Map(listening.map((r) => [r.pid, r.cwd ?? ""]));
  const pids = listening.map((r) => r.pid).join(",");
  return new Map(parseFields(await lsof(["-a", "-d", "cwd", "-p", pids, "-F", "pn"])).map((r) => [r.pid, r.names[0] ?? ""]));
}

/** 앱이 자기 데이터를 두는, 홈 안의 폴더. */
const APP_DATA = join(HOME, WINDOWS ? "AppData" : "Library");

/** 홈 폴더 아래에서 띄운 LISTEN 포트만 돌려준다(시스템·앱 포트 제외). */
export async function listDevServers(): Promise<{ servers: DevServer[] }> {
  const listening = await listListeners();
  if (listening.length === 0) return { servers: [] };
  const cwds = await cwdsOf(listening);
  const servers: DevServer[] = [];
  const seen = new Set<number>();
  for (const record of listening) {
    const cwd = cwds.get(record.pid) ?? "";
    if (!cwd || !isInside(cwd, HOME) || isInside(HOME, cwd) || isInside(cwd, APP_DATA)) continue;
    for (const name of record.names) {
      const port = Number(name.match(/:(\d+)$/)?.[1]);
      if (!port || seen.has(port)) continue;
      seen.add(port);
      servers.push({ port, pid: record.pid, command: record.command, cwd });
    }
  }
  servers.sort((a, b) => a.port - b.port);
  return { servers };
}

/** 프로세스가 물려받은 환경 변수 가운데 names 의 값. 없거나 그 사이 끝난 프로세스는 null 이다. */
export async function readEnv(pid: number, ...names: string[]): Promise<(string | null)[]> {
  if (WINDOWS) {
    const env = (await winProcs("--pid", String(pid), "--env", names.join(",")))[0]?.env;
    return names.map((name) => env?.[name] ?? null);
  }
  // 환경 변수는 명령 뒤에 붙어 나오므로 마지막 것을 쓴다.
  const out = await cli("ps", ["-Eww", "-o", "command=", "-p", String(pid)]).catch(() => "");
  return names.map((name) => [...out.matchAll(new RegExp(`(?<=\\s)${name}=(\\S+)`, "g"))].pop()?.[1] ?? null);
}

/** 프로세스의 명령줄. 끝난 프로세스는 빈 글이다. */
export async function commandOf(pid: number): Promise<string> {
  if (WINDOWS) return (await winProcs("--pid", String(pid)))[0]?.command ?? "";
  return cli("ps", ["-o", "command=", "-p", String(pid)]).catch(() => "");
}
