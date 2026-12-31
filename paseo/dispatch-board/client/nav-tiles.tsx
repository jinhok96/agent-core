import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useState, useSyncExternalStore, type ComponentType, type Ref } from "react";
import { Dimensions, Platform, Pressable, Text, View } from "react-native";
import { compactNav, setCompactNavHidden } from "./compact-nav";
import { HostSwitchRow } from "./host-switch";
import { font, Icon, RADIUS, SPACE, titleColor, WEIGHT } from "./ui";

/*
 * 좁은 화면과 휴대폰 앱 작업 사이드바의 위쪽 메뉴. 넓은 웹의 헤더 타일(web.ts launchCss)과 같은 구성이다.
 * 앱에는 덧씌울 CSS 가 없으므로 폭과 상관없이(펼친 폴더블) 직접 그린다.
 */

/** Paseo 의 좁은 화면 기준(viewport-model.ts COMPACT_VIEWPORT_MAX_WIDTH). */
const COMPACT_WIDTH = 600;

/** 자주 쓰는 넷(타일)과 타일에 쓰는 짧은 이름. 나머지는 「더보기」에 든다. */
const TILES: Record<string, string> = { desk: "내 차례", boards: "보드", notes: "메모장", deploy: "배포" };

/** 좁은 화면이나 휴대폰 앱에서 작업 사이드바를 골라 둔 동안 헤더 항목을 뺀다. 화면이 다시 마운트돼도 흔들리지 않게 마운트가 아니라 고른 뷰와 폭으로 정한다. */
export function startCompactNav(client: PluginClientContext): () => void {
  // 0.21 미만 앱에는 sidebarView 가 없다.
  if (!client.sidebarView) return () => {};
  const sync = () => setCompactNavHidden((Platform.OS !== "web" || Dimensions.get("window").width < COMPACT_WIDTH) && client.sidebarView.isActive("dispatch"));
  const unsubscribe = client.sidebarView.subscribe(sync);
  const resize = Dimensions.addEventListener("change", sync);
  sync();
  return () => {
    void unsubscribe();
    resize.remove();
    setCompactNavHidden(false);
  };
}

function subscribe(listener: () => void) {
  compactNav.listeners.add(listener);
  return () => void compactNav.listeners.delete(listener);
}

export function NavTiles({ theme, newSessionRef, onNewSession, dismiss }: { theme: PluginTheme; newSessionRef: Ref<View>; onNewSession(): void; dismiss(): void }) {
  const items = useSyncExternalStore(subscribe, () => compactNav.items);
  const [open, setOpen] = useState(false);
  const go = (onPress: () => void) => () => {
    onPress();
    dismiss();
  };
  const rest = items.filter((item) => !(item.id in TILES));
  return (
    <View style={{ gap: SPACE[1] }}>
      <HostSwitchRow theme={theme} dismiss={dismiss} />
      <View style={{ flexDirection: "row", gap: SPACE[1] }}>
        <Tile ref={newSessionRef} theme={theme} icon="Plus" label="새 세션" filled onPress={onNewSession} />
        {Object.entries(TILES).map(([id, label]) => {
          const item = items.find((i) => i.id === id);
          return item ? <Tile key={id} theme={theme} icon={item.icon} label={label} name={item.label} Badge={item.Badge} onPress={go(item.onPress)} /> : null;
        })}
        <Tile theme={theme} icon={open ? "ChevronUp" : "Ellipsis"} label={open ? "접기" : "더보기"} expanded={open} onPress={() => setOpen(!open)} />
      </View>
      {open ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
          {rest.map((item) => (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={item.label}
              onPress={go(item.onPress)}
              style={({ pressed }) => ({
                width: "50%",
                height: 44,
                flexDirection: "row",
                alignItems: "center",
                gap: SPACE[2],
                paddingHorizontal: SPACE[2],
                borderRadius: RADIUS.md,
                backgroundColor: pressed ? theme.colors.surface2 : "transparent",
              })}
            >
              <Icon name={item.icon} size={16} color={theme.colors.foregroundMuted} />
              <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).meta }}>
                {item.label}
              </Text>
              {item.Badge ? <item.Badge theme={theme} /> : null}
            </Pressable>
          ))}
        </View>
      ) : null}
      {items.map((item) => (item.Mount ? <item.Mount key={item.id} theme={theme} layout={{ compact: true }} /> : null))}
    </View>
  );
}

function Tile({
  ref,
  theme,
  icon,
  label,
  name = label,
  filled = false,
  expanded,
  Badge,
  onPress,
}: {
  ref?: Ref<View>;
  theme: PluginTheme;
  icon: string;
  label: string;
  name?: string;
  filled?: boolean;
  expanded?: boolean;
  Badge?: ComponentType<{ theme: PluginTheme }>;
  onPress(): void;
}) {
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      onPress={onPress}
      style={({ pressed }) => ({
        flex: 1,
        height: 56,
        alignItems: "center",
        justifyContent: "center",
        gap: SPACE[1],
        borderRadius: RADIUS.lg,
        backgroundColor: pressed || filled ? theme.colors.surface2 : "transparent",
      })}
    >
      <View>
        <Icon name={icon} size={20} color={filled ? titleColor(theme) : theme.colors.foregroundMuted} />
        {Badge ? (
          <View style={{ position: "absolute", left: 24, top: -4 }}>
            <Badge theme={theme} />
          </View>
        ) : null}
      </View>
      <Text numberOfLines={1} style={{ color: filled ? titleColor(theme) : theme.colors.foreground, fontSize: font(theme).meta, fontWeight: WEIGHT.medium }}>
        {label}
      </Text>
    </Pressable>
  );
}
