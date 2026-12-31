import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/*
 * 컴포넌트 플레이그라운드: 세션이 component_playground 도구로 레포의 React 컴포넌트 파일과 props 스키마를 내면
 * 서버가 esbuild(+ 레포 Tailwind)로 한 파일로 묶고, 채팅 카드가 HtmlFrame 에 그린 뒤 스키마로 만든 컨트롤로 props 를 바꿔 보여 준다.
 * 「이 조합으로」를 누르면 그때 props 를 JSON 으로 세션에 내 메시지로 보낸다.
 */

export const PLAYGROUND_KIND = "component-playground";

const base = { name: z.string().min(1), label: z.string().optional() };

export const playgroundControl = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("text"), default: z.string().optional() }),
  z.object({ ...base, type: z.literal("select"), options: z.array(z.union([z.string(), z.number()])).min(1), default: z.union([z.string(), z.number()]).optional() }),
  z.object({ ...base, type: z.literal("toggle"), default: z.boolean().optional() }),
  z.object({ ...base, type: z.literal("number"), default: z.number().optional(), min: z.number().optional(), max: z.number().optional() }),
]);
export type PlaygroundControl = z.infer<typeof playgroundControl>;

const propValues = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));

/** 나란히 비교할 안 하나. props 는 그 안에서만 다른 값이고 나머지는 컨트롤 값을 함께 쓴다. */
export const playgroundVariant = z.object({ label: z.string().min(1), props: propValues });
export type PlaygroundVariant = z.infer<typeof playgroundVariant>;
export type PlaygroundValues = z.infer<typeof propValues>;

export const playgroundCard = z.object({
  /** 타임라인 행 id 이자 번들 파일 이름(렌더러는 행 id 를 받지 못해 data 에 넣는다). */
  id: z.string(),
  title: z.string(),
  entry: z.string(),
  exportName: z.string(),
  controls: z.array(playgroundControl),
  /** 있으면 안마다 나란히 그리고 하나를 고르게 한다. */
  compare: z.array(playgroundVariant).optional(),
  /** 마지막으로 보낸 조합. 보내도 카드는 잠기지 않고 다른 조합을 또 보낼 수 있다. */
  sent: propValues.nullable(),
});
export type PlaygroundCard = z.infer<typeof playgroundCard>;

/** 컨트롤의 처음 값(default 가 없으면 빈 글·첫 선택지·꺼짐·min 또는 0). */
export function initialValue(control: PlaygroundControl): string | number | boolean {
  if (control.default !== undefined) return control.default;
  if (control.type === "select") return control.options[0]!;
  if (control.type === "toggle") return false;
  if (control.type === "number") return control.min ?? 0;
  return "";
}

export const readPlayground = defineRpc({
  name: "playground.read",
  input: z.object({ id: z.string() }),
  /** `{ js, css }` JSON 의 UTF-8 바이트(번들 파일 그대로). 몇백 KB~몇 MB 라 바이트로 보내야 데몬이 다시 해석하지 않는다. */
  output: z.instanceof(Uint8Array),
});

export const sendPlayground = defineRpc({
  name: "playground.send",
  input: z.object({ agentId: z.string(), card: playgroundCard, values: propValues, picked: z.string().optional() }),
  output: z.object({ ok: z.boolean() }),
});
