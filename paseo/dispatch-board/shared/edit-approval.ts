import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/*
 * 도구 승인 요청: Edit·Write 는 파일의 변경 전·후를 좌우로, 그 밖의 도구(명령 등)는 실행할 내용을 보여 주고 그 자리에서 허용·거부한다.
 * 웹·데스크톱은 답할 판(client/ask-dock.tsx)이 Paseo 승인 카드를 대신한다. 휴대폰 앱은 Paseo 카드를 숨길 수 없어 그 위에 비교 카드를 따로 둔다.
 */

const action = z.object({
  id: z.string(),
  label: z.string(),
  behavior: z.enum(["allow", "deny"]),
});
export type EditApprovalAction = z.infer<typeof action>;

const item = z.object({
  requestId: z.string(),
  /** 도구 이름(Edit·MultiEdit·Write). */
  tool: z.string(),
  filePath: z.string(),
  /** 파일 수정이 아닌 도구가 실행할 내용(명령, 또는 입력 JSON). 있으면 filePath·before·after 는 비어 있다. */
  text: z.string().nullable(),
  /** 지금 디스크의 파일. 없는 파일이면 빈 문자열. */
  before: z.string(),
  /** 요청대로 바꾼 뒤의 파일. */
  after: z.string(),
  /** 변경 후를 만들지 못한 이유(old_string 을 못 찾음 등). 있으면 before·after 는 old_string·new_string 만 담는다. */
  error: z.string().nullable(),
  actions: z.array(action),
});
export type EditApprovalItem = z.infer<typeof item>;

export const getEditApprovals = defineRpc({
  name: "edit-approval.get",
  input: z.object({ agentId: z.string() }),
  output: z.object({ items: z.array(item) }),
});

export const respondEditApproval = defineRpc({
  name: "edit-approval.respond",
  input: z.object({ agentId: z.string(), requestId: z.string(), actionId: z.string(), behavior: z.enum(["allow", "deny"]), reason: z.string().optional() }),
  output: z.object({ ok: z.boolean() }),
});
