import type { PluginTheme } from "@getpaseo/plugin";
import { useRef, useState, type ReactNode } from "react";
import { Pressable, View, type ViewProps } from "react-native";
import { RADIUS, SPACE } from "./ui";
import { contextMenuProps, holdReleaseProps, type TouchHold } from "./web";

/**
 * 칸반 카드 틀. 카드 전체를 덮는 누르기 영역을 바닥에 깔고, 내용은 그 위에 올린다.
 * - 글자·배지 같은 내용은 Passive 로 감싸 클릭을 바닥으로 통과시킨다. 그래서 카드 어디를 눌러도 onPress 다.
 * - 버튼(연필·PR·지구본)은 Passive 밖에 두면 그 버튼만 눌린다. 카드 Pressable 안에 버튼을 중첩하지 않으므로
 *   웹에서 버튼 클릭이 카드로 넘어가는 문제가 없다.
 */
export function CardShell({
  theme,
  dragging,
  selected = false,
  accessibilityLabel,
  onPress,
  onContextMenu,
  children,
}: {
  theme: PluginTheme;
  dragging: boolean;
  /** 오른쪽 내용 칸에 보이는 카드. */
  selected?: boolean;
  accessibilityLabel: string;
  onPress(): void;
  /** 우클릭하거나 길게 누른 화면 좌표. ⋯ 메뉴를 그 자리에 연다. */
  onContextMenu?(point: { x: number; y: number }): void;
  /** seen: 한 번이라도 hover 했는지. 숨은 버튼의 아이콘은 그때부터 그려 카드가 많은 화면이 빨리 뜨게 한다. */
  children(hovered: boolean, seen: boolean): ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const [seen, setSeen] = useState(false);
  const hold = useRef<TouchHold | null>(null);
  return (
    <View
      {...contextMenuProps(onContextMenu)}
      onPointerEnter={() => {
        setHovered(true);
        setSeen(true);
      }}
      onPointerLeave={() => setHovered(false)}
      style={{
        borderRadius: RADIUS.lg,
        borderWidth: 1,
        borderColor: dragging || selected ? theme.colors.accent : theme.colors.border,
        backgroundColor: hovered || dragging ? theme.colors.surface2 : theme.colors.surface0,
        overflow: "hidden",
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ selected }}
        onPress={onPress}
        {...holdReleaseProps(onContextMenu, hold)}
        style={({ pressed }) => ({
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: pressed ? theme.colors.surface1 : "transparent",
        })}
      />
      <View pointerEvents="box-none" style={{ padding: SPACE[3], gap: SPACE[2] }}>
        {children(hovered, seen)}
      </View>
    </View>
  );
}

/** 클릭을 받지 않고 아래 카드 누르기 영역으로 넘기는 내용 묶음. */
export function Passive(props: ViewProps) {
  return <View pointerEvents="none" {...props} />;
}

/** hover 때만 보이는 버튼 묶음. 숨길 때는 클릭도 받지 않고, 자리는 그대로 둬 카드 높이가 바뀌지 않는다. */
export function HoverActions({ visible, style, children }: { visible: boolean; style?: ViewProps["style"]; children: ReactNode }) {
  return (
    <View pointerEvents={visible ? "box-none" : "none"} style={[{ flexDirection: "row", alignItems: "center", gap: SPACE[0.5], opacity: visible ? 1 : 0 }, style]}>
      {children}
    </View>
  );
}
