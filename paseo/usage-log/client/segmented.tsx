import type { PluginTheme } from "@getpaseo/plugin";
import { Pressable, Text, View } from "react-native";

/** 탭·기간 고르기. dispatch-board 의 Segmented 와 같은 모양(surface1 틀, 고른 칸은 surface2 채움 + medium). */
export function Segmented<Value extends string | number>({
  theme,
  compact,
  label,
  value,
  options,
  onChange,
}: {
  theme: PluginTheme;
  compact: boolean;
  /** 화면 읽기 이름. */
  label: string;
  value: Value;
  options: readonly (readonly [Value, string])[];
  onChange(value: Value): void;
}) {
  const c = theme.colors;
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: "row", gap: 4, padding: 2, borderRadius: 8, backgroundColor: c.surface1 }}>
      {options.map(([id, text]) => {
        const selected = id === value;
        return (
          <Pressable
            key={id}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            onPress={() => onChange(id)}
            style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
              height: compact ? 40 : 32,
              justifyContent: "center",
              paddingHorizontal: compact ? 10 : 14,
              borderRadius: 8,
              backgroundColor: selected || hovered ? c.surface2 : "transparent",
            })}
          >
            <Text style={{ color: selected ? c.foreground : c.foregroundMuted, fontSize: theme.fontSize?.base ?? 14, fontWeight: selected ? "500" : "400" }}>{text}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}
