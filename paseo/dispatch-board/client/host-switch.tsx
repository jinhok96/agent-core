import type { PluginTheme } from "@getpaseo/plugin";
import { getPaseoClient, useHosts, type PluginClientContext, type PluginPopoverProps, type PluginScreenProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useState, useSyncExternalStore } from "react";
import { Platform, Pressable, ScrollView, Text } from "react-native";
import { MenuList } from "./card-menu";
import { addHeaderItem } from "./compact-nav";
import { getPinnedHost, SIDEBAR_VIEW_KEY, subscribePinnedHost } from "./core/pinned-host";
import { openScreen } from "./screens";
import { font, Icon, RADIUS, SPACE } from "./ui";

/*
 * 사이드바 맨 위에서 볼 호스트를 고른다. 고르면 그 호스트의 워크스페이스로 가면서 사이드바를 그 호스트로 고정하고,
 * 다른 호스트의 플러그인은 스스로 화면을 내린다(core/pinned-host.ts). 호스트가 하나면 보이지 않는다.
 */
declare const window: {
  localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  location: { pathname: string; assign(path: string): void };
};

const WEB = Platform.OS === "web";
const LAST_KEY = "dispatch-board.host-workspace";

function parse(raw: string | null): Record<string, unknown> {
  try {
    const value: unknown = raw ? JSON.parse(raw) : null;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 떠나는 호스트에서 보던 워크스페이스를 적어 둔다. 돌아오면 거기로 간다. */
function rememberWorkspace() {
  const [, serverId, workspaceId] = /^\/h\/([^/]+)\/workspace\/([^/]+)/.exec(window.location.pathname) ?? [];
  if (!serverId || !workspaceId) return;
  const last = parse(window.localStorage.getItem(LAST_KEY));
  window.localStorage.setItem(LAST_KEY, JSON.stringify({ ...last, [decodeURIComponent(serverId)]: decodeURIComponent(workspaceId) }));
}

/** 그 호스트에서 마지막으로 보던 워크스페이스. 없어졌으면 목록의 첫 번째, 연결되지 않았거나 하나도 없으면 null. */
async function workspaceOn(serverId: string): Promise<string | null> {
  try {
    const { entries } = await getPaseoClient(serverId).workspaces.list();
    const last = WEB ? parse(window.localStorage.getItem(LAST_KEY))[serverId] : null;
    return (entries.find((w) => w.id === last) ?? entries[0])?.id ?? null;
  } catch {
    return null;
  }
}

/** 고정했으면 true. 휴대폰에서는 갈 워크스페이스가 있어야 고정할 수 있다. */
async function openHost(serverId: string, navigation: PluginPopoverProps["navigation"]): Promise<boolean> {
  if (WEB) rememberWorkspace();
  const workspaceId = await workspaceOn(serverId);
  if (workspaceId && navigation?.supportsFocusHost) {
    navigation.openWorkspace({ workspaceId, serverId, focusHost: true });
    return true;
  }
  if (!WEB) return false;
  // 갈 워크스페이스가 없으면 고정만 적고 그 호스트의 첫 화면을 새로 연다(앱은 켤 때만 읽는다).
  const view = parse(window.localStorage.getItem(SIDEBAR_VIEW_KEY));
  const state = { ...(view.state as object | undefined), hostFilters: [serverId], projectFilters: [], labelFilter: { labels: [] } };
  window.localStorage.setItem(SIDEBAR_VIEW_KEY, JSON.stringify({ version: 8, ...view, state }));
  window.location.assign(`/h/${encodeURIComponent(serverId)}`);
  return true;
}

const usePinnedHost = () => useSyncExternalStore(subscribePinnedHost, getPinnedHost, getPinnedHost);

function HostList({ theme, compact, onPick }: { theme: PluginTheme; compact: boolean; onPick(serverId: string, label: string): void }) {
  const pinned = usePinnedHost();
  const items = useHosts().map((host) => ({
    key: host.serverId,
    icon: host.serverId === pinned ? "Check" : "Server",
    label: host.status === "online" ? host.label : `${host.label} (연결 안 됨)`,
    onPress: () => onPick(host.serverId, host.label),
  }));
  return <MenuList theme={theme} compact={compact} sections={[{ title: "볼 호스트", items }]} />;
}

function HostMenu({ theme, layout, navigation, close }: PluginPopoverProps) {
  const pick = (serverId: string) => {
    close();
    if (serverId !== getPinnedHost()) void openHost(serverId, navigation);
  };
  return <HostList theme={theme} compact={layout.compact} onPick={pick} />;
}

/** 작업 사이드바에서 여는 화면. 사이드바 뷰에는 호스트를 고정하는 이동이 없어 화면에서 고른다. */
function HostScreen({ theme, layout, navigation }: PluginScreenProps) {
  const [failed, setFailed] = useState<string | null>(null);
  const pick = async (serverId: string, label: string) => {
    setFailed((await openHost(serverId, navigation)) ? null : label);
  };
  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: SPACE[3], gap: SPACE[2] }}>
      <HostList theme={theme} compact={layout.compact} onPick={(serverId, label) => void pick(serverId, label)} />
      {failed ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{`${failed} 에 연결되지 않았거나 열린 워크스페이스가 없어 옮기지 못했습니다.`}</Text> : null}
    </ScrollView>
  );
}

/** 볼 호스트의 이름. 호스트가 하나면 고를 것이 없어 null. */
function useHostLabel() {
  const hosts = useHosts();
  const pinned = usePinnedHost();
  return hosts.length < 2 ? null : (hosts.find((host) => host.serverId === pinned)?.label ?? "모든 호스트");
}

function HostSwitchItem({ openPopover, openScreen: open }: PluginSidebarItemProps) {
  const label = useHostLabel();
  return label === null ? null : <SidebarRow icon="Server" label={label} active={false} onPress={() => (WEB ? openPopover(HostMenu) : open({ screenId: "hosts" }))} />;
}

/** 헤더 항목을 뺀 동안 작업 사이드바가 타일 위에 그리는 줄. */
export function HostSwitchRow({ theme, dismiss }: { theme: PluginTheme; dismiss(): void }) {
  const label = useHostLabel();
  if (label === null) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`호스트 전환, ${label}`}
      onPress={() => {
        // 화면을 열면 주소가 바뀌어 보던 워크스페이스를 알 수 없다.
        if (WEB) rememberWorkspace();
        openScreen({ screenId: "hosts" });
        dismiss();
      }}
      style={({ pressed }) => ({
        height: 44,
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE[2],
        paddingHorizontal: SPACE[2],
        borderRadius: RADIUS.md,
        backgroundColor: pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      <Icon name="Server" size={16} color={theme.colors.foregroundMuted} />
      <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).meta }}>
        {label}
      </Text>
    </Pressable>
  );
}

/** 고정한 호스트가 꺼져 있어도 돌아올 수 있게, 다른 호스트로 고정된 동안에도 등록해 둔다. */
export function registerHostSwitch(client: PluginClientContext) {
  client.addScreen({ id: "hosts", title: "호스트 전환", Component: HostScreen });
  return addHeaderItem(client, { id: "host", title: "호스트 전환", Component: HostSwitchItem });
}
