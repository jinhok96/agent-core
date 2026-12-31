import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/*
 * 세션이 한 일을 마무리할 때 되풀이하는 부탁(검수, 전후 비교, PR, 머지, dev 반영)을 한 번에 골라 시키기 위한 값.
 */

const finishInfo = z.object({
  branch: z.string(),
  /** 기준 브랜치와 다른 파일 수(커밋하지 않은 것 포함). */
  files: z.number(),
  /** 화면 파일이 바뀌었는지. */
  ui: z.boolean(),
  /** 이 브랜치에서 마지막으로 ui-diff 를 돌린 뒤 화면 파일이 그대로인지. */
  compared: z.boolean(),
  /** PR 을 열 수 있는 브랜치. 다가오는 release 가 앞에 온다. */
  bases: z.array(z.string()),
  dev: z.boolean(),
});
export type FinishInfo = z.infer<typeof finishInfo>;

/** 세션 작업 폴더의 브랜치에 내보낼 변경이 있으면 그 내용. 없거나 PR 없이 푸시하는 레포면 null. */
export const getFinish = defineRpc({
  name: "finish.get",
  input: z.object({ workspaceId: z.string() }),
  output: z.object({ info: finishInfo.nullable() }),
});

const finishPlan = z.object({
  review: z.boolean().default(true),
  compare: z.boolean().default(true),
  merge: z.boolean().default(false),
  dev: z.boolean().default(false),
});
export type FinishPlan = z.infer<typeof finishPlan>;
/** 마지막에 고른 단계. 맥과 휴대폰이 같이 쓰도록 호스트에 둔다. 머지·dev 는 되돌리기 어려워 매번 고르게 하고 기억하지 않는다. */
export const finishSettings = defineSettings({ id: "finish", scope: "host", version: 1, schema: finishPlan.pick({ review: true, compare: true }) });

const RELEASE = /^release\/(\d{4})(\d{2})(\d{2})$/;
/** 「release/20261229」 → 「12/29(화) release」. */
export function baseLabel(base: string) {
  const date = base.match(RELEASE);
  if (!date) return base;
  const [, year, month, day] = date;
  const weekday = "일월화수목금토"[new Date(Number(year), Number(month) - 1, Number(day)).getDay()];
  return `${Number(month)}/${Number(day)}(${weekday}) release`;
}

/** 고른 단계를 세션에 보낼 글로 바꾼다. pr 이 있으면 이미 연 PR 을, merged 가 있으면 그 PR 이 머지된 뒤에 고친 것을 마무리한다. */
export function finishPrompt(plan: FinishPlan, target: { base: string; pr?: { number: number; draft: boolean }; merged?: number }) {
  const { base, pr, merged } = target;
  const steps = [
    plan.review ? "변경을 리뷰하고 검증을 돌려 줘. 문제가 있으면 고쳐 줘." : "",
    plan.compare ? `바뀐 화면을 ui-diff 로 전후 비교해 보여 줘.${plan.merge ? " 내가 확인할 때까지 머지하지 말고 기다려 줘." : ""}` : "",
    pr ? "" : merged ? `PR #${merged} 는 이미 머지됐으니 그 뒤에 고친 것만 ${base} 로 새 PR 을 열어 줘.` : `${base} 로 PR 을 열어 줘.`,
    plan.merge ? `${pr?.draft ? "PR 을 초안에서 풀고 " : ""}체크·리뷰·충돌에 문제가 없으면 ${base} 에 머지해 줘. 있으면 머지하지 말고 알려 줘.` : "",
    plan.dev ? "dev 에도 올리고 배포가 끝나는 것까지 확인해 줘." : "",
  ].filter(Boolean);
  if (steps.length === 1) return pr ? `PR #${pr.number}: ${steps[0]}` : steps[0];
  return `${pr ? `PR #${pr.number} 를` : "지금까지 한 것을"} 마무리해 줘.\n${steps.map((step, i) => `${i + 1}. ${step}`).join("\n")}`;
}
