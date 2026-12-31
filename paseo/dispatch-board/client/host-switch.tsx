import { getPaseoClient, useHosts, type PluginClientContext, type PluginPopoverProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { Platform } from "react-native";
import { useSyncExternalStore } from "react";
import { MenuList } from "./card-menu";
import { addHeaderItem } from "./compact-nav";
import { getPinnedHost, SIDEBAR_VIEW_KEY, subscribePinnedHost } from "./core/pinned-host";

/*
 * 사이드바 맨 위에서 볼 호스트를 고른다. 고르면 그 호스트의 워크스페이스로 가면서 사이드바를 그 호스트로 고정하고,
 * 다른 호스트의 플러그인은 스스로 화면을 내린다(core/pinned-host.ts). 호스트가 하나면 보이지 않는다.
 */
declare const window: {
  localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  location: { pathname: string; assign(path: string): void };
};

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
    const last = parse(window.localStorage.getItem(LAST_KEY))[serverId];
    return (entries.find((w) => w.id === last) ?? entries[0])?.id ?? null;
  } catch {
    return null;
  }
}

async function openHost(serverId: string, navigation: PluginPopoverProps["navigation"]) {
  rememberWorkspace();
  const workspaceId = await workspaceOn(serverId);
  if (workspaceId && navigation?.supportsFocusHost) return navigation.openWorkspace({ workspaceId, serverId, focusHost: true });
  // 갈 워크스페이스가 없으면 고정만 적고 그 호스트의 첫 화면을 새로 연다(앱은 켤 때만 읽는다).
  const view = parse(window.localStorage.getItem(SIDEBAR_VIEW_KEY));
  const state = { ...(view.state as object | undefined), hostFilters: [serverId], projectFilters: [], labelFilter: { labels: [] } };
  window.localStorage.setItem(SIDEBAR_VIEW_KEY, JSON.stringify({ version: 8, ...view, state }));
  window.location.assign(`/h/${encodeURIComponent(serverId)}`);
}

const usePinnedHost = () => useSyncExternalStore(subscribePinnedHost, getPinnedHost, getPinnedHost);

function HostMenu({ theme, layout, navigation, close }: PluginPopoverProps) {
  const pinned = usePinnedHost();
  const items = useHosts().map((host) => ({
    key: host.serverId,
    icon: host.serverId === pinned ? "Check" : "Server",
    label: host.status === "online" ? host.label : `${host.label} (연결 안 됨)`,
    onPress: () => {
      close();
      if (host.serverId !== pinned) void openHost(host.serverId, navigation);
    },
  }));
  return <MenuList theme={theme} compact={layout.compact} sections={[{ title: "볼 호스트", items }]} />;
}

function HostSwitchItem({ openPopover }: PluginSidebarItemProps) {
  const hosts = useHosts();
  const pinned = usePinnedHost();
  if (hosts.length < 2) return null;
  return <SidebarRow icon="Server" label={hosts.find((host) => host.serverId === pinned)?.label ?? "모든 호스트"} active={false} onPress={() => openPopover(HostMenu)} />;
}

/** 고정한 호스트가 꺼져 있어도 돌아올 수 있게, 다른 호스트로 고정된 동안에도 등록해 둔다. */
export function registerHostSwitch(client: PluginClientContext) {
  return Platform.OS === "web" ? addHeaderItem(client, { id: "host", title: "호스트 전환", Component: HostSwitchItem }) : () => {};
}
