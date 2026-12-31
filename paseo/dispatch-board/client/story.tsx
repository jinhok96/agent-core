import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent, useRpc, type PluginComposerPillItemProps, type PluginComposerPillPopoverProps } from "@getpaseo/plugin/client";
import { ComposerPill, Markdown, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Linking, Pressable, Text, useWindowDimensions, View } from "react-native";
import { getStory, getStoryBody, getStoryGlance, isAnchor, type StoryItem, type StoryKind } from "../shared/story";
import { useAgentRefById } from "./agent-index";
import { controlHeight, font, Icon, RADIUS, SPACE, toneColor, WEIGHT, type Tone } from "./ui";
import { reportUse } from "./web";

/*
 * 지나온 일. 자리를 비운 사이 세션이 한 일을 물어보지 않고 본다. 「진척 보고해」「끝났어?」「이번 세션에서 한 거 보고해줘」 를
 * 되풀이해 물었다(2026-12-24~26). 새것부터 보이고, 답변과 하위 세션 보고는 눌러서 그 자리에서 다 읽는다.
 */

const STORY_KEY = ["story"];
/** 이만큼 지나고 한 일이 이만큼 쌓여야 알약이 뜬다. 바로 앞의 일은 대화에 보인다. */
const QUIET_MS = 20 * 60_000;
const ENOUGH = 2;
/** 한 번에 그리는 줄 수. 며칠 돈 분배 세션은 수백 줄이다. */
const PAGE = 80;

const LOOK: Record<StoryKind, { icon: string; tone: Tone; label: string }> = {
  me: { icon: "User", tone: "accent", label: "내 말" },
  told: { icon: "CornerDownRight", tone: "accent", label: "상위 세션의 지시" },
  commit: { icon: "GitCommitHorizontal", tone: "success", label: "커밋" },
  pr: { icon: "GitPullRequest", tone: "success", label: "PR" },
  issue: { icon: "SquareKanban", tone: "success", label: "이슈" },
  child: { icon: "GitFork", tone: "muted", label: "하위 세션 시작" },
  report: { icon: "Inbox", tone: "muted", label: "보고 받음" },
  done: { icon: "MessageSquareText", tone: "muted", label: "답변" },
  step: { icon: "Dot", tone: "muted", label: "일하는 중에 한 말" },
};

const clock = (at: number) => new Date(at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
const dayOf = (at: number) => new Date(at).toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "short" });

export function spanText(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes}분`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours}시간 ${minutes % 60}분` : `${hours}시간`;
  return `${Math.floor(hours / 24)}일 ${hours % 24}시간`;
}

/** 세션이 멈추거나 1분쯤 나아갈 때마다 다시 읽는다(서버는 늘어난 만큼만 읽는다). */
export function useStamp(agentId: string | null | undefined) {
  // 사이드바에서는 id 로 찾으면 못 찾아 목록에서 ref 를 얻는다(session.tsx useSession).
  const ref = useAgentRefById(agentId);
  return useAgent(ref ?? "", (a) => `${a.status}:${Math.floor(Date.parse(String(a.lastActivityAt ?? 0)) / 60_000)}`) ?? "";
}

function StoryRow({ theme, compact, agentId, item }: { theme: PluginTheme; compact: boolean; agentId: string; item: StoryItem }) {
  const look = LOOK[item.kind];
  const read = useRpc(getStoryBody);
  const [open, setOpen] = useState(false);
  const { data } = useQuery({ queryKey: [...STORY_KEY, "body", agentId, item.id, item.at], queryFn: () => read({ agentId, id: item.id }), enabled: open, staleTime: Infinity });
  const press = item.kind === "pr" && item.from ? () => void Linking.openURL(item.from as string) : item.more ? () => setOpen(!open) : undefined;
  const quiet = item.kind === "step";
  const mine = isAnchor(item.kind);
  const size = font(theme);
  return (
    <View>
      <Pressable
        accessibilityRole={press ? "button" : undefined}
        accessibilityState={item.more ? { expanded: open } : undefined}
        accessibilityLabel={`${clock(item.at)} ${look.label}: ${item.text}`}
        {...({ title: look.label } as object)}
        disabled={!press}
        onPress={press}
        style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
          flexDirection: "row",
          alignItems: "flex-start",
          gap: SPACE[2],
          minHeight: compact ? 44 : 28,
          paddingHorizontal: SPACE[2],
          paddingVertical: compact ? 10 : 5,
          borderRadius: RADIUS.md,
          backgroundColor: press && hovered ? theme.colors.surface2 : "transparent",
        })}
      >
        <Text style={{ width: 36, color: theme.colors.foregroundMuted, fontSize: size.meta, lineHeight: 18, fontVariant: ["tabular-nums"] }}>{clock(item.at)}</Text>
        <View style={{ height: 18, justifyContent: "center" }}>
          <Icon name={look.icon} size={14} color={toneColor(theme, look.tone)} />
        </View>
        <Text
          numberOfLines={open ? undefined : 3}
          style={{ flex: 1, minWidth: 0, color: quiet ? theme.colors.foregroundMuted : theme.colors.foreground, fontSize: size.body, lineHeight: 18, fontWeight: mine ? WEIGHT.medium : undefined }}
        >
          {item.kind === "report" && item.from ? <Text style={{ color: theme.colors.foregroundMuted }}>{open ? item.from : `${item.from} · `}</Text> : null}
          {item.kind === "child" ? <Text style={{ color: theme.colors.foregroundMuted }}>하위 세션 시작 · </Text> : null}
          {/* 펼치면 첫 줄은 아래 전문에 있다. */}
          {!open ? item.text : item.kind === "report" && item.from ? null : <Text style={{ color: theme.colors.foregroundMuted }}>{look.label}</Text>}
        </Text>
        {item.more ? (
          <View style={{ height: 18, justifyContent: "center" }}>
            <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={theme.colors.foregroundMuted} />
          </View>
        ) : press ? (
          <View style={{ height: 18, justifyContent: "center" }}>
            <Icon name="ExternalLink" size={14} color={theme.colors.foregroundMuted} />
          </View>
        ) : null}
      </Pressable>
      {open && data ? (
        <View style={{ marginLeft: SPACE[2], marginBottom: SPACE[2], paddingLeft: SPACE[3], paddingRight: SPACE[2], borderLeftWidth: 2, borderLeftColor: theme.colors.border }}>
          <Markdown>{data.body}</Markdown>
        </View>
      ) : null}
    </View>
  );
}

