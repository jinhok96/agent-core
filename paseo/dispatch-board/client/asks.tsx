import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent, useRpc, type PluginComposerPillItemProps, type PluginComposerPillPopoverProps } from "@getpaseo/plugin/client";
import { ComposerPill, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import { finishAsks, isLeft, listAsks, markAsk, type AskItem, type AskState } from "../shared/asks";
import { useFileChanges } from "./data";
import { Button, controlHeight, font, Icon, RADIUS, SPACE, stripTicks, toneColor, useAgo, WEIGHT, type Tone } from "./ui";
import { reportUse } from "./web";

/*
 * 부탁 목록. 이 세션에 부탁한 일이 끝났는지 작성창 위 알약에서 바로 보고, 남은 것은 한 번 눌러 마저 시킨다.
 * 목록은 턴이 도는 중과 끝날 때 서버(server/asks.ts)가 적는다. 틀리게 적힌 것은 앞 동그라미를 눌러 고친다.
 */

const ASKS_KEY = ["asks"];
/** 끝난 것은 최근 몇 개만 펼쳐 둔다. */
const CLOSED_SHOWN = 4;

const LOOK: Record<AskState, { icon: string; tone: Tone; label: string }> = {
  ask: { icon: "MessageCircleQuestion", tone: "warning", label: "내 답 필요" },
  open: { icon: "Circle", tone: "muted", label: "남음" },
  missing: { icon: "CircleHelp", tone: "warning", label: "답변에 언급 없음" },
  done: { icon: "CircleCheck", tone: "success", label: "끝" },
  drop: { icon: "CircleSlash", tone: "muted", label: "안 함" },
};
const isActive = (item: AskItem) => isLeft(item) || item.state === "ask";

/** 보낸 뒤 이만큼은 세션이 돌지 않아도 시킨 것으로 본다(다음 턴이 시작되기를 기다리는 동안). */
const ASKED_MS = 60_000;
/** 턴이 끝난 뒤 서버가 판정해 적을 때까지(보통 10초 안팎) 이만큼은 도는 중으로 본다. 그 사이 「남은 부탁」으로 뒤집혀 보이지 않게. */
const SETTLE_MS = 60_000;

/** 도는 중이거나 막 끝나 판정을 기다리는 중. */
function useUnsettled(running: boolean) {
  const [unsettled, setUnsettled] = useState(running);
  useEffect(() => {
    if (running) return setUnsettled(true);
    const timer = setTimeout(() => setUnsettled(false), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [running]);
  return running || unsettled;
}

/** 남은 것과 내 답을 기다리는 것은 할 일이 달라 따로 센다. */
const countText = (left: number, ask: number) => [left > 0 ? `남은 부탁 ${left}` : null, ask > 0 ? `내 답 ${ask}` : null].filter(Boolean).join(" · ");

/** 남은 부탁을 마저 시키기. waiting 은 이미 시켜 결과를 기다리는 것이다. */
function useFinish(agentId: string | null | undefined, items: readonly AskItem[]) {
  const send = useRpc(finishAsks);
  const client = useQueryClient();
  const toast = useToast();
  const running = useAgent(agentId ?? "", (a) => a.status === "running") ?? false;
  const unsettled = useUnsettled(running);
  const left = items.filter(isLeft);
  const [now, setNow] = useState(Date.now);
  const isAsked = (item: AskItem) => Boolean((item.doing && unsettled) || (item.asked && (running || now - Date.parse(item.asked) < ASKED_MS)));
  const waiting = left.filter(isAsked);
  const ready = left.filter((item) => !isAsked(item));
  const last = Math.max(0, ...waiting.map((item) => (item.asked ? Date.parse(item.asked) : 0)));
  useEffect(() => {
    if (!last || running) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, last + ASKED_MS - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [last, running]);
  const finish = async () => {
    const ids = ready.map((item) => item.id);
    const key = [...ASKS_KEY, agentId];
    const mark = (asked: string | undefined) => client.setQueryData<AskItem[]>(key, (old) => old?.map((item) => (ids.includes(item.id) ? { ...item, asked } : item)));
    mark(new Date().toISOString());
    setNow(Date.now());
    try {
      await send({ agentId: agentId as string, ids });
      toast.show("남은 부탁을 세션에 보냈습니다");
    } catch (error) {
      mark(undefined);
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };
  return { left, ready, waiting, finish };
}

export function useAsks(agentId: string | null | undefined) {
  const list = useRpc(listAsks);
  useFileChanges("asks", ASKS_KEY);
  return useQuery({ queryKey: [...ASKS_KEY, agentId], queryFn: async () => (await list({ agentId: agentId as string })).items, enabled: Boolean(agentId) }).data;
}

function AskRow({ theme, compact, item, onMark }: { theme: PluginTheme; compact: boolean; item: AskItem; onMark(state: AskState): void }) {
  const look = LOOK[item.state];
  const ago = useAgo(item.changedAt);
  const active = isActive(item);
  const size = compact ? 44 : 28;
  const [hot, setHot] = useState(false);
  return (
    <View
      onPointerEnter={() => setHot(true)}
      onPointerLeave={() => setHot(false)}
      style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE[1], paddingRight: SPACE[1], borderRadius: RADIUS.md, backgroundColor: hot ? theme.colors.surface2 : "transparent" }}
    >
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: !active }}
        accessibilityLabel={`${item.text}, ${look.label}. 누르면 ${active ? "끝난 것으로" : "남은 것으로"} 바꿉니다`}
        {...({ title: active ? "끝난 것으로" : "남은 것으로" } as object)}
        onPress={() => onMark(active ? "done" : "open")}
        style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}
      >
        <Icon name={hot && active ? "CircleCheck" : look.icon} size={16} color={hot && active ? theme.colors.foregroundMuted : toneColor(theme, look.tone)} />
      </Pressable>
      <View style={{ flex: 1, minWidth: 0, gap: SPACE[0.5], paddingVertical: compact ? SPACE[3] : 5 }}>
        <Text style={{ color: active ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: font(theme).body, lineHeight: 18 }}>{item.text}</Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, lineHeight: 16 }}>
          {item.state === "open" || item.state === "done" ? null : <Text style={{ color: toneColor(theme, look.tone) }}>{`${look.label} · `}</Text>}
          {[stripTicks(item.note), ago].filter(Boolean).join(" · ")}
        </Text>
      </View>
      {active ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${item.text} 안 하기로`}
          {...({ title: "안 하기로" } as object)}
          onPress={() => onMark("drop")}
          style={{ width: size, height: size, alignItems: "center", justifyContent: "center", opacity: hot || compact ? 1 : 0 }}
        >
          <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function AsksPopover({ theme, layout, close, agentId }: PluginComposerPillPopoverProps) {
  const { compact } = layout;
  const items = useAsks(agentId) ?? [];
  const client = useQueryClient();
  const toast = useToast();
  const mark = useRpc(markAsk);
  const { left, ready, waiting, finish } = useFinish(agentId, items);
  const [all, setAll] = useState(false);
  const fail = (error: unknown) => toast.error(error instanceof Error ? error.message : String(error));
  if (!agentId) return null;
  const asks = items.filter((item) => item.state === "ask");
  const active = [...asks, ...left];
  const closed = items.filter((item) => !isActive(item)).sort((a, b) => b.changedAt.localeCompare(a.changedAt));
  const shown = all ? closed : closed.slice(0, CLOSED_SHOWN);
  const row = (item: AskItem) => (
    <AskRow
      key={item.id}
      theme={theme}
      compact={compact}
      item={item}
      onMark={(state) => {
        reportUse("dispatch-board", "asks-mark");
        const key = [...ASKS_KEY, agentId];
        // 누르는 즉시 바꿔 보이고 저장은 뒤에서 한다.
        client.setQueryData<AskItem[]>(key, (old) => old?.map((one) => (one.id === item.id ? { ...one, state, changedAt: new Date().toISOString() } : one)));
        mark({ agentId, id: item.id, state }).then(
          (next) => client.setQueryData(key, next.items),
          (error: unknown) => {
            fail(error);
            void client.invalidateQueries({ queryKey: key });
          },
        );
      }}
    />
  );
  const heading = (text: string) => <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, fontWeight: WEIGHT.medium, paddingHorizontal: SPACE[2], paddingTop: SPACE[2], paddingBottom: SPACE[1] }}>{text}</Text>;
  return (
    <View style={{ minHeight: 0, flexShrink: 1 }}>
      <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ padding: compact ? SPACE[3] : SPACE[1] }}>
        {active.length > 0 ? heading(countText(left.length, asks.length)) : null}
        {active.map(row)}
        {closed.length > 0 ? heading(`끝난 부탁 ${closed.length}`) : null}
        {shown.map(row)}
        {closed.length > shown.length ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setAll(true)}
            style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ height: controlHeight(compact), justifyContent: "center", paddingHorizontal: SPACE[2], borderRadius: RADIUS.md, backgroundColor: hovered ? theme.colors.surface2 : "transparent" })}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{`${closed.length - shown.length}개 더 보기`}</Text>
          </Pressable>
        ) : null}
      </ScrollView>
      {ready.length === 0 && waiting.length > 0 ? (
        <Text style={{ padding: SPACE[3], borderTopWidth: 1, borderTopColor: theme.colors.border, color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{`${waiting.length}개를 시켰습니다. 끝나는 대로 결과가 적힙니다`}</Text>
      ) : ready.length > 0 ? (
        <View style={{ alignItems: "flex-end", padding: SPACE[2], borderTopWidth: 1, borderTopColor: theme.colors.border }}>
          <Button
            theme={theme}
            compact={compact}
            variant="default"
            icon="Send"
            label={ready.length > 1 ? `남은 ${ready.length}개 마저 하기` : "마저 하기"}
            onPress={() => {
              reportUse("dispatch-board", "asks-finish");
              close();
              void finish();
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

/** 칸이 막 바뀐 뒤의 누름은 앞 세션을 두 번 누른 것일 수 있어 받지 않는다. */
const FRESH_MS = 600;

/** 「내 차례」 칸에서 「확인함」 을 누르기 전에 남은 부탁을 알린다. */
export function AsksLeft({ theme, compact, agentId, onSend }: { theme: PluginTheme; compact: boolean; agentId: string; onSend(): void }) {
  const { left, ready, finish } = useFinish(agentId, useAsks(agentId) ?? []);
  const born = useRef(Date.now());
  if (left.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
      <Icon name="ListChecks" size={16} color={theme.colors.statusWarning} />
      <Text numberOfLines={2} style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).meta, lineHeight: 16 }}>
        {`남은 부탁 ${left.length} · ${left.map((item) => item.text).join(", ")}`}
      </Text>
      {ready.length === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>시켰습니다</Text>
      ) : (
        <Button
          theme={theme}
          compact={compact}
          size="sm"
          variant="outline"
          label="마저 하기"
          accessibilityLabel={`남은 부탁 ${ready.length}개 마저 하기`}
          onPress={() => {
            if (Date.now() - born.current < FRESH_MS) return;
            reportUse("dispatch-board", "asks-finish-desk");
            onSend();
            void finish();
          }}
        />
      )}
    </View>
  );
}

export function AsksPill({ agentId, openPopover }: PluginComposerPillItemProps) {
  const items = useAsks(agentId) ?? [];
  const { ready, waiting } = useFinish(agentId, items);
  const slim = useWindowDimensions().width < 480;
  const label = [waiting.length > 0 ? `${waiting.length}개 시킴` : null, countText(ready.length, items.filter((item) => item.state === "ask").length)].filter(Boolean).join(" · ");
  // 남은 것이 없으면 숨긴다. 지난 부탁은 「메뉴」에서 연다.
  if (!label) return null;
  return (
    <ComposerPill
      icon="ListChecks"
      label={slim ? label.replace("남은 부탁", "남은") : label}
      onPress={() => {
        reportUse("dispatch-board", "asks-open");
        openPopover(AsksPopover);
      }}
    />
  );
}
