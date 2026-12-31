import type { PaseoApi } from "./paseo-api";
import { WINDOWS } from "./core/system";
import { listAllAgents } from "./list-all";
import { listListeners, readEnv, winProcs } from "./ports";
import { descendantsOf, isArchivedIn, liveWorkspaceIds, parentOf, workspaceGone, type TreeAgent } from "./sessions";
import { ARCHIVE_GRACE_MS } from "./watch";

/*
 * 보관된 세션이 남긴 서버를 끈다. 세션이 `(nohup next dev &)` 처럼 떼어 띄운 서버는 부모가 launchd 로 바뀌어, 세션을 보관해도
 * Paseo 가 끄지 못한다. 작업 터미널에서 띄운 서버도 세션만 보관하면 남는다(2026-12-23 보관된 세션의 next dev 두 개가 3.6GB 를 쥐고
 * 있다가 스왑이 차서 데몬이 멈췄다). Paseo 가 세션·터미널에 넣는 환경 변수는 떼어 띄워도 물려받으므로 그것으로 주인을 찾는다.
 */

/** 끌 수 있는 서버의 실행 파일 이름. Paseo 앱·데몬처럼 세션에서 다시 띄웠을 수 있는 앱은 끄지 않는다. */
const SERVER_COMMAND = /^(?:node|bun|deno|python|ruby|php|agent-browser)/i;
/** SIGTERM 뒤 이만큼 지나도 살아 있으면 SIGKILL 한다. 스왑에 밀린 프로세스는 끝나는 데 몇 초 걸린다. */
const KILL_AFTER_MS = 10_000;

interface OwnedServer {
  pid: number;
  ports: string;
  agentId: string | null;
  workspaceId: string | null;
  /** 시작한 때. Windows 에서만 채운다. */
  started?: number | null;
}

/** 포트를 연 서버 중 Paseo 세션·터미널에서 띄운 것. */
async function ownedServers(): Promise<OwnedServer[]> {
  const listeners = (await listListeners()).filter((l) => SERVER_COMMAND.test(l.command));
  const servers = await Promise.all(
    listeners.map(async ({ pid, names, started }) => {
      const [agentId, workspaceId] = await readEnv(pid, "PASEO_AGENT_ID", "PASEO_WORKSPACE_ID");
      return { pid, ports: names.map((n) => n.split(":").pop()).join(","), agentId, workspaceId, started };
    }),
  );
  return servers.filter((s) => s.agentId || s.workspaceId);
}

/**
 * 주인 세션이 모두 끝난 서버. 띄운 세션과 같은 워크스페이스의 세션들, 그리고 그 상위·하위 세션까지 모두 보관됐을 때만 고른다
 * (하위 세션이 띄운 서버를 살아 있는 상위 세션이 계속 쓴다). 주인을 찾지 못한 서버는 남긴다.
 */
export async function findLeftoverServers(paseo: PaseoApi) {
  const servers = await ownedServers();
  if (!servers.length) return [];
  const agents: TreeAgent[] = (await listAllAgents(paseo, { filter: { includeArchived: true } })).entries.map((e) => e.agent);
  const byId = new Map(agents.map((a) => [a.id, a]));
  const isArchived = isArchivedIn(await liveWorkspaceIds(paseo));
  // 막 보관된 세션은 탭 닫기 되살리기가 되돌릴 수 있어 유예가 지난 뒤에야, 워크스페이스째 보관은 단건 조회로 확인되면 끝난 것으로 본다.
  const finished = async (agent: TreeAgent) =>
    agent.archivedAt ? Date.now() - new Date(agent.archivedAt).getTime() > ARCHIVE_GRACE_MS : isArchived(agent) && (await workspaceGone(paseo, agent.workspaceId));
  const treeOf = (agent: TreeAgent) => {
    let root = agent;
    const seen = new Set([root.id]);
    for (let up = byId.get(parentOf(root) ?? ""); up && !seen.has(up.id); up = byId.get(parentOf(root) ?? "")) {
      seen.add(up.id);
      root = up;
    }
    return [root, ...descendantsOf(agents, root.id)];
  };
  const leftovers: OwnedServer[] = [];
  for (const server of servers) {
    if (server.agentId && !byId.has(server.agentId)) continue;
    const owners = agents.filter((a) => a.id === server.agentId || (server.workspaceId && a.workspaceId === server.workspaceId));
    const users = new Set(owners.flatMap(treeOf));
    if (!users.size) continue;
    let done = true;
    for (const agent of users) if (!(done = await finished(agent))) break;
    if (done) leftovers.push(server);
  }
  return leftovers;
}

function signal(pid: number, name: NodeJS.Signals | 0) {
  try {
    return process.kill(pid, name);
  } catch {
    return false; // 이미 끝났다.
  }
}

/** Windows 는 끝난 프로세스의 번호를 곧 다시 쓴다. 주인을 알아보는 사이 다른 프로세스가 된 번호를 뺀다. */
async function stillSame(servers: OwnedServer[]) {
  if (!WINDOWS || !servers.length) return servers;
  const now = new Map((await winProcs("--pid", servers.map((s) => s.pid).join(","))).map((p) => [p.pid, p.started]));
  return servers.filter((s) => s.started && now.get(s.pid) === s.started);
}

export async function stopLeftoverServers(paseo: PaseoApi) {
  const servers = await stillSame(await findLeftoverServers(paseo));
  for (const server of servers) {
    signal(server.pid, "SIGTERM");
    console.log(`[dispatch-board] 보관된 세션이 남긴 서버 끔: pid ${server.pid} 포트 ${server.ports} (세션 ${server.agentId ?? "-"}, 워크스페이스 ${server.workspaceId ?? "-"})`);
  }
  // Windows 에는 SIGTERM 이 없어 위에서 바로 끝난다. 기다린 뒤 다시 끄면 그 번호를 새로 받은 프로세스를 끌 수 있다.
  if (!servers.length || WINDOWS) return;
  await new Promise((resolve) => setTimeout(resolve, KILL_AFTER_MS));
  for (const { pid } of servers) if (signal(pid, 0)) signal(pid, "SIGKILL");
}
