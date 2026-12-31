import type { PluginTheme } from "@getpaseo/plugin";
import {
  useAgent,
  useTabState,
  type PluginButtonRegistration,
  type PluginClientContext,
  type PluginComposerPillItemProps,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";

import { startTransition, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import { useIsUnarchived } from "./data";
import { useAgents } from "./core/hosts";
import { useSession } from "./session";
import { Button, Empty, font, Icon, RADIUS, SPACE, toneColor, WEIGHT } from "./ui";
import { CAN_CHAT, DockedChat } from "./ask-dock";
import { afterChatShown, chatShown } from "./web";
import { bindTyping } from "./web-typing";

const PANEL_ID = "parent-chat";
/** 하위 세션 워크스페이스에 패널을 자동으로 한 번 연 기록. 닫은 뒤 다시 열지 않으려고 남긴다. */
const OPENED_KEY = "dispatch-board:parent-chat-opened";
const OPENED_LIMIT = 300;

type Relation = { parentIds: string[]; childIds: string[] };

/**
 * 이 워크스페이스 세션들의 상위 세션과 하위 세션. 분배 트리 사이드바와 같은 부모 관계(parentAgentId)를 쓴다.
 * 상위가 먼저, 하위는 최근 활동 순이다.
 */
function useRelation(workspaceId: string): Relation {
  const isUnarchived = useIsUnarchived();
  const own = useAgents({ where: (a) => a.workspaceId === workspaceId && !a.background });
  const ownKey = own.map((ref) => ref.id).join(",");
  const ownIds = useMemo(() => new Set(ownKey ? ownKey.split(",") : []), [ownKey]);
  const parents = useAgents({
    where: (a) => a.workspaceId === workspaceId && !a.background && a.parentAgentId !== null,
    groupBy: (a) => a.parentAgentId ?? "",
  });
  const children = useAgents({
    where: (a) => !a.background && a.parentAgentId !== null && ownIds.has(a.parentAgentId) && isUnarchived(a),
    orderBy: ["lastActivityAt", "desc"],
  });
  const parentKey = parents.map((group) => group.key).join(",");
  const childKey = children.map((ref) => ref.id).join(",");
  return useMemo(
    () => ({ parentIds: parentKey ? parentKey.split(",") : [], childIds: childKey ? childKey.split(",") : [] }),
    [parentKey, childKey],
  );
}

function SessionChip({
  agentId,
  kind,
  selected,
  theme,
  onPress,
}: {
  agentId: string;
  kind: "상위" | "하위";
  selected: boolean;
  theme: PluginTheme;
  onPress(): void;
}) {
  const session = useSession(agentId);
  const attention = useAgent(agentId, (a) => a.requiresAttention);
  return (
    <Pressable
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE[1],
        maxWidth: 260,
        paddingHorizontal: SPACE[2],
        paddingVertical: SPACE[1],
        borderRadius: RADIUS.full,
        borderWidth: 1,
        borderColor: selected ? theme.colors.foregroundMuted : theme.colors.border,
        backgroundColor: selected ? theme.colors.surface2 : "transparent",
      }}
    >
      {session ? <Icon name={session.state.icon} size={12} color={toneColor(theme, session.state.tone)} /> : null}
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{kind}</Text>
      <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: font(theme).meta, fontWeight: selected ? WEIGHT.medium : WEIGHT.normal }}>
        {session?.title ?? agentId.slice(0, 8)}
      </Text>
      {attention ? <View style={{ width: 6, height: 6, borderRadius: RADIUS.full, backgroundColor: toneColor(theme, "warning") }} /> : null}
    </Pressable>
  );
}

/**
 * 「상위 세션」 패널. 하위 세션 워크스페이스에서는 상위(분배) 세션 대화를, 분배 세션 워크스페이스에서는 고른 하위 세션 대화를 보여 준다.
 * 작성창은 항상 붙인다(포커스에 따라 붙였다 떼면 대화 높이가 바뀌어 불편했다). 그래서 패널이 보이는 동안에는
 * 그 세션의 「확인 필요」가 지워진다.
 */
