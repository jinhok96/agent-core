import type { PluginTheme } from "@getpaseo/plugin";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { font, Icon, SPACE } from "./ui";

/** Paseo 사용자 말풍선(UserMessage)과 같은 모양. surface3 은 플러그인 테마에 없어 surface2 를 쓴다. footer 는 말풍선 아래 줄(시각·복사). */
export function MyBubble({ theme, footer, children }: { theme: PluginTheme; footer: ReactNode; children: ReactNode }) {
  return (
    <View style={{ alignItems: "flex-end", marginVertical: SPACE[4] }}>
      <View style={{ maxWidth: "100%", flexShrink: 1, gap: SPACE[3], padding: SPACE[4], borderRadius: 16, borderTopRightRadius: 4, backgroundColor: theme.colors.surface2 }}>{children}</View>
      {footer}
    </View>
  );
}

/** 말풍선 안 답 하나: 「✓ 답함 · <무엇에>」 아래에 답. */
export function Answered({ theme, to, children }: { theme: PluginTheme; to: string; children: ReactNode }) {
  return (
    <View style={{ gap: SPACE[1] }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1] }}>
        <Icon name="Check" size={14} color={theme.colors.statusSuccess} />
        <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
          답함 · {to}
        </Text>
      </View>
      {children}
    </View>
  );
}

export function BubbleText({ theme, children }: { theme: PluginTheme; children: ReactNode }) {
  return (
    <Text selectable style={{ color: theme.colors.foreground, fontSize: font(theme).body, lineHeight: Math.round(1.4 * font(theme).body) }}>
      {children}
    </Text>
  );
}

/** 말풍선 아래 줄: 시각과 복사 단추. */
export function CopyFooter({ theme, timestamp, text }: { theme: PluginTheme; timestamp: Date; text: string }) {
  const toast = useToast();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], height: 24, marginTop: SPACE[2] }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{clock(timestamp)}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="메시지 복사"
        onPress={() => copyText(text).then(() => toast.show("복사했습니다"), () => toast.error("복사하지 못했습니다"))}
        style={{ padding: SPACE[1] }}
      >
        <Icon name="Copy" size={14} color={theme.colors.foregroundMuted} />
      </Pressable>
    </View>
  );
}

export const clock = (date: Date) => date.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
