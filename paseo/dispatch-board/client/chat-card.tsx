import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { font, Icon, RADIUS, SPACE, WEIGHT } from "./ui";

/** 대화 안 카드의 공통 틀: 제목 줄(아이콘·제목·오른쪽 덧말이나 단추), 내용, 맨 아래 줄(왼쪽 안내, 오른쪽 단추). */
export function ChatCard({ theme, icon, title, right, note, error, actions, children }: { theme: PluginTheme; icon: string; title: string; right?: ReactNode; note?: string | null; error?: string | null; actions?: ReactNode; children?: ReactNode }) {
  const muted = theme.colors.foregroundMuted;
  return (
    <View style={{ marginVertical: SPACE[2], paddingHorizontal: SPACE[4], paddingVertical: SPACE[3], gap: SPACE[3], borderRadius: RADIUS.xl, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
        <Icon name={icon} size={16} color={muted} />
        <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).body, lineHeight: Math.round(font(theme).body * 1.45), fontWeight: WEIGHT.medium }}>{title}</Text>
        {typeof right === "string" ? (
          <Text numberOfLines={1} style={{ flexShrink: 1, color: muted, fontSize: font(theme).meta }}>
            {right}
          </Text>
        ) : (
          right
        )}
      </View>
      {children}
      {note || error || actions ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
          <Text style={{ flex: 1, color: error ? theme.colors.statusDanger : muted, fontSize: font(theme).meta }}>{error ?? note}</Text>
          {actions}
        </View>
      ) : null}
    </View>
  );
}
