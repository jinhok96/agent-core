import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl } from "@getpaseo/plugin/client";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { Pressable, useWindowDimensions, View } from "react-native";
import { BOARD_COLUMNS } from "../shared/contracts";
import { usePrs } from "./data";
import { DetailBlock } from "./list-detail";
import { PrChips } from "./pr";
import { openCardEditor } from "./screens";
import { Icon, SPACE, StatusBadge, type Tone } from "./ui";
import { useBoard } from "./work-board";

/* 결정(미결정·진행·보류·제외·해결됨)을 다루는 화면이 함께 쓰는 조각. */

/** 결정을 기다리는 것(미결정)만 눈에 띄게 하고, 끝난 결정은 조용히 둔다. */
export const DECISION_TONE: Record<string, Tone> = { 미결정: "warning", 진행: "running", 보류: "muted", 제외: "muted", 해결됨: "success" };

/** 항목의 카드 칸·PR. 누르면 작업 보드에서 카드 내용 칸을 연다. */
export function CardLink({ theme, cardId }: { theme: PluginTheme; cardId: string | null }) {
  // 항목에 이은 카드는 오래전에 끝났을 수 있어 지난 카드까지 든 보드에서 찾는다.
  const card = useBoard(true).data?.cards.find((c) => c.id === cardId);
  const prs = usePrs(card?.prUrls);
  if (!cardId) return null;
  if (!card)
    return (
      <View style={{ flexDirection: "row" }}>
        <StatusBadge theme={theme} tone="muted" icon="SquareDashed" label="카드 없음(지워짐)" />
      </View>
    );
  const column = BOARD_COLUMNS.find((c) => c.id === card.column)?.title ?? card.column;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: SPACE[1.5] }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`카드 열기, ${column}`} onPress={() => openCardEditor(card.id)}>
        <StatusBadge theme={theme} tone={card.column === "done" ? "success" : "accent"} icon="SquareKanban" label={`카드 · ${column}`} />
      </Pressable>
      {prs.map((pr) => (
        <Pressable key={pr.url} accessibilityRole="link" accessibilityLabel="PR 열기" onPress={() => void openExternalUrl(pr.url)}>
          <PrChips pr={pr} theme={theme} />
        </Pressable>
      ))}
    </View>
  );
}

/** 「2026-W44부터 5주째」. 주차를 모두 늘어놓지 않는다. */
export function weekSpan(weeks: readonly string[]): string {
  const first = [...weeks].sort()[0];
  return first ? `${first}부터 ${weeks.length}주째` : "";
}

/** 결정별 묶음 순서. 손이 필요한 것부터 둔다. */
const DECISION_ORDER: Record<string, number> = { 미결정: 0, 진행: 1, 보류: 2, 해결됨: 3, 제외: 4 };

/** 결정별로 묶는다. 순서는 DECISION_ORDER, 묶음 안은 받은 순서 그대로. */
export function byDecision<T extends { decision: string }>(items: readonly T[]): [string, T[]][] {
  const map = new Map<string, T[]>();
  for (const item of items) map.set(item.decision, [...(map.get(item.decision) ?? []), item]);
  return [...map].sort(([a], [b]) => (DECISION_ORDER[a] ?? 9) - (DECISION_ORDER[b] ?? 9));
}

/** 계획 원문. 「진행」을 누르면 이 글로 카드를 만든다. */
export function PlanBlock({ theme, plan }: { theme: PluginTheme; plan: string }) {
  const { width } = useWindowDimensions();
  if (!plan) return null;
  // 좁은 화면에서 긴 파일 경로는 줄이 바뀌지 않아 오른쪽이 잘린다. 빗금 뒤에서 꺾이게 한다.
  const shown = width < 600 ? plan.replace(/`[^`\n]{30,}`/g, (code) => code.replace(/[A-Za-z]:\\/.test(code) ? /[\\/]/g : /\//g, "$&\u200b")) : plan;
  // 계획 안 제목(#)은 내용 칸 제목보다 크게 보이지 않게 굵은 줄로 바꾼다.
  return (
    <DetailBlock theme={theme} title="계획(진행하면 이 내용으로 카드를 만듭니다)">
      <Markdown>{shown.replace(/^#{1,6}\s+(.+)$/gm, "**$1**")}</Markdown>
    </DetailBlock>
  );
}

/** 줄 끝의 작은 표시(메모·코멘트·카드). 없으면 자리만 두고, 좁은 목록에서는 그 자리를 제목에 준다. */
export function RowMarks({ theme, note, card, tight }: { theme: PluginTheme; note: boolean; card: boolean; tight: boolean }) {
  if (tight && !note && !card) return null;
  return (
    <View style={{ ...(tight ? null : { width: 36 }), flexDirection: "row", justifyContent: "flex-end", gap: SPACE[1.5] }}>
      {note ? <Icon name="MessageSquareText" size={14} color={theme.colors.foregroundMuted} /> : null}
      {card ? <Icon name="SquareKanban" size={14} color={theme.colors.foregroundMuted} /> : null}
    </View>
  );
}
