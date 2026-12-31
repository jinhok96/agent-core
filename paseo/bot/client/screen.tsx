import { type PluginScreenProps, useRpc, useSubscription } from "@getpaseo/plugin/client";
import { AgentChat, Icon } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { forget, listMemories, say, watchBot, type BotState, type Memory } from "../shared/contracts";
import { ghostSvg, type Mood } from "../shared/look";

const MEMORIES = ["bot", "memories"];

export const moodOf = (state: BotState | null): Mood =>
  !state ? "idle" : state.talk?.pending || state.waiting.length ? "turn" : state.talk?.running ? "op" : (state.usage?.pct ?? 0) >= 90 ? "tired" : state.running ? "busy" : "idle";

export function statusOf(state: BotState | null) {
  if (!state) return "눈을 비비고 있어요…";
  if (state.waiting.length) return `「${state.waiting[0].title}」${state.waiting.length > 1 ? ` 말고도 ${state.waiting.length - 1}개` : ""} 세션이 답을 기다리고 있어요.`;
  if (state.running) return `세션 ${state.running}개가 열심히 일하고 있어요.`;
  return "지금은 조용해요. 무엇이든 부탁해 주세요.";
}

/** 봇과의 대화 전체와 봇이 적어 둔 기억. 휴대폰 앱에서는 작성창 위 알약의 시트에서도 연다. */
export function BotScreen({ theme, layout, params, navigation }: PluginScreenProps) {
  const [state, setState] = useState<BotState | null>(null);
  const [tab, setTab] = useState<"talk" | "memory">("talk");
  useSubscription(watchBot, {}, (event) => event.type === "state" && setState(event.state));
  // 유령이 세션을 열 길을 아직 받지 못했을 때 이 화면을 거쳐 연다.
  useEffect(() => {
    if (params.open) navigation?.openAgent({ agentId: params.open });
  }, [params.open, navigation]);
  const mood = moodOf(state);
  const ghost = useMemo(() => ({ svg: ghostSvg(mood) }), [mood]);
  const { colors, fontSize } = theme;
  const waiting = state?.waiting[0];
  const tabs = [
    ["talk", "대화"],
    ["memory", "기억"],
  ] as const;
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: layout.compact ? 16 : 24, paddingVertical: 12 }}>
        <Icon icon={ghost} size={56} color={colors.foreground} />
        <View style={{ flex: 1, minWidth: 0, gap: 8 }}>
          <Text style={{ color: colors.foreground, fontSize: fontSize?.base ?? 14 }}>{statusOf(state)}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {tabs.map(([key, label]) => (
              <Chip key={key} theme={theme} compact={layout.compact} label={label} selected={tab === key} onPress={() => setTab(key)} />
            ))}
            {waiting && navigation ? <Chip theme={theme} compact={layout.compact} label="기다리는 세션 보기" onPress={() => navigation.openAgent({ agentId: waiting.agentId })} /> : null}
          </View>
        </View>
      </View>
      {tab === "memory" ? <Memories theme={theme} compact={layout.compact} /> : state?.headId ? <AgentChat agentId={state.headId} composer={{ controls: "none", placeholder: "무엇이든 부탁해 주세요" }} /> : <FirstWords theme={theme} compact={layout.compact} waking={state?.talk?.running ?? false} reply={state?.talk?.reply ?? ""} />}
    </View>
  );
}

type Look = Pick<PluginScreenProps, "theme"> & { compact: boolean };

export function Chip({ theme, compact, label, selected = false, onPress }: Look & { label: string; selected?: boolean; onPress(): void }) {
  const { colors, fontSize } = theme;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => ({ minHeight: compact ? 40 : 30, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, backgroundColor: selected ? colors.foreground : colors.surface2, opacity: pressed ? 0.7 : 1 })}
    >
      <Text style={{ color: selected ? colors.surface0 : colors.foreground, fontSize: fontSize?.sm ?? 13 }}>{label}</Text>
    </Pressable>
  );
}

/** 아직 봇에게 말을 건 적이 없을 때. 첫 말을 하면 머리가 생기고 대화창으로 바뀐다. */
function FirstWords({ theme, compact, waking, reply }: Look & { waking: boolean; reply: string }) {
  const [text, setText] = useState("");
  const tell = useRpc(say);
  const first = useMutation({ mutationFn: () => tell({ text }) });
  const busy = first.isPending || waking;
  const { colors, fontSize } = theme;
  return (
    <View style={{ paddingHorizontal: compact ? 16 : 24, gap: 10, maxWidth: 640, width: "100%" }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: fontSize?.base ?? 14 }}>세션 찾기, 끝난 것 정리하기, 루틴 다시 돌리기처럼 파세오에서 할 일을 말씀해 주세요.</Text>
      <TextInput
        value={text}
        onChangeText={setText}
        multiline
        placeholder="끝난 세션 정리해 줘"
        placeholderTextColor={colors.foregroundMuted}
        accessibilityLabel="봇에게 할 말"
        style={{ minHeight: 72, padding: 12, borderRadius: 8, backgroundColor: colors.surface2, color: colors.foreground, fontSize: compact ? 16 : (fontSize?.base ?? 14), textAlignVertical: "top" }}
      />
      {first.error || (reply && !busy) ? <Text style={{ color: colors.statusDanger, fontSize: fontSize?.sm ?? 13 }}>{first.error ? "힝, 말을 전하지 못했어요. 다시 눌러 주세요." : reply}</Text> : null}
      <View style={{ flexDirection: "row" }}>
        <Chip theme={theme} compact={compact} label={busy ? "깨우는 중이에요…" : "보내기"} selected onPress={() => text.trim() && !busy && first.mutate()} />
      </View>
    </View>
  );
}

function Memories({ theme, compact }: Look) {
  const client = useQueryClient();
  const list = useRpc(listMemories);
  const drop = useRpc(forget);
  const { data, error } = useQuery({ queryKey: MEMORIES, queryFn: () => list({}), refetchOnMount: "always" });
  const remove = useMutation({ mutationFn: (id: number) => drop({ id }), onSuccess: (next) => client.setQueryData(MEMORIES, next) });
  const { colors, fontSize } = theme;
  const small = { color: colors.foregroundMuted, fontSize: fontSize?.sm ?? 13 };
  const note = error ? "힝, 기억을 불러오지 못했어요." : !data ? "떠올리는 중이에요…" : data.items.length ? "나중에 물어보실 것 같아 적어 둔 것들이에요. 봇만 봐요." : "아직 적어 둔 것이 없어요. 「이거 기억해 줘」라고 말씀해 주세요.";
  const row = (item: Memory) => (
    <View key={item.id} style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 10, borderTopWidth: 1, borderTopColor: colors.border }}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text selectable style={{ color: colors.foreground, fontSize: fontSize?.base ?? 14 }}>{item.text}</Text>
        <Text style={small}>{new Date(item.at).toLocaleDateString("ko-KR", { month: "long", day: "numeric" })}</Text>
      </View>
      <Chip theme={theme} compact={compact} label="잊어 줘" onPress={() => remove.mutate(item.id)} />
    </View>
  );
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: compact ? 16 : 24, paddingBottom: 24, maxWidth: 760, width: "100%" }}>
      <Text style={{ ...small, paddingBottom: 12 }}>{note}</Text>
      {data?.items.map(row)}
    </ScrollView>
  );
}
