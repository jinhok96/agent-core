import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/*
 * 질문 폼: AskUserQuestion 선택지로 담기 어려운 입력(색·슬라이더·날짜·순서·표)을 세션이 ask_form 도구로 HTML 폼으로 내면
 * 채팅에 카드로 그리고, 사용자가 채워 「보내기」를 누르면 폼 값을 JSON 으로 세션에 내 메시지로 보낸다.
 */

export const ASK_FORM_KIND = "ask-form";

const formValues = z.record(z.string(), z.json());

export const askFormCard = z.object({
  /** 타임라인 행 id(렌더러는 행 id 를 받지 못해 data 에 넣는다). */
  id: z.string(),
  title: z.string(),
  /** 세션이 쓴 폼 HTML 조각. 카드가 입력 컴포넌트 스크립트·스타일을 앞에 붙여 그린다(client/ask-form-kit.ts). */
  html: z.string(),
  /** 보낸 값. 보내면 같은 행을 이 값을 넣어 다시 붙여 다시 열어도 채운 채 잠긴 상태로 보인다. */
  submitted: formValues.nullable(),
});
export type AskFormCard = z.infer<typeof askFormCard>;

export const submitAskForm = defineRpc({
  name: "ask-form.submit",
  input: z.object({ agentId: z.string(), card: askFormCard, values: formValues, note: z.string().optional() }),
  output: z.object({ ok: z.boolean() }),
});
