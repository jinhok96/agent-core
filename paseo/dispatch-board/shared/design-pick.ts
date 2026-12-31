import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/*
 * 시안 고르기: 세션이 design_pick 도구로 시안 HTML 여러 개를 내면 채팅에 나란히(좁으면 탭) 그리는 카드를 붙이고,
 * 사용자가 하나를 고르고 덧붙일 말을 적어 보내면 그 선택을 세션에 내 메시지로 보낸다.
 */

export const DESIGN_PICK_KIND = "design-pick";

export const designPickCard = z.object({
  /** 타임라인 행 id(렌더러는 행 id 를 받지 못해 data 에 넣는다). */
  id: z.string(),
  question: z.string(),
  paths: z.array(z.string()),
  /** 보낸 선택. 보내면 같은 행을 이 값을 넣어 다시 붙여 다시 열어도 고른 상태로 보인다. */
  picked: z.object({ index: z.number(), note: z.string() }).nullable(),
});
export type DesignPickCard = z.infer<typeof designPickCard>;

export const submitDesignPick = defineRpc({
  name: "design-pick.submit",
  input: z.object({ agentId: z.string(), card: designPickCard, index: z.number(), note: z.string() }),
  output: z.object({ ok: z.boolean() }),
});

/** 시안 응답 맨 앞에 붙는 내용 해시(sha1 hex)의 길이. */
export const DESIGN_HASH = 40;

/**
 * 시안 HTML(server/html-file.ts 가 상대경로 자산을 실은 것)을 해시와 UTF-8 바이트로 받는다. 몇 MB 라 JSON 문자열로 보내면 데몬·앱이 해석하는 시간이 길다.
 * 가진 내용의 해시(have)를 주면 그대로일 때 빈 바이트가 온다.
 */
export const readDesign = defineRpc({
  name: "design-pick.read",
  input: z.object({ path: z.string(), have: z.string().optional() }),
  output: z.instanceof(Uint8Array),
});

/** A, B, C … */
export const optionLabel = (index: number) => String.fromCharCode(65 + index);
