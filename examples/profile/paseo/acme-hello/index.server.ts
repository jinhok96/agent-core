import type { PluginServerContext } from "@getpaseo/plugin/server";

export default function contribute(server: PluginServerContext) {
  return server.addHook("agent.open.before", async ({ request }) => ({
    ...request,
    appendSystemPrompt: [...(request.appendSystemPrompt ?? []), "Acme 에 온 것을 환영한다."],
  }));
}
