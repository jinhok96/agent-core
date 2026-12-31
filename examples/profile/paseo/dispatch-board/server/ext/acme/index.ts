import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { getTicket, listNews, ticketOf } from "../../../shared/ext/acme/contracts";
import type { Extension } from "../../extension";
import { notifyChange, onFileChange } from "../../file-changes";

/* 서버 확장 예시: 보드·PR·배포에서 일어난 일을 모아 화면과 도구로 보여 준다. */

const news: { at: string; text: string }[] = [];
function add(text: string) {
  news.unshift({ at: new Date().toISOString(), text });
  news.splice(50);
  notifyChange("acme/news");
}

/** 카드가 완료된 세션의 티켓은 닫힌 것으로 본다. */
const closed = new Set<string>();
const ticketStateOf = (agentId: string) => ({ open: !closed.has(agentId) });

const acme: Extension = {
  start(server) {
    server.handle(listNews, () => ({ news }));
    server.handle(getTicket, ({ agentId }) => ticketStateOf(agentId));
    return onFileChange((kind, keys) => {
      if (kind === "prs") add(`PR 바뀜: ${keys?.join(", ") ?? "전체"}`);
      if (kind === "deploy") add("배포 바뀜");
    });
  },
  tools: [
    defineAgentTool({
      name: "acme_news",
      title: "Acme 소식",
      description: "작업 보드·PR·배포에서 최근에 일어난 일을 돌려준다.",
      input: z.object({}),
      execute: async () => ({ text: news.map(({ at, text }) => `- ${at} ${text}`).join("\n") || "없습니다." }),
    }),
  ],
  prompt: ["- 최근에 끝난 카드나 바뀐 PR·배포를 물을 때: acme_news"],
  onCardsDone(_paseo, cards) {
    for (const card of cards) {
      if (card.sessionId) closed.add(card.sessionId);
      add(`카드 완료: ${card.title}`);
    }
  },
  linked: { keyOf: ticketOf, read: async (agentId) => ticketStateOf(agentId) },
};
export default acme;
