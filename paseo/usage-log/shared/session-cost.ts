import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const RANGE_DAYS = [7, 14, 30] as const;
const range = z.object({ days: z.union([z.literal(7), z.literal(14), z.literal(30)]) });

/** 컨텍스트 크기 구간 경계(토큰). 마지막 구간은 그 이상. */
export const CTX_EDGES = [0, 50_000, 100_000, 150_000, 200_000, 250_000, 300_000, 350_000, 400_000, 500_000];

const tokens = z.object({ input: z.number(), read: z.number(), write: z.number(), output: z.number() });

const sessionDay = z.object({
  cost: z.number(),
  tokens,
  /** 토큰 종류별 비용 */
  costByType: tokens,
  calls: z.number(),
  over250Cost: z.number(),
  keeperCost: z.number(),
  keeperTurns: z.number(),
  activeMs: z.number(),
  peak: z.number(),
  ctxSum: z.number(),
  mainCalls: z.number(),
  /** CTX_EDGES 구간마다 그 크기로 보낸 호출의 비용 */
  ctxCost: z.array(z.number()),
});

const session = z.object({
  id: z.string(),
  agentId: z.string().nullable(),
  title: z.string(),
  project: z.string(),
  kind: z.enum(["top", "child", "auto", "outside"]),
  start: z.number(),
  end: z.number(),
  compacts: z.array(z.object({ t: z.number(), trigger: z.string(), pre: z.number() })),
  byDay: z.record(z.string(), sessionDay),
  byModel: z.record(z.string(), z.number()),
});

export type SessionDay = z.infer<typeof sessionDay>;
export type SessionRow = z.infer<typeof session>;

/** 최근 N일 Claude 세션의 비용·토큰·컨텍스트·compact (transcript 집계). 비용은 API 환산. */
export const sessionStats = defineRpc({
  name: "usage-log.stats.sessions",
  input: range,
  output: z.object({
    days: z.array(z.string()),
    sessions: z.array(session),
    /** 단가를 모르는 모델(cost-state 를 아직 못 본 모델) */
    unpriced: z.array(z.string()),
  }),
});
