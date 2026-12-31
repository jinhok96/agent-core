import { useAgent, type PluginChatFooterItemProps } from "@getpaseo/plugin/client";
import { Pressable, View } from "react-native";
import { useAgents } from "./core/hosts";
import { BOARD_COLUMNS, formatResumeAt, isWorking, scheduledResumeAt } from "../shared/contracts";
import { useIsUnarchived, usePending } from "./data";
import { openCardEditor } from "./screens";
import { COLUMN_ICON, IconText, RADIUS, RUNNING_ICON, SPACE } from "./ui";
import { useBoard } from "./work-board";

/**
 * 채팅 맨 아래(턴 상태 위)에 그 세션의 보드 카드 칸·제목, 하위 세션 수, 이어 할 예정 시각을 한 줄로 보여 준다.
 * 보여 줄 것이 없으면 그리지 않는다. 카드 줄을 누르면 작업 보드에서 그 카드 편집 창을 연다.
 * 하위 세션 요약을 누르면 답을 기다리는 하위 세션, 진행 중인 것, 가장 최근 것 순으로 하나를 연다.
 */
export function ChatFooter({ agentId, theme, navigation }: PluginChatFooterItemProps) {
  // 여러 호스트를 보는 화면에서는 id 문자열로 못 찾으므로 목록에서 ref 를 얻어 읽는다(client/session.tsx 와 같다).
  const refs = useAgents({ where: (a) => a.id === agentId });
  const agent = useAgent(refs[0] ?? "", (a) => ({
    resumeAt: scheduledResumeAt(a.metadata),
  }));
  const isUnarchived = useIsUnarchived();
  const children = useAgents({ where: (a) => !a.background && a.parentAgentId === agentId && isUnarchived(a), orderBy: ["lastActivityAt", "desc"] });
  const running = useAgents({ where: (a) => !a.background && a.parentAgentId === agentId && isWorking(a) });
  const pending = usePending();
  const card = useBoard().data?.cards.find((c) => c.sessionId === agentId);
  const column = BOARD_COLUMNS.find((c) => c.id === card?.column);

  const waiting = children.filter((ref) => pending.has(ref.id)).length;
  const target = children.find((ref) => pending.has(ref.id)) ?? running[0] ?? children[0];
  // 자동 이어하기는 바로 아래 작성창 알약이 보여 주므로 여기 적지 않는다.
  const resume = agent?.resumeAt ? `이어 하기 예약 ${formatResumeAt(agent.resumeAt)}` : null;
  if (!column && children.length === 0 && !resume) return null;

  const muted = theme.colors.foregroundMuted;
  const childText = [
    `하위 세션 ${children.length}개`,
    running.length > 0 ? `진행 중 ${running.length}` : null,
    waiting > 0 ? `답 대기 ${waiting}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <View
      style={{
        marginTop: SPACE[2],
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: SPACE[4],
        rowGap: SPACE[1],
      }}
    >
      {card && column ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`작업 보드 ${column.title} 칸의 카드 ${card.title} 열기`}
          onPress={() => openCardEditor(card.id)}
          style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexShrink: 1, paddingHorizontal: SPACE[2], paddingVertical: SPACE[1.5], borderRadius: RADIUS.md, backgroundColor: hovered ? theme.colors.surface2 : "transparent" })}
        >
          <IconText theme={theme} icon={COLUMN_ICON[column.id] ?? "SquareKanban"} text={`${column.title} · ${card.title}`} color={muted} />
        </Pressable>
      ) : null}
      {target ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${childText}, 하위 세션 열기`}
          disabled={!navigation}
          onPress={() => navigation?.openAgent({ agentId: target.id })}
          style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexShrink: 1, paddingHorizontal: SPACE[2], paddingVertical: SPACE[1.5], borderRadius: RADIUS.md, backgroundColor: hovered && navigation ? theme.colors.surface2 : "transparent" })}
        >
          <IconText theme={theme} icon={running.length > 0 ? RUNNING_ICON : "Network"} text={childText} color={muted} />
        </Pressable>
      ) : null}
      {resume ? <IconText theme={theme} icon="AlarmClock" text={resume} color={muted} /> : null}
    </View>
  );
}
