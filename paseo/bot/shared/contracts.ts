import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** 말풍선 단추가 하는 일. */
const action = z.discriminatedUnion("type", [
  z.object({ type: z.literal("open"), label: z.string(), agentId: z.string() }),
  z.object({ type: z.literal("say"), label: z.string(), text: z.string() }),
  z.object({ type: z.literal("snooze"), label: z.string(), agentId: z.string() }),
  z.object({ type: z.literal("close"), label: z.string() }),
]);
export type BotAction = z.infer<typeof action>;

const waiting = z.object({
  agentId: z.string(),
  workspaceId: z.string().nullable(),
  title: z.string(),
  /** 답을 기다리기 시작한 때(ms). */
  since: z.number(),
});
export type Waiting = z.infer<typeof waiting>;

const question = z.object({
  text: z.string(),
  options: z.array(z.object({ label: z.string(), description: z.string() })),
  multi: z.boolean(),
});
export type BotQuestion = z.infer<typeof question>;

/** 사용자와 봇이 마지막으로 주고받은 말. */
const talk = z.object({
  ask: z.string(),
  running: z.boolean(),
  steps: z.array(z.object({ text: z.string(), agentId: z.string().nullable() })),
  /** 이번 말에서 기억을 찾거나 적었다. */
  memory: z.boolean(),
  reply: z.string(),
  /** 봇이 묻고 기다리는 것. permission 은 되돌리기 어려운 일을 해도 되는지, question 은 고를 것이 있을 때. */
  pending: z.object({ requestId: z.string(), kind: z.enum(["permission", "question"]), questions: z.array(question) }).nullable(),
});
export type Talk = z.infer<typeof talk>;

const state = z.object({
  running: z.number(),
  waiting: z.array(waiting),
  usage: z.object({ pct: z.number(), resetsAt: z.string().nullable() }).nullable(),
  headId: z.string().nullable(),
  talk: talk.nullable(),
});
export type BotState = z.infer<typeof state>;

const news = z.object({
  kind: z.enum(["done", "fail", "merge"]),
  at: z.number(),
  title: z.string(),
  agentId: z.string().nullable(),
  /** 실패한 것이 루틴 실행인지. */
  routine: z.boolean(),
});
export type News = z.infer<typeof news>;

export const watchBot = defineSubscription({
  name: "bot.watch",
  input: z.object({}),
  event: z.discriminatedUnion("type", [z.object({ type: z.literal("state"), state }), z.object({ type: z.literal("news"), news })]),
});

const greeting = z.object({ mood: z.enum(["back", "sleep"]), text: z.string(), actions: z.array(action) });
export type Greeting = z.infer<typeof greeting>;

/** 자리를 비웠다 왔거나 퇴근할 때가 됐을 때 부른다. 할 말이 없으면 null. */
export const greet = defineRpc({
  name: "bot.greet",
  input: z.object({ awayMs: z.number() }),
  output: z.object({ greeting: greeting.nullable() }),
});

export const say = defineRpc({ name: "bot.say", input: z.object({ text: z.string().trim().min(1).max(4000) }), output: z.object({}) });

export const stop = defineRpc({ name: "bot.stop", input: z.object({}), output: z.object({}) });

/** answers 가 null 이면 「아니」. permission 이면 빈 객체가 「응」이다. */
export const answer = defineRpc({
  name: "bot.answer",
  input: z.object({ requestId: z.string(), answers: z.record(z.string(), z.string()).nullable() }),
  output: z.object({}),
});

const memory = z.object({ id: z.number(), text: z.string(), at: z.string() });
export type Memory = z.infer<typeof memory>;

export const listMemories = defineRpc({ name: "bot.memories", input: z.object({}), output: z.object({ items: z.array(memory) }) });

export const forget = defineRpc({ name: "bot.forget", input: z.object({ id: z.number() }), output: z.object({ items: z.array(memory) }) });
