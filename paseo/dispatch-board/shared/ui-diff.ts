import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/*
 * ui-diff(~/.claude/scripts/ui-diff/ui-diff.mjs) 결과를 채팅 카드와 탭으로 보여 준다.
 * ui-diff 는 마지막 줄에 「보기: <출력 폴더>/report.html」 을 찍는다. 그 셸 호출을 카드로 바꾼다.
 */

const pair = z.object({ onlyBefore: z.array(z.string()), onlyAfter: z.array(z.string()) });
/** [x, y, w, h, 걸친 요소 설명[]] */
const region = z.tuple([z.number(), z.number(), z.number(), z.number()]).rest(z.unknown());

/** results.json 항목 중 화면에 쓰는 것만. 서버가 이 모양으로 줄여 보낸다. */
export const uiDiffResult = z.object({
  id: z.string(),
  status: z.enum(["same", "diff", "error", "new"]),
  files: z.string().optional(),
  error: z.object({ before: z.string().optional(), after: z.string().optional() }).optional(),
  content: z.array(z.string()).default([]),
  layout: pair.optional(),
  console: pair.optional(),
  server: pair.optional(),
  network: pair.optional(),
  writes: z.object({ before: z.number(), after: z.number(), diff: z.array(z.string()) }).optional(),
  pixel: z
    .object({
      ratio: z.number(),
      n: z.number(),
      unstable: z.number(),
      sizes: z.tuple([z.tuple([z.number(), z.number()]), z.tuple([z.number(), z.number()])]),
      regions: z.array(region),
      unstableRegions: z.array(region).default([]),
      shifted: z.object({ n: z.number(), regions: z.array(region) }).optional(),
      more: z.number().default(0),
    })
    .optional(),
});
export type UiDiffResult = z.infer<typeof uiDiffResult>;

export const readUiDiff = defineRpc({
  name: "ui-diff.results",
  input: z.object({ dir: z.string() }),
  output: z.object({ meta: z.string(), results: z.array(uiDiffResult), approved: z.array(z.string()) }),
});

/**
 * 시나리오 하나를 「의도한 차이」로 승인한다. 서버가 결과 폴더의 approved.json 에 남기고, 실행한 세션에
 * 「[ui-diff 승인] …」 메시지로 출력 폴더를 보내 다음 실행에서 UIDIFF_BASELINE 으로 쓰게 한다.
 */
export const approveUiDiff = defineRpc({
  name: "ui-diff.approve",
  input: z.object({ agentId: z.string(), dir: z.string(), id: z.string() }),
  output: z.object({ approved: z.array(z.string()) }),
});

/** 결과 폴더의 png 한 장(base64). */
export const readUiDiffImage = defineRpc({
  name: "ui-diff.image",
  input: z.object({ dir: z.string(), file: z.string() }),
  output: z.object({ data: z.string() }),
});

/** 결과 폴더의 report.html 을 png 를 data URL 로 실어 HtmlFrame 에서 그대로 돌게 고친 것. */
export const readUiDiffReport = defineRpc({
  name: "ui-diff.report",
  input: z.object({ dir: z.string() }),
  output: z.object({ html: z.string() }),
});

/** runs.jsonl 한 줄. */
export const uiDiffRun = z.object({
  dir: z.string(),
  at: z.string(),
  meta: z.string(),
  diff: z.number(),
  error: z.number(),
  same: z.number(),
  new: z.number().default(0),
  /** 실행한 Paseo 세션 id·원본 레포 경로·브랜치. 예전 기록에는 없다. */
  agent: z.string().nullable().default(null),
  /** 세션 제목(서버가 Paseo 에이전트 파일에서 붙인다). */
  title: z.string().nullable().default(null),
  /** 실행한 세션의 상위 세션 id 들(가까운 것부터). 상위 세션의 「이 세션」 탭에 하위 세션 실행도 보이게 한다. */
  ancestors: z.array(z.string()).default([]),
  project: z.string().nullable().default(null),
  branch: z.string().nullable().default(null),
});
export type UiDiffRun = z.infer<typeof uiDiffRun>;

/** 최근 ui-diff 실행(~/.cache/ui-diff/runs.jsonl, 결과 폴더가 남아 있는 것만, 새것부터 100개). */
export const listUiDiffRuns = defineRpc({
  name: "ui-diff.runs",
  input: z.object({}),
  output: z.object({
    runs: z.array(uiDiffRun),
  }),
});

export const uiDiffCard = z.object({ dir: z.string() });
export type UiDiffCard = z.infer<typeof uiDiffCard>;

/** ui-diff 출력의 「보기: <출력 폴더>/report.html」 줄에서 결과 폴더를 읽는다(세션이 tail 로 잘라도 남는 마지막 줄). */
export function parseUiDiffOutput(output: string): UiDiffCard | undefined {
  const dir = /^보기: (.+)[\\/]report\.html\s*$/m.exec(output)?.[1];
  return dir ? { dir } : undefined;
}
