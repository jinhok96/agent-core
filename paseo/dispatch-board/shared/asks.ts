import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/*
 * 부탁 목록: 사용자가 세션에 부탁한 일과 그 상태. 턴이 도는 중과 끝날 때 서버(server/asks.ts)가 작은 모델로 적고,
 * 작성창 위 알약(client/asks.tsx)이 보인다.
 */

/** missing: 부탁했는데 답변에 아무 말이 없다. ask: 사용자가 정해 줘야 이어 간다. drop: 하지 않기로 했다. */
export const ASK_STATES = ["open", "missing", "ask", "done", "drop"] as const;
export type AskState = (typeof ASK_STATES)[number];

const askItem = z.object({
  id: z.number(),
  text: z.string(),
  state: z.enum(ASK_STATES),
  note: z.string(),
  /** 부탁한 때와 상태가 마지막으로 바뀐 때(ISO). */
  at: z.string(),
  changedAt: z.string(),
  /** 사용자가 목록에서 직접 바꿨다. 모델이 다시 고치지 않는다. */
  mine: z.boolean().optional(),
  /** 마저 해 달라고 보낸 때(ISO). 그 턴을 판정하면 지운다. */
  asked: z.string().optional(),
  /** 도는 턴에서 부탁한 것. 그 턴이 끝나 판정하면 지운다. */
  doing: z.boolean().optional(),
});
export type AskItem = z.infer<typeof askItem>;

/** 마저 하라고 보낸 메시지의 첫머리. 판정할 때 이 글로 그 턴을 찾는다. */
export const FINISH_HEAD = "앞에서 부탁한 일 중 끝났는지 확인되지 않은 것입니다.";

/** 세션이 이어서 할 수 있는 것. 내 답을 기다리는 것(ask)은 재촉해도 나아가지 않는다. */
export const isLeft = (item: AskItem) => item.state === "open" || item.state === "missing";

export const listAsks = defineRpc({
  name: "asks.list",
  input: z.object({ agentId: z.string() }),
  output: z.object({ items: z.array(askItem) }),
});

export const markAsk = defineRpc({
  name: "asks.mark",
  input: z.object({ agentId: z.string(), id: z.number(), state: z.enum(ASK_STATES) }),
  output: z.object({ items: z.array(askItem) }),
});

/** 남은 부탁을 마저 해 달라고 세션에 보낸다. 돌고 있으면 그 턴이 끝난 뒤에 들어간다. */
export const finishAsks = defineRpc({
  name: "asks.finish",
  input: z.object({ agentId: z.string(), ids: z.array(z.number()) }),
  output: z.object({ ok: z.boolean() }),
});
