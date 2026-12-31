import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { board } from "./contracts";

/** 리뷰 루틴이 쓰는 결정 값. */
export const REVIEW_DECISIONS = ["미결정", "진행", "보류", "제외", "해결됨"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

const metricPoint = z.object({ week: z.string(), value: z.string() });

/** 진행한 항목의 효과를 주차마다 따라가는 보고서 칸 하나. 값은 보고서 글자 그대로다. */
const reviewMetric = z.object({
  label: z.string().default(""),
  section: z.string().default(""),
  row: z.string().default(""),
  column: z.string().default(""),
  better: z.string().default(""),
  baseline: metricPoint.nullable().default(null),
  since: z.string().nullable().default(null),
  history: z.array(metricPoint).default([]),
});

/** ledger.json 의 주차를 넘는 항목. */
const reviewItem = z.object({
  id: z.string(),
  title: z.string(),
  area: z.string().default(""),
  app: z.string().nullable().default(null),
  weeks: z.array(z.string()).default([]),
  decision: z.string().default("미결정"),
  decidedAt: z.string().nullable().default(null),
  cardId: z.string().nullable().default(null),
  metric: reviewMetric.nullable().default(null),
  plan: z.string().default(""),
});
export type ReviewItem = z.infer<typeof reviewItem>;
export const ledgerItem = reviewItem;

/** comments.jsonl 한 줄. 덧붙이기만 한다. */
const reviewComment = z.object({
  at: z.string(),
  week: z.string().nullable().default(null),
  itemId: z.string().nullable().default(null),
  decision: z.string().nullable().default(null),
  text: z.string().default(""),
  source: z.string().default(""),
});
export type ReviewComment = z.infer<typeof reviewComment>;
export const commentLine = reviewComment;

const review = z.object({
  /** 분류를 마친 주차, 최근이 앞이다. */
  weeks: z.array(z.string()),
  items: z.array(reviewItem),
  /** 오래된 것이 앞이다(파일 순서). */
  comments: z.array(reviewComment),
});
export type Review = z.infer<typeof review>;

/** 리뷰 화면 하나의 RPC 묶음. 확장이 만드는 리뷰 화면도 같은 모양을 쓴다. */
export function reviewRpcs(prefix: string) {
  return {
    getReview: defineRpc({ name: `${prefix}.get`, input: z.object({}), output: review }),
    /** 결정을 바꾸고 기록에 한 줄 덧붙인다. 「진행」인데 카드가 없으면 ledger plan 으로 「할 일」 카드를 만든다. */
    setReviewDecision: defineRpc({
      name: `${prefix}.decide`,
      input: z.object({ itemId: z.string(), decision: z.enum(REVIEW_DECISIONS) }),
      output: z.object({ review, board: board.nullable() }),
    }),
    /** 코멘트를 기록에 한 줄 덧붙인다. itemId 가 null 이면 항목에 묶이지 않는 전체 코멘트다. */
    addReviewComment: defineRpc({
      name: `${prefix}.comment`,
      input: z.object({ itemId: z.string().nullable(), text: z.string().min(1) }),
      output: review,
    }),
  };
}
export type ReviewRpcs = ReturnType<typeof reviewRpcs>;

export const usageReviewRpcs = reviewRpcs("usage-review");