export function ParentChatPanel({ workspaceId, tab, theme, layout, navigation }: PluginWorkspacePanelProps) {
  const { parentIds, childIds } = useRelation(workspaceId);
  const [saved, setSaved] = useTabState(tab, z.string(), "");
  const targets = [...parentIds, ...childIds];
  const agentId = targets.includes(saved) ? saved : (targets[0] ?? null);
  const hostId = useAgent(agentId ?? "", (a) => a.hostId) ?? undefined;
  const title = useSession(agentId)?.title ?? null;
  const isParent = agentId !== null && parentIds.includes(agentId);
  // 워크스페이스를 열 때 대화 둘을 한꺼번에 그리면 연 세션이 늦게 보인다. 칸만 먼저 두고, 연 세션의 대화가 나온 다음에 이 대화를 이어 그린다.
  const [drawn, setDrawn] = useState(() => chatShown(workspaceId));
  useEffect(() => (drawn ? undefined : afterChatShown(workspaceId, () => startTransition(() => setDrawn(true)))), [workspaceId]);
  // 고르지 않았으면 처음 보인 세션으로 고정한다. 활동 순서로 첫 하위가 바뀔 때마다 대화창(과 쓰던 초안)이 바뀌지 않게.
  useEffect(() => {
    if (agentId && agentId !== saved) setSaved(agentId);
  }, [agentId, saved]);

  useEffect(() => {
    tab.setTitle(title ? `${isParent ? "상위" : "하위"} · ${title}` : null);
  }, [tab, title, isParent]);

  if (!agentId) return <Empty theme={theme} text="이 워크스페이스에는 상위 세션도 하위 세션도 없습니다." />;
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      {targets.length > 1 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE[1.5], padding: SPACE[2], borderBottomWidth: 1, borderColor: theme.colors.border }}>
          {parentIds.map((id) => (
            <SessionChip key={id} agentId={id} kind="상위" selected={id === agentId} theme={theme} onPress={() => setSaved(id)} />
          ))}
          {childIds.map((id) => (
            <SessionChip key={id} agentId={id} kind="하위" selected={id === agentId} theme={theme} onPress={() => setSaved(id)} />
          ))}
        </View>
      ) : null}
      <View style={{ flex: 1, minHeight: 0 }}>
        {!drawn ? null : CAN_CHAT ? (
          <DockedChat
            key={agentId}
            agentId={agentId}
            hostId={hostId}
            theme={theme}
            compact={layout.compact}
            // 탭 작성창(controls "all")의 /exit·/clear 는 그 세션을 보관한다. 분배 세션을 실수로 보관하지 않게 글 상자만 둔다.
            composer={{ controls: "none", placeholder: `${isParent ? "상위" : "하위"} 세션에 보낼 메시지` }}
          />
        ) : (
          <View style={{ padding: SPACE[4] }}>
            <Button theme={theme} label="세션 탭에서 열기" icon="MessageSquare" onPress={() => navigation?.openAgent({ agentId })} />
          </View>
        )}
      </View>
    </View>
  );
}

/** 웹·데스크톱 앱에만 있다. 폰 앱에는 없어 자동 열기를 하지 않는다(폰은 칸 나누기가 없어 화면이 바뀐다). */
const storage = (globalThis as { localStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void } }).localStorage;

