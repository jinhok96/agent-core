import { type PluginClientContext, type PluginComposerPillItemProps, type PluginComposerPillPopoverProps, useRpc, useSubscription } from "@getpaseo/plugin/client";
import { ComposerPill, Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Platform, Text, View } from "react-native";
import { answer, say, stop, watchBot, type BotState, type Talk } from "../shared/contracts";
import { ghostSvg } from "../shared/look";
import { Chip, moodOf, statusOf } from "./screen";

/*
 * 휴대폰 앱의 유령. 앱 전체 위에 띄울 자리가 없어 작성창 위 알약으로 두고, 누르면 데스크톱의 말풍선 대신 시트를 연다.
 */

function useBot() {
  const [state, setState] = useState<BotState | null>(null);
  useSubscription(watchBot, {}, (event) => event.type === "state" && setState(event.state));
  return state;
}

function useGhost(state: BotState | null) {
  const mood = moodOf(state);
  return useMemo(() => ({ svg: ghostSvg(mood) }), [mood]);
}

/** 봇이 하는 일은 세션 수에 들지 않으므로 먼저 본다. */
const nowOf = (state: BotState | null) => (state?.talk?.pending ? "여쭤볼 게 있어요." : state?.talk?.running ? "부탁하신 일을 하고 있어요." : statusOf(state));

function GhostPill({ openPopover }: PluginComposerPillItemProps) {
  const state = useBot();
  const icon = useGhost(state);
  const label = state?.talk?.pending ? "몽실이가 물어봐요" : state?.talk?.running ? "몽실이가 하는 중" : "몽실이";
  return <ComposerPill icon={icon} label={label} title={`몽실이. ${nowOf(state)}`} onPress={() => openPopover(TalkSheet)} />;
}

type Look = Pick<PluginComposerPillPopoverProps, "theme"> & { compact: boolean };

function TalkSheet({ theme, layout, navigation, openScreen }: PluginComposerPillPopoverProps) {
  const state = useBot();
  const ghost = useGhost(state);
  const [draft, setDraft] = useState("");
  const tell = useRpc(say);
  const halt = useRpc(stop);
  const quit = useMutation({ mutationFn: () => halt({}) });
  const send = useMutation({ mutationFn: (text: string) => tell({ text }), onMutate: () => quit.reset(), onSuccess: () => setDraft("") });
  const { colors, fontSize } = theme;
  const look = { theme, compact: layout.compact };
  const text = { color: colors.foreground, fontSize: fontSize?.base ?? 14 };
  const small = { color: colors.foregroundMuted, fontSize: fontSize?.sm ?? 13 };
  const talk = state?.talk;
  const waiting = state?.waiting[0];
  const submit = () => draft.trim() && !send.isPending && send.mutate(draft.trim());
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      {/* 시트가 알약을 덮으므로 유령은 시트 위쪽에 고정하고 대화만 스크롤한다. */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingBottom: 4 }}>
        <Icon icon={ghost} size={72} color={colors.foreground} />
        <Text style={{ ...text, flex: 1 }}>{nowOf(state)}</Text>
      </View>
      <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 8, gap: 10 }}>
        {state && !talk ? <Text style={small}>세션 찾기, 끝난 것 정리하기, 루틴 다시 돌리기처럼 파세오에서 할 일을 말씀해 주세요.</Text> : null}
        {/* 앞 말의 답이 나온 뒤 줄 세운 말을 하는 중이다. */}
        {talk?.running && talk.reply ? <Text style={text}>{talk.reply}</Text> : null}
        {talk?.ask ? (
          <View style={{ alignSelf: "flex-end", maxWidth: "85%", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, backgroundColor: colors.surface2 }}>
            <Text style={text}>{talk.ask}</Text>
          </View>
        ) : null}
        {talk?.steps.slice(-4).map((step, i) => (
          <Text key={`${i}-${step.text}`} style={small}>{`· ${step.text}`}</Text>
        ))}
        {talk?.pending ? (
          <Pending key={talk.pending.requestId} {...look} pending={talk.pending} />
        ) : talk?.running ? (
          talk.steps.length ? null : <Text style={small}>네, 잠시만요!</Text>
        ) : talk?.reply ? (
          <Text selectable style={text}>{talk.reply}</Text>
        ) : null}
      </ScrollView>
      <View style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12, gap: 8 }}>
        {send.error || quit.error ? <Text style={{ ...small, color: colors.statusDanger }}>힝, 말을 전하지 못했어요. 다시 눌러 주세요.</Text> : null}
        <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
          <TextInput
            value={draft}
            onChangeText={setDraft}
            multiline
            placeholder="무엇이든 부탁해 주세요"
            placeholderTextColor={colors.foregroundMuted}
            accessibilityLabel="봇에게 할 말"
            style={{ flex: 1, minHeight: 40, maxHeight: 120, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, backgroundColor: colors.surface2, color: colors.foreground, fontSize: 16 }}
          />
          <Chip {...look} label={send.isPending ? "보내는 중" : "보내기"} selected onPress={submit} />
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {talk?.running ? <Chip {...look} label="멈춰" onPress={() => quit.mutate()} /> : null}
          {waiting && navigation ? <Chip {...look} label="기다리는 세션 보기" onPress={() => navigation.openAgent({ agentId: waiting.agentId })} /> : null}
          <Chip {...look} label="대화와 기억" onPress={() => openScreen({ screenId: "bot" })} />
        </View>
      </View>
    </View>
  );
}

