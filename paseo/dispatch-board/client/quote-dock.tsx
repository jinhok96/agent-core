import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginComposer } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { TextInput } from "react-native";
import { quoteSource } from "../shared/contracts";
import { controlHeight, FieldInput, font, Icon, RADIUS, SPACE } from "./ui";
import { reportUse } from "./web";

/*
 * 작성창에 붙인 인용을 「인용한 글 + 이 글에 대한 말」 짝으로 작성창 바로 위에 쌓아 보인다(웹·데스크톱 전용, 자리는 ask-place.ts).
 * 인용은 작성창 첨부(quoteSource)로 둔다. 그래서 초안과 함께 남고, 보내면 메시지와 함께 간다. 말은 첨부 글에 적으므로 칸을 벗어날 때 첨부를 바꾼다.
 * Paseo 가 작성창 안에 그리는 인용 알약은 이 판이 있는 동안 감춘다.
 */

export type Quote = { id: string; quote: string; note: string };
type Item = PluginComposer["attachments"][number]["item"];

const NOTE = "\n코멘트: ";
const oneLine = (text: string, max: number) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
};

function itemOf({ id, quote, note }: Quote): Item {
  const quoted = quote
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return {
    id,
    // 보낸 메시지 말풍선의 알약에 title 과 identifier 가 이어서 보인다(한 알약 260px). 내가 쓴 말을 앞에 둔다.
    identifier: "인용",
    title: note ? `${oneLine(note, 24)} 「${oneLine(quote, 12)}」` : oneLine(quote, 40),
    url: `https://quote.invalid/${id}`,
    text: note ? `사용자가 아래 부분을 인용하고 코멘트를 달았습니다.\n\n${quoted}\n${NOTE}${note}` : `사용자가 아래 부분을 인용했습니다.\n\n${quoted}`,
    resourceType: "quote",
  };
}

/** 첨부 글(「> 」 줄 = 인용, 「코멘트: 」 뒤 = 말)에서 다시 읽는다. */
function readQuote(item: Item): Quote {
  const at = item.text.indexOf(NOTE);
  const body = at >= 0 ? item.text.slice(0, at) : item.text;
  const quote = body.split("\n").filter((line) => line.startsWith("> ")).map((line) => line.slice(2)).join("\n");
  return { id: item.id, quote, note: at >= 0 ? item.text.slice(at + NOTE.length) : "" };
}

export const quotesOf = (composer: PluginComposer | undefined): Quote[] =>
  composer?.attachments.filter((a) => a.sourceId === quoteSource.id).map((a) => readQuote(a.item)) ?? [];

let count = 0;
/** 방금 붙인 인용. 그 말 칸이 포커스를 가져간다. */
let justAdded: string | null = null;

export function addQuote(composer: PluginComposer, quote: string) {
  const id = `quote-${Date.now()}-${++count}`;
  justAdded = id;
  composer.addAttachment({ sourceId: quoteSource.id, item: itemOf({ id, quote, note: "" }) });
}

/** 첨부는 고칠 수 없어 뺐다가 다시 붙인다. 보낼 때 순서가 그대로이게 그 뒤의 것도 다시 붙인다. */
function setNote(composer: PluginComposer, quotes: readonly Quote[], id: string, note: string) {
  const at = quotes.findIndex((q) => q.id === id);
  if (at < 0) return;
  const rest = quotes.slice(at);
  for (const q of rest) composer.removeAttachment({ sourceId: quoteSource.id, itemId: q.id });
  for (const q of rest) composer.addAttachment({ sourceId: quoteSource.id, item: itemOf(q.id === id ? { ...q, note } : q) });
}

function QuoteRow({ theme, compact, value, onNote, onRemove, onDone }: { theme: PluginTheme; compact: boolean; value: Quote; onNote(note: string): void; onRemove(): void; onDone(): void }) {
  const input = useRef<TextInput>(null);
  const [text, setText] = useState(value.note);
  const [open, setOpen] = useState(false);
  useEffect(() => setText(value.note), [value.note]);
  useEffect(() => {
    if (justAdded !== value.id) return;
    justAdded = null;
    const focus = () => input.current?.focus();
    focus();
    // 포커스가 없던 칸이면 Paseo 가 그 칸을 고르면서 작성창에 다시 포커스를 준다.
    const timers = [60, 200].map((ms) => setTimeout(focus, ms));
    return () => timers.forEach(clearTimeout);
  }, [value.id]);
  const commit = () => {
    if (text.trim() !== value.note) onNote(text.trim());
  };
  // 쓰는 중에 답할 판이 펴지거나 화면을 떠나면 onBlur 가 오지 않으므로 사라질 때도 남긴다.
  const last = useRef(commit);
  last.current = commit;
  useEffect(() => () => last.current(), []);
  const size = controlHeight(compact, "sm");
  return (
    <View style={{ gap: SPACE[1.5] }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE[2] }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={open ? "인용한 글 줄여 보기" : "인용한 글 모두 보기"}
          onPress={() => setOpen(!open)}
          style={{ flex: 1, minWidth: 0, paddingLeft: SPACE[3], paddingVertical: SPACE[0.5], borderLeftWidth: 3, borderLeftColor: theme.colors.accent }}
        >
          <Text numberOfLines={open ? undefined : 2} style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body, lineHeight: Math.round(font(theme).body * 1.45) }}>
            {open ? value.quote : value.quote.replace(/\s+/g, " ")}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="인용 빼기"
          {...({ title: "인용 빼기" } as object)}
          onPress={onRemove}
          style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ width: size, height: size, alignItems: "center", justifyContent: "center", borderRadius: RADIUS.md, backgroundColor: hovered ? theme.colors.surface2 : "transparent" })}
        >
          <Icon name="X" size={16} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>
      <FieldInput
        ref={input}
        theme={theme}
        compact={compact}
        multiline
        value={text}
        placeholder="이 글에 대한 말"
        accessibilityLabel="이 글에 대한 말"
        onChangeText={setText}
        onBlur={commit}
        onKeyPress={(event) => {
          const e = event.nativeEvent as unknown as { key: string; shiftKey?: boolean; isComposing?: boolean };
          if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
          event.preventDefault();
          commit();
          onDone();
        }}
        style={{ minHeight: controlHeight(compact), paddingVertical: SPACE[1.5], lineHeight: 20, resize: "none" }}
      />
    </View>
  );
}

export function QuoteList({ theme, compact, composer, quotes }: { theme: PluginTheme; compact: boolean; composer: PluginComposer; quotes: readonly Quote[] }) {
  // dataSet 은 RN Web 전용 prop 이라 RN 타입에 없다(ask-place.ts 의 CSS 가 읽는다).
  const mark = { dataSet: { dbQuotes: "1" } } as object;
  return (
    <View testID="db-quotes" {...mark} style={{ minHeight: 0, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 16, backgroundColor: theme.colors.surface1, overflow: "hidden" }}>
      <ScrollView contentContainerStyle={{ gap: SPACE[3], paddingHorizontal: SPACE[4], paddingVertical: SPACE[3] }}>
        {quotes.map((q) => (
          <QuoteRow
            key={q.id}
            theme={theme}
            compact={compact}
            value={q}
            onNote={(note) => setNote(composer, quotes, q.id, note)}
            onRemove={() => {
              composer.removeAttachment({ sourceId: quoteSource.id, itemId: q.id });
              reportUse("dispatch-board", "quote-remove");
            }}
            onDone={() => void composer.focus()}
          />
        ))}
      </ScrollView>
    </View>
  );
}
