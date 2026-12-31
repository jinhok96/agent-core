import type { PluginAttachmentItem } from "@getpaseo/plugin";
import type { PaseoApi } from "./paseo-api";
import { isRoutineLabels } from "../shared/contracts";
import { fileName } from "../shared/paths";
import { listAllAgents, listAllWorkspaces } from "./list-all";

/** 고르는 목록에 보일 개수. 그보다 오래된 것은 찾아서 고른다. */
const LIMIT = 30;
/** 고르는 창은 어느 작성창에서 열었는지 넘기지 않아, + 를 누를 때 받은 세션을 이 시간 동안 목록에서 뺀다. */
const FROM_MS = 120_000;
let from = { agentId: "", at: 0 };
export function noteAttachingFrom({ agentId }: { agentId: string }) {
  from = { agentId, at: Date.now() };
}

function whenText(iso: string, now: number) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "방금";
  if (minutes < 60) return `${minutes}분 전`;
  return minutes < 1440 ? `${Math.floor(minutes / 60)}시간 전` : `${Math.floor(minutes / 1440)}일 전`;
}

/**
 * 작성창에 붙일 세션 목록. 최근에 움직인 순서이고, 찾는 말이 있으면 보관된 세션까지 제목·레포·id 로 찾는다.
 * 붙인 글은 에이전트가 읽는다. 「이 세션」이 지금 대화로 읽히지 않게 어느 세션인지와 대화 기록 자리를 함께 적는다.
 */
export async function searchSessions(paseo: PaseoApi, input: { query: string; id?: string }): Promise<{ items: PluginAttachmentItem[] }> {
  const words = input.query.toLowerCase().split(/\s+/).filter(Boolean);
  const [{ entries }, workspaces] = await Promise.all([
    listAllAgents(paseo, { filter: { includeArchived: Boolean(input.id) || words.length > 0 } }),
    listAllWorkspaces(paseo),
  ]);
  const places = new Map(workspaces.entries.map((w) => [w.id, w]));
  const now = Date.now();
  const items = entries
    .map(({ agent }) => {
      const place = agent.workspaceId ? places.get(agent.workspaceId) : undefined;
      const child = Boolean(agent.labels?.["paseo.parent-agent-id"]);
      // 사이드바에 보이는 이름과 같게 한다. 하위 세션은 상위와 워크스페이스를 같이 쓰기도 해 제 제목을 쓴다.
      const title = (child ? agent.title : place?.title || agent.title) || place?.name || "제목 없음";
      return { agent, child, title, repo: place?.projectDisplayName || fileName(agent.cwd) };
    })
    .filter(({ agent, title, repo }) => {
      if (input.id) return agent.id === input.id;
      if (agent.background || agent.internal) return false;
      if (agent.id === from.agentId && now - from.at < FROM_MS) return false;
      if (!words.length) return !isRoutineLabels(agent.labels);
      const hay = `${title} ${agent.title ?? ""} ${repo} ${agent.id}`.toLowerCase();
      return words.every((word) => hay.includes(word));
    })
    .sort((a, b) => b.agent.updatedAt.localeCompare(a.agent.updatedAt))
    .slice(0, LIMIT)
    .map(({ agent, child, title, repo }) => {
      const transcript = agent.persistence?.provider === "claude" ? agent.persistence.sessionId : null;
      return {
        id: agent.id,
        // 고르는 줄과 작성창 알약이 제목 옆에 이 값을 붙여 보인다.
        identifier: repo,
        title,
        subtitle: [child && "하위 세션", agent.archivedAt ? "보관됨" : agent.status === "running" ? "작업 중" : whenText(agent.updatedAt, now)].filter(Boolean).join(" · "),
        url: `https://session.invalid/${agent.id}`,
        text: [
          "사용자가 다른 Paseo 세션을 가리켰습니다. 요청에 나오는 「이 세션」·「그 세션」은 지금 이 대화가 아니라 아래 세션입니다.",
          "",
          `제목: ${title}`,
          `세션 ID: ${agent.id}${agent.archivedAt ? " (보관됨)" : ""}`,
          `작업 폴더: ${agent.cwd}`,
          transcript && `대화 기록: ~/.claude/projects/*/${transcript}.jsonl`,
          "",
          "내용은 대화 기록이나 get_agent_activity 로 읽고, 전달해 달라고 하면 send_agent_prompt 로 보냅니다.",
        ]
          .filter((line) => typeof line === "string")
          .join("\n"),
        resourceType: "session",
      };
    });
  return { items };
}
