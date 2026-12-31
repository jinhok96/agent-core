import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { answer, forget, greet, listMemories, say, stop, watchBot, type BotState, type News } from "./shared/contracts";
import { SETTINGS } from "./server/core/config";
import { dataPath } from "./server/core/data-path";
import { back, dayOf, evening, morning, pick } from "./server/greet";
import { createHead } from "./server/head";
import { openMemory } from "./server/memory";
import { openStore } from "./server/store";
import { watchWorld } from "./server/world";

const settings = z
  .object({
    /** 머리로 쓰는 모델(`<제공자>/<모델>`). 말풍선에서 바로 답해야 해 빠른 쪽을 기본으로 둔다. */
    provider: z.string().default("claude/sonnet"),
    /** 되돌리기 어려운 일도 허락을 받지 않고 한다. */
    autoApprove: z.boolean().default(false),
  })
  .parse(SETTINGS);

/** 아침 인사가 되짚는 길이. */
const NIGHT_MS = 14 * 60 * 60_000;

type Push = (event: { type: "state"; state: BotState } | { type: "news"; news: News }) => Promise<unknown>;

export default function contribute(server: PluginServerContext) {
  const memory = openMemory(dataPath(server, "bot/memory.json"));
  const store = openStore(dataPath(server, "bot/state.json"), { headId: null as string | null, workspaceId: null as string | null, lastAt: 0, morning: "", evening: "" });
  const listeners = new Set<Push>();
  const send: Push = async (event) => {
    for (const push of listeners) void push(event).catch(() => {});
  };
  let world: ReturnType<typeof watchWorld> | null = null;
  const state = (): BotState => ({ ...(world?.state() ?? { running: 0, waiting: [], usage: null }), headId: store.get().headId, talk: head.talk() });
  const tell = () => void send({ type: "state", state: state() });
  const head = createHead({ paseo: server.paseo, store, home: dataPath(server, "bot/paseo-bot"), provider: settings.provider, autoApprove: settings.autoApprove, onChange: tell });
  // 데몬이 뜨는 중에 세션 목록을 읽지 않게, 화면이 처음 붙을 때 구독한다.
  const attach = () => (world ??= watchWorld(server.paseo, tell, (news) => void send({ type: "news", news })));
  /** 플러그인을 다시 불러오기 전에 띄워 둔 물음을 되찾는다. */
  let restored: Promise<void> | null = null;

  server.handle(watchBot, async (_input, { push, signal }) => {
    await Promise.all([attach().ready, (restored ??= head.restore().catch((error) => console.error("[bot] 물음 되찾기 실패", error)))]);
    listeners.add(push);
    void push({ type: "state", state: state() }).catch(() => {});
    // 핸들러가 끝나면 구독이 닫히므로 화면이 떠날 때까지 기다린다.
    if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    listeners.delete(push);
  });
  server.handle(greet, async ({ awayMs }) => {
    const now = new Date();
    const kind = pick(now, awayMs, store.get());
    if (!kind) return { greeting: null };
    const seen = attach();
    await seen.ready;
    const { running, waiting } = seen.state();
    if (kind === "morning") {
      await store.set({ morning: dayOf(now) });
      return { greeting: morning(seen.routinesSince(now.getTime() - NIGHT_MS), waiting) };
    }
    if (kind === "evening") {
      await store.set({ evening: dayOf(now) });
      return { greeting: evening(running, waiting) };
    }
    return { greeting: back(seen.newsSince(now.getTime() - awayMs), waiting, now.getTime() - awayMs) };
  });
  server.handle(say, ({ text }) => {
    // 새 머리를 여는 데 몇 초 걸린다. 진행은 구독으로 보인다.
    void head.say(text);
    return {};
  });
  server.handle(stop, async () => {
    await head.stop();
    return {};
  });
  server.handle(answer, async ({ requestId, answers }) => {
    await head.answer(requestId, answers);
    return {};
  });
  server.handle(listMemories, () => ({ items: [...memory.list()].reverse() }));
  server.handle(forget, async ({ id }) => {
    await memory.remove(id);
    return { items: [...memory.list()].reverse() };
  });

  server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose !== "interactive" || !head.isHead(request.agentId, request.labels)) return undefined;
    return { ...request, tools: [...request.tools, ...memory.tools] };
  });
  // 머리를 만드는 중에는 아직 id 를 모른다. 숨은 세션일 때만 라벨을 확인한다.
  const isHead = async (agent: { id: string; background: boolean }) =>
    agent.background && (head.isHead(agent.id) || head.isHead(agent.id, (await server.paseo.agents.ref(agent.id).refresh().catch(() => null))?.agent.labels));
  server.addHook("agent.permission.before", async ({ agent, request }) => ((await isHead(agent)) ? head.permission(request as Parameters<typeof head.permission>[0]) : undefined));
  server.addHook("agent.permission.after", async ({ agent, requestId }) => {
    if (await isHead(agent)) head.resolved(requestId);
  });
  server.addHook("agent.turn.before", async ({ agent }) => {
    if (await isHead(agent)) head.turnStarted();
  });
  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }) => {
    if (await isHead(agent)) await head.turnEnded(turnId, outcome as Parameters<typeof head.turnEnded>[1]);
  });
  return () => {
    world?.stop();
    listeners.clear();
  };
}
