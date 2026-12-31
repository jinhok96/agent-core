import type { DevServer } from "../shared/contracts";
import { cli, HOME } from "./exec";

/** lsof -F 출력: 줄 첫 글자가 필드 종류(p=pid, c=명령, n=이름)다. */
function parseFields(out: string) {
  const records: { pid: number; command: string; names: string[] }[] = [];
  let current: (typeof records)[number] | null = null;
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
export async function listListeners() {
  return parseFields(await lsof(["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"]));
}

/** 홈 폴더 아래에서 띄운 LISTEN 포트만 돌려준다(시스템·앱 포트 제외). */
export async function listDevServers(): Promise<{ servers: DevServer[] }> {
  const listening = await listListeners();
  if (listening.length === 0) return { servers: [] };
  const pids = listening.map((r) => r.pid).join(",");
  const cwds = new Map(
    parseFields(await lsof(["-a", "-d", "cwd", "-p", pids, "-F", "pn"])).map((r) => [r.pid, r.names[0] ?? ""]),
  );
  const servers: DevServer[] = [];
  const seen = new Set<number>();
  for (const record of listening) {
    const cwd = cwds.get(record.pid) ?? "";
    if (!cwd.startsWith(`${HOME}/`) || cwd.startsWith(`${HOME}/Library/`)) continue;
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

/** 프로세스가 물려받은 환경 변수를 읽는 함수. 그 사이 끝난 프로세스는 모두 null 이다. */
export async function readEnv(pid: number): Promise<(name: string) => string | null> {
  // 환경 변수는 명령 뒤에 붙어 나오므로 마지막 것을 쓴다.
  const out = await cli("ps", ["-Eww", "-o", "command=", "-p", String(pid)]).catch(() => "");
  return (name) => [...out.matchAll(new RegExp(`(?<=\\s)${name}=(\\S+)`, "g"))].pop()?.[1] ?? null;
}
