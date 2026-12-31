import type { PluginClientContext, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Text } from "react-native";
import { z } from "zod";
import { Answered, BubbleText, clock, MyBubble } from "./my-bubble";
import { font, SPACE } from "./ui";

/*
 * Claude 의 AskUserQuestion 에 내가 고른·입력한 답을 채팅에 내 말풍선으로 남긴다.
 * Paseo 는 이 도구를 이름 모를 도구로 보고 접힌 한 줄(도구 이름)만 보여 준다. 기록에는 질문(input.questions)과
 * 도구 결과(`Your questions have been answered: "질문"="답", … .` 글, 또는 answers 를 담은 객체)가 남으므로
 * 끝난 호출만 질문·답 말풍선으로 바꾼다(0.21.4 부터는 질문·답을 담은 plain_text 로 온다). 기록에서 매번 다시 만들므로 재시작해도 남는다. 답을 못 찾으면 원래 줄을 둔다.
 */

const KIND = "question-answer";
const TAILS = ['". You can now continue', '". Read the answers carefully'];

const schema = z.object({
  items: z.array(z.object({ header: z.string(), question: z.string(), answer: z.string() })),
});
type Data = z.infer<typeof schema>;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** 도구 결과를 글 하나로(글, 내용 블록 배열, { text|content|output } 객체). */
function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textOf).join("\n");
  const r = record(value);
  if (!r) return "";
  return textOf(r.text ?? r.content ?? r.output ?? "");
}

function answersFromText(text: string, questions: string[]): Record<string, string> {
  const answers: Record<string, string> = {};
  questions.forEach((question, i) => {
    const marker = `"${question}"="`;
    const at = text.indexOf(marker);
    if (at < 0) return;
    const start = at + marker.length;
    const next = questions[i + 1];
    let end = next ? text.indexOf(`", "${next}"="`, start) : -1;
    if (end < 0) end = Math.min(...TAILS.map((t) => text.indexOf(t, start)).filter((n) => n >= 0), text.lastIndexOf('"'));
    if (end > start) answers[question] = text.slice(start, end);
  });
  return answers;
}

function parse(input: unknown, output: unknown): Data | undefined {
  const raw = record(input)?.questions;
  if (!Array.isArray(raw)) return undefined;
  const questions = raw.flatMap((q) => {
    const r = record(q);
    return r && typeof r.question === "string" ? [{ question: r.question, header: typeof r.header === "string" ? r.header : "" }] : [];
  });
  const given = record(record(output)?.answers) ?? record(record(input)?.answers);
  const parsed = answersFromText(textOf(output), questions.map((q) => q.question));
  const items = questions.flatMap((q) => {
    const answer = given?.[q.question] ?? parsed[q.question];
    return typeof answer === "string" && answer.trim() ? [{ ...q, answer: answer.trim() }] : [];
  });
  return items.length ? { items } : undefined;
}

/**
 * Paseo 0.21.4 부터 답한 호출은 `{ label: 첫 질문, text: "질문\n답" 을 빈 줄로 이은 글 }` 로 온다(머리말은 빠짐).
 * 질문은 한 줄이라 빈 줄로 나눈 덩어리의 첫 줄이 질문, 나머지가 답이다. 한 줄짜리 덩어리는 앞 답의 다음 문단이다.
 */
function parsePlainText(label: string | undefined, text: string | undefined): Data | undefined {
  if (!label || !text?.startsWith(`${label}\n`)) return undefined;
  const items: Data["items"] = [];
  for (const block of text.split("\n\n")) {
    const cut = block.indexOf("\n");
    const last = items[items.length - 1];
    if (cut < 0 && last) last.answer += `\n\n${block}`;
    else if (cut > 0) items.push({ header: "", question: block.slice(0, cut), answer: block.slice(cut + 1) });
  }
  const answered = items.map((q) => ({ ...q, answer: q.answer.trim() })).filter((q) => q.answer);
  return answered.length ? { items: answered } : undefined;
}

function QuestionAnswer({ item, theme, timestamp }: PluginTimelineItemProps<Data>) {
  return (
    <MyBubble theme={theme} footer={<Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, marginTop: SPACE[2] }}>{clock(timestamp)}</Text>}>
      {item.data.items.map((q) => (
        <Answered key={q.question} theme={theme} to={q.question}>
          <BubbleText theme={theme}>{q.answer}</BubbleText>
        </Answered>
      ))}
    </MyBubble>
  );
}

export function registerQuestionAnswers(client: PluginClientContext) {
  const removeTransformer = client.addTimelineTransformer({
    id: KIND,
    query: { itemType: "tool_call" },
    transform: ({ item }) => {
      if (item.name.toLowerCase() !== "askuserquestion" || item.status !== "completed") return undefined;
      const { detail } = item;
      const data =
        detail.type === "unknown" ? parse(detail.input, detail.output) : detail.type === "plain_text" ? parsePlainText(detail.label, detail.text) : undefined;
      return data ? { items: [{ type: "plugin", kind: KIND, version: 1, data }] } : undefined;
    },
  });
  const removeRenderer = client.addTimelineRenderer({ kind: KIND, version: 1, schema, Component: QuestionAnswer });
  return () => {
    void removeTransformer();
    void removeRenderer();
  };
}
