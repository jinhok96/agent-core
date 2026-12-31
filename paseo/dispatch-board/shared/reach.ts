import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/* PR 의 변경이 어디까지 나갔는지. 브랜치에 커밋이 들어 있는지와 실제 사이트 버전으로 본다(server/reach.ts). */

const reachStage = z.object({
  id: z.enum(["base", "dev", "main", "prod"]),
  /** 「dev」「release/20261229」「main」「운영」「v0.36.0」. */
  label: z.string(),
  /** part: 일부 앱에만 나갔다. wait: 브랜치에는 들어갔지만 사이트에는 아직이다. unsure: 사이트 버전을 읽지 못했다. */
  state: z.enum(["in", "part", "wait", "unsure", "out"]),
  /** 무엇이 남았거나 확인되지 않았는지. */
  detail: z.string().nullable(),
});
export type ReachStage = z.infer<typeof reachStage>;

const SUFFIX = { in: "", part: " 일부", wait: " 배포 전", unsure: " 확인 못 함", out: "" } as const;

/** PR 번호 옆에 붙일 가장 멀리 간 단계(「dev」「운영 일부」). 아직 아무 데도 안 갔으면 빈 글. */
export function reachText(stages: readonly ReachStage[]): string {
  const last = stages.findLast((stage) => stage.state !== "out" && stage.id !== "base");
  return last ? `${last.label}${SUFFIX[last.state]}` : "";
}

export const getPrReach = defineRpc({
  name: "prs.reach",
  input: z.object({ url: z.string() }),
  output: z.object({ stages: z.array(reachStage) }),
});
