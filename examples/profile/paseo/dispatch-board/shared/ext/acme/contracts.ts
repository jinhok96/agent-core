import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const listNews = defineRpc({
  name: "dispatch-board.acme.news",
  input: z.object({}),
  output: z.object({ news: z.array(z.object({ at: z.string(), text: z.string() })) }),
});

/** 세션 라벨 ticket 의 번호(「ACME-12」). */
export const ticketOf = (labels: Record<string, string>) => (/^ACME-\d+$/.test(labels.ticket ?? "") ? labels.ticket : null);

export const ticketState = z.object({ open: z.boolean() });

export const getTicket = defineRpc({ name: "dispatch-board.acme.ticket", input: z.object({ agentId: z.string() }), output: ticketState });