function Pending({ theme, compact, pending: { requestId, kind, questions } }: Look & { pending: NonNullable<Talk["pending"]> }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const reply = useRpc(answer);
  const send = useMutation({ mutationFn: (answers: Record<string, string> | null) => reply({ requestId, answers }) });
  const { colors, fontSize } = theme;
  const look = { theme, compact };
  const text = { color: colors.foreground, fontSize: fontSize?.base ?? 14 };
  const small = { color: colors.foregroundMuted, fontSize: fontSize?.sm ?? 13 };
  const give = (answers: Record<string, string> | null) => !send.isPending && !send.isSuccess && send.mutate(answers);
  const row = { flexDirection: "row", flexWrap: "wrap", gap: 6 } as const;
  const failed = send.error ? <Text style={{ ...small, color: colors.statusDanger }}>힝, 답을 전하지 못했어요. 다시 눌러 주세요.</Text> : null;
  if (kind === "permission")
    return (
      <View style={{ gap: 10 }}>
        <Text style={text}>{questions[0]?.text ?? ""}</Text>
        {failed}
        <View style={row}>
          <Chip {...look} label="응, 해도 돼" selected onPress={() => give({})} />
          <Chip {...look} label="아니, 하지 마" onPress={() => give(null)} />
        </View>
      </View>
    );
  // 하나만 고르는 질문 하나면 누르는 대로 답한다. 여럿이면 다 고른 뒤 보낸다.
  const instant = questions.length === 1 && !questions[0].multi;
  const ready = questions.every((q) => picked[q.text]?.length);
  const pick = (q: (typeof questions)[number], label: string) => {
    if (instant) return give({ [q.text]: label });
    setPicked((now) => {
      const had = now[q.text] ?? [];
      return { ...now, [q.text]: !q.multi ? [label] : had.includes(label) ? had.filter((one) => one !== label) : [...had, label] };
    });
  };
  return (
    <View style={{ gap: 10 }}>
      {questions.map((q) => (
        <View key={q.text} style={{ gap: 8 }}>
          <Text style={text}>{q.text}</Text>
          {q.options.map((option) => (
            <View key={option.label} style={{ gap: 2, alignItems: "flex-start" }}>
              <Chip {...look} label={option.label} selected={picked[q.text]?.includes(option.label) ?? false} onPress={() => pick(q, option.label)} />
              {option.description ? <Text style={small}>{option.description}</Text> : null}
            </View>
          ))}
        </View>
      ))}
      {failed}
      <View style={row}>
        {!instant && ready ? <Chip {...look} label="이렇게 해 줘" selected onPress={() => give(Object.fromEntries(questions.map((q) => [q.text, picked[q.text].join(", ")])))} /> : null}
        <Chip {...look} label="안 고를래" onPress={() => give(null)} />
      </View>
    </View>
  );
}

/** 웹과 데스크톱에는 떠다니는 유령이 있으므로 휴대폰 앱에만 둔다. */
export function registerPill(client: PluginClientContext) {
  if (Platform.OS !== "web") client.addComposerPillItem({ id: "ghost", title: "몽실이", Component: GhostPill });
}