function Quiet({ theme, compact, label, onPress }: { theme: PluginTheme; compact: boolean; label: string; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ height: controlHeight(compact), justifyContent: "center", paddingHorizontal: SPACE[2], borderRadius: RADIUS.md, backgroundColor: hovered ? theme.colors.surface2 : "transparent" })}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{label}</Text>
    </Pressable>
  );
}

export function StoryPopover({ theme, layout, agentId }: Pick<PluginComposerPillPopoverProps, "theme" | "layout" | "agentId">) {
  const { compact } = layout;
  const read = useRpc(getStory);
  const stamp = useStamp(agentId);
  const [all, setAll] = useState(false);
  const [steps, setSteps] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const { data } = useQuery({
    queryKey: [...STORY_KEY, agentId, all, stamp],
    queryFn: () => read({ agentId: agentId as string, all }),
    enabled: Boolean(agentId),
    placeholderData: (old) => old,
  });
  useEffect(() => reportUse("dispatch-board", "story-open"), []);
  if (!agentId || !data) return null;
  const items = data.items;
  const anchor = items.findLast((item) => isAnchor(item.kind));
  const count = (...kinds: StoryKind[]) => items.filter((item) => kinds.includes(item.kind)).length;
  const hidden = count("step");
  const rows = items.filter((item) => steps || item.kind !== "step").reverse();
  const shown = rows.slice(0, limit);
  const summary = [
    ["커밋", count("commit")],
    ["PR", count("pr")],
    ["보고 받음", count("report")],
    ["답변", count("done")],
  ].flatMap(([name, n]) => (n ? [`${name} ${n}`] : []));
  const title = all ? "세션 처음부터" : anchor ? `마지막으로 ${anchor.kind === "me" ? "말한" : "지시받은"} 뒤 ${spanText(Date.now() - anchor.at)}` : "지나온 일";
  return (
    <View style={{ minHeight: 0, flexShrink: 1 }}>
      <View style={{ paddingHorizontal: compact ? SPACE[4] : SPACE[3], paddingTop: SPACE[3], paddingBottom: SPACE[2], gap: 2, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
        <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: WEIGHT.medium }}>{title}</Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{summary.join(" · ") || "아직 한 일이 없습니다"}</Text>
      </View>
      <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ padding: compact ? SPACE[2] : SPACE[1] }}>
        {hidden > 0 ? <Quiet theme={theme} compact={compact} label={steps ? "중간에 한 말 숨기기" : `중간에 한 말 ${hidden}개도 보기`} onPress={() => setSteps(!steps)} /> : null}
        {shown.map((item, i) => {
          const day = dayOf(item.at);
          const heading = i === 0 ? day !== dayOf(Date.now()) : day !== dayOf(shown[i - 1].at);
          return (
            <View key={item.id}>
              {heading ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, fontWeight: WEIGHT.medium, paddingHorizontal: SPACE[2], paddingTop: SPACE[2], paddingBottom: SPACE[1] }}>{day}</Text> : null}
              <StoryRow theme={theme} compact={compact} agentId={agentId} item={item} />
            </View>
          );
        })}
        {rows.length > shown.length ? <Quiet theme={theme} compact={compact} label={`${rows.length - shown.length}개 더 보기`} onPress={() => setLimit(limit + PAGE)} /> : data.earlier ? <Quiet theme={theme} compact={compact} label="그 앞의 일도 보기" onPress={() => setAll(true)} /> : null}
      </ScrollView>
    </View>
  );
}

export function useStoryGlance(agentId: string | null | undefined) {
  const read = useRpc(getStoryGlance);
  const stamp = useStamp(agentId);
  return useQuery({ queryKey: [...STORY_KEY, "glance", agentId, stamp], queryFn: () => read({ agentId: agentId as string }), enabled: Boolean(agentId && stamp), staleTime: Infinity, placeholderData: (old, query) => (query?.queryKey[2] === agentId ? old : undefined) }).data;
}

/** 자리를 비운 사이 쌓인 일의 수. 알릴 만큼이 아니면 0. */
export function useStoryCount(agentId: string | null | undefined): number {
  const glance = useStoryGlance(agentId);
  return !glance?.since || glance.count < ENOUGH || Date.now() - glance.since < QUIET_MS ? 0 : glance.count;
}

export function StoryPill({ agentId, openPopover }: PluginComposerPillItemProps) {
  const count = useStoryCount(agentId);
  const slim = useWindowDimensions().width < 480;
  if (!count) return null;
  return <ComposerPill icon="History" label={`${slim ? "한 일" : "그사이 한 일"} ${count}`} onPress={() => openPopover(StoryPopover)} />;
}
