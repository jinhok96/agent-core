import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { Memory } from "../shared/contracts";
import { openStore } from "./store";

/** 한 번에 돌려주는 수. 넘으면 찾는 말을 좁히게 한다. */
const LIMIT = 60;

/** 찾는 말의 낱말이 많이 든 것부터, 같으면 최근 것부터. 찾는 말이 없으면 최근 것부터. */
export function searchMemories(items: readonly Memory[], query: string): Memory[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const score = (item: Memory) => words.filter((word) => item.text.toLowerCase().includes(word)).length;
  return items
    .map((item) => ({ item, hits: score(item) }))
    .filter(({ hits }) => !words.length || hits > 0)
    .sort((a, b) => b.hits - a.hits || b.item.id - a.item.id)
    .map(({ item }) => item);
}

/** 봇만 쓰는 기억. 사용자의 메모장과 따로 두고, 봇이 알아서 적고 찾는다. */
export function openMemory(path: string) {
  const store = openStore<{ next: number; items: Memory[] }>(path, { next: 1, items: [] });
  const list = () => store.get().items;
  const add = async (text: string) => {
    const { next, items } = store.get();
    await store.set({ next: next + 1, items: [...items, { id: next, text, at: new Date().toISOString() }] });
    return next;
  };
  const remove = (id: number) => store.set({ items: list().filter((item) => item.id !== id) });

  const tools = [
    defineAgentTool({
      name: "bot_remember",
      description:
        "봇 전용 기억에 한 가지를 적는다. 사용자가 기억해 달라고 할 때뿐 아니라, 나중에 다시 물을 만한 결정·이유·미룬 일·취향이 나오면 스스로 적는다. 한 번에 한 가지를, 나중에 그것만 읽어도 알 수 있게 언제·무엇·왜를 넣어 쓴다. 비밀번호·토큰은 적지 않는다.",
      input: z.object({ text: z.string().trim().min(1).max(1000).describe("기억할 것 한 가지. 관련 세션이 있으면 끝에 (세션 <id>)") }),
      execute: async ({ text }) => ({ text: `적었습니다(번호 ${await add(text)}).` }),
    }),
    defineAgentTool({
      name: "bot_recall",
      description: "봇 전용 기억을 찾는다. 사용자가 전에 한 말·정한 것·미룬 것을 물으면 답하기 전에 먼저 부른다. query 를 비우면 최근 것부터 준다.",
      input: z.object({ query: z.string().default("").describe("찾는 낱말들(띄어쓰기로 나눔). 하나라도 들어 있으면 나온다") }),
      execute: async ({ query }) => {
        const found = searchMemories(list(), query);
        if (!found.length) return { text: query ? "찾는 말이 든 기억이 없습니다. 다른 낱말로 찾거나 query 를 비워 보세요." : "아직 기억한 것이 없습니다." };
        const rest = found.length > LIMIT ? `\n(${found.length - LIMIT}개 더 있음. 낱말을 더해 좁히세요)` : "";
        return { text: found.slice(0, LIMIT).map((m) => `${m.id}. [${m.at.slice(0, 10)}] ${m.text}`).join("\n") + rest };
      },
    }),
    defineAgentTool({
      name: "bot_forget",
      description: "봇 전용 기억에서 하나를 지운다. 사용자가 잊으라고 했거나, 틀렸거나 바뀐 것을 새로 적은 뒤에 쓴다.",
      input: z.object({ id: z.number().int().describe("bot_recall 이 준 번호") }),
      execute: async ({ id }) => {
        if (!list().some((item) => item.id === id)) return { text: `${id}번 기억이 없습니다.`, isError: true };
        await remove(id);
        return { text: "지웠습니다." };
      },
    }),
  ];
  return { list, add, remove, tools };
}