function readOpened(): string[] {
  try {
    const value: unknown = JSON.parse(storage?.getItem(OPENED_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function markOpened(workspaceId: string) {
  const ids = readOpened().filter((id) => id !== workspaceId);
  ids.push(workspaceId);
  storage?.setItem(OPENED_KEY, JSON.stringify(ids.slice(-OPENED_LIMIT)));
}

function openPanel(client: PluginClientContext, workspaceId: string) {
  client.workspaceLayout(workspaceId).open({ panelId: PANEL_ID }, { placement: { type: "beside" } });
}

let openChild: ((workspaceId: string) => void) | null = null;

/**
 * 작업 사이드바가 하위 세션을 열 때 함께 부른다. 화면이 뜬 뒤에 칸을 나누면 Paseo 가 연 세션의 대화를 다시 그리므로 옆 칸을 미리 연다.
 */
export function openingChildSession(workspaceId: string) {
  openChild?.(workspaceId);
}

/**
 * 「상위 세션」 패널·헤더 버튼·⌘K 명령을 등록한다.
 * 헤더 버튼과 자동 열기는 보이는 세션 탭 작성창에 붙는 보이지 않는 pill 이 맡는다(세션 탭이 보일 때 그 워크스페이스의 부모 관계를 안다).
 */
export function registerParentChat(client: PluginClientContext) {
  const buttons = new Map<string, { registration: PluginButtonRegistration; label: string }>();

  /** 하위 세션 워크스페이스를 처음 볼 때 옆 칸에 상위 세션 대화를 한 번 띄운다. 사용자가 닫으면 다시 열지 않는다. */
  function openOnce(workspaceId: string) {
    if (!storage || readOpened().includes(workspaceId)) return;
    markOpened(workspaceId);
    try {
      client.workspaceLayout(workspaceId).open({ panelId: PANEL_ID }, { placement: { type: "beside" }, intent: "background" });
    } catch (error) {
      console.error("[dispatch-board] 상위 세션 패널 자동 열기 실패", error);
    }
  }

  function setButton(workspaceId: string, label: string | null) {
    const existing = buttons.get(workspaceId);
    if (!label) {
      existing?.registration.remove();
      buttons.delete(workspaceId);
      return;
    }
    if (existing?.label === label) return;
    const button = {
      title: `${label} 대화 옆에 열기`,
      icon: "MessagesSquare",
      label,
      behavior: { kind: "action" as const, onPress: () => openPanel(client, workspaceId) },
    };
    if (existing) {
      existing.registration.update(button);
      existing.label = label;
    } else {
      buttons.set(workspaceId, { registration: client.addHeaderButton({ id: PANEL_ID, workspaceId, button }), label });
    }
  }

  openChild = (workspaceId) => {
    // 다른 호스트의 워크스페이스거나 배치를 아직 읽지 못했으면 그 화면의 Watcher 에 맡긴다.
    if (client.workspaceLayout(workspaceId).get().panes.length > 0) openOnce(workspaceId);
  };

  function Watcher({ workspaceId, agentId, layout }: PluginComposerPillItemProps) {
    const { parentIds, childIds } = useRelation(workspaceId);
    const isChild = useAgent(agentId, (a) => !a.background && a.parentAgentId !== null) ?? false;
    // 하위 세션이 상위 세션과 같은 워크스페이스에 있으면 그곳은 상위 세션 화면이기도 하므로 자동으로 열지 않는다.
    const hasTopLevel = useAgents({ where: (a) => a.workspaceId === workspaceId && !a.background && a.parentAgentId === null }).length > 0;
    const label = parentIds.length > 0 ? "상위 세션" : childIds.length > 0 ? "하위 세션" : null;
    useEffect(() => setButton(workspaceId, label), [workspaceId, label]);
    useEffect(() => {
      // 작업 사이드바는 줄을 누를 때 함께 연다. 보드·알림 등 다른 길로 온 세션은 여기서 연다.
      if (isChild && !hasTopLevel && !layout.compact) openOnce(workspaceId);
    }, [workspaceId, isChild, hasTopLevel, layout.compact]);
    return null;
  }

  const cleanups = [
    bindTyping(client),
    client.addWorkspacePanel({ id: PANEL_ID, title: "상위 세션", icon: "MessagesSquare", Component: ParentChatPanel }),
    client.addComposerPillItem({ id: "parent-chat-watch", title: "상위 세션 패널", Component: Watcher }),
    client.addCommandCenterItem({
      id: "open-parent-chat",
      title: "상위·하위 세션 대화 열기",
      icon: "MessagesSquare",
      keywords: ["parent", "dispatch", "상위", "하위", "분배"],
      context: "workspace",
      onSelect: ({ workspaceLayout }) => {
        workspaceLayout.open({ panelId: PANEL_ID }, { placement: { type: "beside" } });
      },
    }),
  ];
  return () => {
    openChild = null;
    for (const cleanup of cleanups) cleanup();
    for (const { registration } of buttons.values()) registration.remove();
    buttons.clear();
  };
}
