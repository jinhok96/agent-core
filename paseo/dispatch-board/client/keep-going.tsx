import { useAgent, type PluginClientContext, type PluginComposerPillItemProps, type PluginComposerPillPopoverProps, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { z } from "zod";
import { formatResumeAt } from "../shared/contracts";
import { keepGoingOf } from "../shared/keep-going";
import { ResumeInPopover } from "./composer-menu";
import { font, Icon, SPACE } from "./ui";

function KeepGoingPopover({ agentId, theme, layout, close }: PluginComposerPillPopoverProps) {
  const until = useAgent(agentId, (a) => keepGoingOf(a.metadata)?.until ?? null) ?? null;
  return <ResumeInPopover target={{ agentId, currentAt: until, keep: true, titled: layout.compact }} theme={theme} compact={layout.compact} close={close} />;
}

/** 정한 시각까지 계속하는 세션의 작성창 알약. 누르면 시각을 바꾸거나 끈다. */
export function KeepGoingPill({ agentId, openPopover }: PluginComposerPillItemProps) {
  const until = useAgent(agentId, (a) => {
    const keep = keepGoingOf(a.metadata);
    return keep && `${formatResumeAt(keep.until)}까지 계속${keep.paused ? " · 멈춤" : ""}`;
  });
  // 기다리느라 쉬는 동안 끝난 것으로 보이지 않게, 다음에 이어 갈 때를 보인다.
  const next = useAgent(agentId, (a) => {
    const keep = keepGoingOf(a.metadata);
    return keep?.at && !keep.paused && a.status !== "running" && keep.at < keep.until && Date.parse(keep.at) - Date.now() > 60_000 ? `${formatResumeAt(keep.at)}에 이어서 계속` : null;
  });
  if (!until) return null;
  const title = next ? `${until}. 답이나 다른 일을 기다리는 중이고, 소식이 없으면 ${next}합니다. 누르면 바꾸거나 끕니다` : until.endsWith("멈춤") ? "쉬고 있습니다. 말을 걸면 그 시각까지 이어 갑니다. 누르면 바꾸거나 끕니다" : "그 시각까지 멈추지 않고 일합니다. 누르면 바꾸거나 끕니다";
  return <ComposerPill icon="Infinity" label={next ?? until} title={title} onPress={() => openPopover(KeepGoingPopover)} />;
}

/*
 * 이어 하기 메시지(server/keep-going.ts nudgeText·deadlineText)는 사용자가 한 말이 아니라 말풍선 대신 한 줄 구분선으로 그린다.
 * 밤새 돌면 수십 번 와서 내가 한 말과 답이 묻힌다.
 */
const KIND = "keep-going-line";
const line = z.object({ label: z.string() });

function KeepGoingLine({ theme, item: { data } }: PluginTimelineItemProps<z.infer<typeof line>>) {
  const rule = <View style={{ flex: 1, height: 1, backgroundColor: theme.colors.border }} />;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], marginVertical: SPACE[4] }}>
      {rule}
      <Icon name="Infinity" size={14} color={theme.colors.foregroundMuted} />
      <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
        {data.label}
      </Text>
      {rule}
    </View>
  );
}

export function registerKeepGoingLine(client: PluginClientContext) {
  const removeTransformer = client.addTimelineTransformer({
    id: KIND,
    query: { itemType: "user_message" },
    transform: ({ item }) => {
      const said = /^\[계속\] 사용자가 정한 (.+?) (?:까지 (.+?) 남았습니다|이 되었습니다)/.exec(item.text.trim());
      return said ? { items: [{ type: "plugin", kind: KIND, version: 1, data: { label: said[2] ? `이어서 계속 · ${said[2]} 남음(${said[1]}까지)` : `${said[1]} · 마무리하고 보고` } }] } : undefined;
    },
  });
  const removeRenderer = client.addTimelineRenderer({ kind: KIND, version: 1, schema: line, Component: KeepGoingLine });
  return () => {
    void removeTransformer();
    void removeRenderer();
  };
}
