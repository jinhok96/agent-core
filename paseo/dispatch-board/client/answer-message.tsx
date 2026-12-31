import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginClientContext, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { z } from "zod";
import { Answered, BubbleText, CopyFooter, MyBubble } from "./my-bubble";
import { useDesignName } from "./design-pick";
import { font, RADIUS, SPACE } from "./ui";

/*
 * 플러그인이 대신 보낸 답([시안 선택]·[폼 응답]·[플레이그라운드])을 읽기 쉬운 말풍선으로 다시 그린다.
 * 세션은 원래 글(경로·JSON)을 그대로 받고, 화면에서만 바꾼다. 기록에서 매번 다시 만들므로 재시작해도 남는다.
 * 모양이 조금이라도 다르면 바꾸지 않고 원래 글을 보인다. 복사하면 원래 글이 복사된다.
 */

const KIND = "answer-message";

const schema = z.object({
  raw: z.string(),
  /** 무엇에 답했는지. */
  to: z.string(),
  /** 고른 시안. */
  design: z.object({ label: z.string(), path: z.string() }).nullable(),
  values: z.array(z.object({ name: z.string(), value: z.string() })),
  note: z.string(),
});
type Data = z.infer<typeof schema>;

const DESIGN = /^\[시안 선택\] ([A-F]) 안 — ([^\n]+)\n질문: ([\s\S]+?)(?:\n덧붙임: ([\s\S]+))?$/;
const VALUES = /^\[(?:폼 응답|플레이그라운드)\] ([^\n]+)\n(?:컴포넌트: [^\n]+\n)?```json\n([\s\S]+?)\n```(?:\n덧붙임: ([\s\S]+))?$/;

const show = (value: unknown): string =>
  Array.isArray(value) ? value.map(show).join(", ") : typeof value === "boolean" ? (value ? "켬" : "끔") : typeof value === "string" ? value : JSON.stringify(value);

function parseAnswer(raw: string): Data | undefined {
  const text = raw.trim();
  const design = DESIGN.exec(text);
  if (design) {
    return { raw, to: design[3].trim(), design: { label: design[1], path: design[2].trim() }, values: [], note: design[4]?.trim() ?? "" };
  }
  const form = VALUES.exec(text);
  if (form) {
    try {
      const values = Object.entries(JSON.parse(form[2]) as Record<string, unknown>).map(([name, value]) => ({ name, value: show(value) }));
      return { raw, to: form[1].trim(), design: null, values, note: form[3]?.trim() ?? "" };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

const COLOR = /^#[0-9a-f]{3,8}$/i;

function Values({ theme, values }: { theme: PluginTheme; values: Data["values"] }) {
  return (
    <View style={{ gap: SPACE[1] }}>
      {values.map(({ name, value }) => (
        <View key={name} style={{ flexDirection: "row", gap: SPACE[3] }}>
          <Text style={{ minWidth: 72, color: theme.colors.foregroundMuted, fontSize: font(theme).body, lineHeight: Math.round(1.4 * font(theme).body) }}>{name}</Text>
          <View style={{ flexShrink: 1, flexDirection: "row", alignItems: "center", gap: SPACE[1.5] }}>
            {COLOR.test(value) ? <View style={{ width: 14, height: 14, borderRadius: RADIUS.md, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: value }} /> : null}
            <BubbleText theme={theme}>{value || "비움"}</BubbleText>
          </View>
        </View>
      ))}
    </View>
  );
}

/** 고를 때 보던 이름(시안 HTML 의 제목)으로 적는다. */
function DesignName({ theme, label, path }: { theme: PluginTheme; label: string; path: string }) {
  return <BubbleText theme={theme}>{`${label} 안 · ${useDesignName(path)}`}</BubbleText>;
}

function AnswerMessage({ item, theme, timestamp }: PluginTimelineItemProps<Data>) {
  const { raw, to, design, values, note } = item.data;
  return (
    <MyBubble
      theme={theme}
      footer={<CopyFooter theme={theme} timestamp={timestamp} text={raw} />}
    >
      <Answered theme={theme} to={to}>
        {design ? <DesignName theme={theme} {...design} /> : null}
        {values.length ? <Values theme={theme} values={values} /> : null}
        {note ? <BubbleText theme={theme}>{note}</BubbleText> : null}
      </Answered>
    </MyBubble>
  );
}

export function registerAnswerMessage(client: PluginClientContext) {
  const removeTransformer = client.addTimelineTransformer({
    id: KIND,
    query: { itemType: "user_message" },
    transform: ({ item }) => {
      const data = parseAnswer(item.text);
      return data ? { items: [{ type: "plugin", kind: KIND, version: 1, data }] } : undefined;
    },
  });
  const removeRenderer = client.addTimelineRenderer({ kind: KIND, version: 1, schema, Component: AnswerMessage });
  return () => {
    void removeTransformer();
    void removeRenderer();
  };
}
