import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/*
 * 정한 시각까지 계속. 할 일 목록이 끝나거나 물을 것이 생겨도 세션이 멈추지 않고 정한 시각까지 이어서 일한다(server/keep-going.ts).
 * 이것이 없으면 자리를 비울 때마다 「질문은 남겨 두고 계속 진행해」 를 되풀이해 말해야 한다.
 */

/** 세션 metadata 키. 최상위 세션에만 둔다. */
export const KEEP_GOING_KEY = "dispatch-board.keep-going";

/** metadata 에 그대로 넣으므로 interface 가 아니라 type 이다. */
export type KeepGoing = {
  /** 이 시각(ISO)까지 이어서 일한다. */
  until: string;
  goal: string | null;
  /** 쉬고 있으면 이 시각에 이어 하기를 보낸다. 턴이 끝날 때 정한다. */
  at: string | null;
  /** 이어 하기를 보낸 시각. 사용자가 연 턴이면 null. */
  nudgedAt: string | null;
  /** 이어 하기를 받고도 한 일이 없는 턴이 잇따른 수. 늘수록 뜸하게 보내다가 쉰다. */
  idle: number;
  /** 오류로 끝난 턴이 잇따른 수. */
  fails: number;
  /** 어떻게 일할지 다 적은 첫 메시지를 보냈다. 그 뒤로는 짧게 보내 대화를 채우지 않는다. */
  told: boolean;
  /** 바깥 일을 기다리며 끝난 턴이 잇따른 수. */
  waits: number;
  /** 사용자가 멈췄거나 할 일을 찾지 못해 쉰다. 사용자가 말을 걸면 다시 이어 간다(핑·하위 세션 보고로는 풀리지 않는다). */
  paused: boolean;
};

export function keepGoingOf(metadata: Readonly<Record<string, unknown>> | null | undefined): KeepGoing | null {
  const value = metadata?.[KEEP_GOING_KEY] as Partial<KeepGoing> | null | undefined;
  if (typeof value?.until !== "string" || Number.isNaN(Date.parse(value.until))) return null;
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  return { until: value.until, goal: text(value.goal), at: text(value.at), nudgedAt: text(value.nudgedAt), idle: Number(value.idle) || 0, fails: Number(value.fails) || 0, waits: Number(value.waits) || 0, told: value.told === true, paused: value.paused === true };
}

/** 이보다 먼 시각은 받지 않는다. */
export const KEEP_GOING_MAX_MS = 72 * 3_600_000;

/** 정한 시각까지 계속을 걸거나(until) 끈다(null). */
export const setKeepGoingRpc = defineRpc({
  name: "sessions.keep-going",
  input: z.object({ agentId: z.string(), until: z.string().nullable() }),
  output: z.object({ ok: z.literal(true) }),
});
