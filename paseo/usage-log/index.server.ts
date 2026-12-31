import type { PluginHookAgent, PluginServerContext } from "@getpaseo/plugin/server";
import { usageStatsTool } from "./server/agent-tool";
import { refreshClaudeTokens } from "./server/claude-tokens";
import { wantsTools } from "./server/core/assistant";
import { writeEvents } from "./server/log";
import { openPaths } from "./server/paths";
import { sessionStats } from "./server/sessions";
import { buildStats } from "./server/stats";
import { appendEvents, usageStats } from "./shared/contracts";
import { sessionStats as sessionStatsRpc } from "./shared/session-cost";

// 세션 제목·작업 내용은 남기지 않고 id 와 구조만 남긴다(제목은 나중에 id 로 찾는다).
function agentFields(agent: PluginHookAgent) {
  return {
    agentId: agent.id,
    workspaceId: agent.workspaceId,
    parentAgentId: agent.parentAgentId,
    provider: agent.provider,
    background: agent.background,
  };
}

function log(type: string, fields: Record<string, unknown>) {
  void writeEvents([{ t: Date.now(), src: "daemon", type, ...fields }]);
}

export default function contribute(server: PluginServerContext) {
  openPaths(server);
  server.handle(appendEvents, async ({ events }) => {
    await writeEvents(events.map((e) => ({ ...e, src: "app" })));
    return { ok: true };
  });
  server.handle(usageStats, ({ days }) => buildStats(days));
  server.handle(sessionStatsRpc, ({ days }) => sessionStats(days));
  // Claude Code 대화 기록을 처음 다 읽는 데 15초 남짓 걸리므로 화면을 열기 전에 미리 읽어 둔다.
  void refreshClaudeTokens().catch((error) => console.error("[usage-log] Claude 토큰 집계 실패", error));
  // 세션 비용도 처음 읽을 때 transcript 를 다 훑어 4초쯤 걸리므로 기본 기간(7일)을 미리 읽어 둔다. 그 뒤로는 새 줄만 읽는다.
  void sessionStats(7).catch((error) => console.error("[usage-log] 세션 비용 집계 실패", error));

  server.addHook("agent.open.before", async ({ request }) => {
    if (!wantsTools(request)) return undefined;
    return {
      ...request,
      tools: [...request.tools, usageStatsTool],
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), "Claude 세션 비용이나 Paseo 사용 통계를 물으면 usage_stats 로 읽는다."],
    };
  });
  server.addHook("agent.create.after", async ({ agent }) => log("agent.create", agentFields(agent)));
  server.addHook("agent.close.after", async ({ agent }) => log("agent.close", agentFields(agent)));
  server.addHook("agent.archive.after", async ({ agent }) => log("agent.archive", agentFields(agent)));
  server.addHook("agent.turn.before", async ({ agent, turnId }) =>
    log("agent.turn.start", { ...agentFields(agent), turnId }),
  );
  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }) =>
    log("agent.turn.end", {
      ...agentFields(agent),
      turnId,
      outcome: outcome.kind,
      // 실패 원인은 Sentry 처럼 묶어 보려고 앞부분만 남긴다.
      error: outcome.kind === "failed" ? { code: outcome.error.code, message: outcome.error.message.slice(0, 300) } : undefined,
    }),
  );
  server.addHook("agent.permission.before", async ({ agent, request }) =>
    log("agent.permission.ask", { ...agentFields(agent), requestId: request.id, tool: request.name, kind: request.kind }),
  );
  server.addHook("agent.permission.after", async ({ agent, requestId, resolution }) =>
    log("agent.permission.answer", {
      ...agentFields(agent),
      requestId,
      behavior: (resolution as { behavior?: unknown }).behavior ?? null,
    }),
  );
  server.addHook("workspace.create.after", async ({ workspace }) =>
    log("workspace.create", { workspaceId: workspace.id, projectId: workspace.projectId }),
  );
  server.addHook("workspace.archive.after", async ({ workspace }) =>
    log("workspace.archive", { workspaceId: workspace.id, projectId: workspace.projectId }),
  );
  return () => {};
}
