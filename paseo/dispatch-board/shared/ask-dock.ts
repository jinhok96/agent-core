import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { askFormCard } from "./ask-form";
import { designPickCard } from "./design-pick";

/*
 * 답할 판(client/ask-dock.tsx): 질문·수정 승인·시안 고르기·폼에 작성창 자리에서 답한다.
 * 질문은 대기 요청 목록(pendingRequestsOf)에 실려 오고, 답은 Paseo 질문 폼과 같은 형태로 보낸다.
 * 시안·폼은 턴을 마치고 기다리므로 대기 요청이 없다. 카드를 띄울 때 세션 metadata 에 표시를 남기고 내용은 파일에 둔다.
 */

export const askQuestion = z.object({
  question: z.string(),
  header: z.string(),
  options: z.array(z.object({ label: z.string(), description: z.string().optional(), preview: z.string().optional() })),
  multiSelect: z.boolean(),
  /** 선택지 말고 글로도 답할 수 있다. */
  allowOther: z.boolean(),
  /** 비워 두고 보내도 된다. */
  allowEmpty: z.boolean(),
  placeholder: z.string().optional(),
});
export type AskQuestion = z.infer<typeof askQuestion>;

const str = (value: unknown) => (typeof value === "string" ? value : undefined);

/** Paseo 질문 폼(question-form-card-core.ts parseQuestionFormQuestions)과 같은 규칙. 읽을 수 없으면 null(Paseo 폼으로 답한다). */
export function readQuestions(input: Record<string, unknown> | undefined): AskQuestion[] | null {
  if (!Array.isArray(input?.questions) || !input.questions.length) return null;
  const questions: AskQuestion[] = [];
  for (const raw of input.questions as Record<string, unknown>[]) {
    const question = str(raw?.question);
    const header = str(raw?.header);
    if (question === undefined || header === undefined || !Array.isArray(raw.options)) return null;
    const options: AskQuestion["options"] = [];
    for (const option of raw.options as Record<string, unknown>[]) {
      const label = str(option?.label);
      if (label === undefined) return null;
      options.push({ label, description: str(option.description), preview: str(option.preview) });
    }
    questions.push({
      question,
      header,
      options,
      multiSelect: raw.multiSelect === true,
      allowOther: raw.allowOther === true || raw.isOther === true || !options.length,
      allowEmpty: raw.allowEmpty === true,
      placeholder: str(raw.placeholder),
    });
  }
  return questions;
}

/** 세션이 답을 기다리는 요청 하나. */
export interface PendingRequest {
  /** Paseo 권한 요청 종류. question(AskUserQuestion)·plan(계획 승인)·tool·mode·other. */
  kind: string;
  /** 사람이 볼 한 줄: 질문 첫 줄, 계획 제목, 도구 이름 등. */
  title: string;
  requestId: string;
  /** 답할 판에 그릴 질문. 질문이 아니거나 읽지 못하면 null. */
  questions: AskQuestion[] | null;
}

interface PermissionLike {
  readonly id: string;
  readonly kind?: string;
  readonly name?: string;
  readonly title?: string;
  readonly description?: string;
  readonly input?: unknown;
}

/** 요청을 한 줄로. AskUserQuestion 은 첫 질문, 그 밖에는 제목·도구 이름. */
function requestTitle(request: PermissionLike, input: Record<string, unknown> | undefined) {
  const first = Array.isArray(input?.questions) ? (input.questions[0] as { question?: unknown } | undefined) : undefined;
  return str(first?.question) ?? (request.title || request.description || request.name || "답을 기다리는 중");
}

/** 세션 정보의 대기 요청(pendingPermissions). 오래된 앱은 주지 않는다. */
export function pendingRequestsOf(agent: { readonly pendingPermissions?: readonly PermissionLike[] | null } | null | undefined): PendingRequest[] {
  return (agent?.pendingPermissions ?? []).map((request) => {
    const input = request.input as Record<string, unknown> | undefined;
    return {
      kind: request.kind ?? "other",
      title: requestTitle(request, input).replace(/\s+/g, " ").slice(0, 140),
      requestId: request.id,
      questions: request.kind === "question" ? readQuestions(input) : null,
    };
  });
}

/** 질문 글 → 답. null 이면 답하지 않고 닫는다. */
export const answerQuestion = defineRpc({
  name: "ask-dock.answer",
  input: z.object({ agentId: z.string(), requestId: z.string(), answers: z.record(z.string(), z.string()).nullable() }),
  output: z.object({ ok: z.boolean() }),
});

/** 아직 답하지 않은 시안·폼 카드의 id(세션 metadata). */
export const ASK_CARD_KEY = "dispatch-board.ask-card";

/** 답하기 전에 브라우저 요소 같은 다른 요청을 보내 사라진 질문. 답은 메시지로 보낸다. */
/** maybe: 그 뒤 보낸 글이 답 같기도 하다. 짐작으로 지우지 않고 「답하셨나요?」 로 물어 둔다. */
const lostQuestion = z.object({ id: z.string(), questions: z.array(askQuestion), maybe: z.boolean().optional() });
export const LOST_QUESTION = "lost-question:";
/** 답 못 한 질문 카드의 id(세션 metadata). 시안·폼 카드와 서로 덮지 않게 따로 둔다. */
export const LEFT_QUESTION_KEY = "dispatch-board.left-question";
/** 답을 기다리는 시안·폼 카드와 답 못 한 질문의 id. */
export function cardIdsOf(metadata: Readonly<Record<string, unknown>> | null | undefined): { card: string | null; left: string | null } {
  const text = (key: string) => (typeof metadata?.[key] === "string" ? (metadata[key] as string) : null);
  return { card: text(ASK_CARD_KEY), left: text(LEFT_QUESTION_KEY) };
}

const askCard = z.discriminatedUnion("kind", [z.object({ kind: z.literal("design"), card: designPickCard }), z.object({ kind: z.literal("form"), card: askFormCard }), z.object({ kind: z.literal("question"), card: lostQuestion })]);
export type AskCard = z.infer<typeof askCard>;

export const getAskCard = defineRpc({
  name: "ask-dock.card",
  input: z.object({ id: z.string() }),
  output: z.object({ card: askCard.nullable() }),
});

/** 시안·폼 판을 답하지 않고 닫는다. 대화의 카드에서 다시 연다(open). */
export const setAskCardOpen = defineRpc({
  name: "ask-dock.open",
  input: z.object({ agentId: z.string(), card: askCard, open: z.boolean() }),
  output: z.object({ ok: z.boolean() }),
});
