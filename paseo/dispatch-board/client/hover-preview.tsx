import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Modal, Platform, Text, useWindowDimensions, View } from "react-native";
import { clearAttention } from "../shared/contracts";
import { useSession, useSessionTitle } from "./session";
import { StoryPopover, useStoryCount } from "./story";
import { useActivity } from "./data";
import { Button, font, Icon, RADIUS, SPACE, toneColor, useAgo, useElapsed } from "./ui";
import { CAN_CHAT, DockedChat } from "./ask-dock";
import { ensureHoverCardStyles, hoverCardFocusRef, onNextPointerMove, onTypingOutsideHoverCard, pointerMovedSince } from "./web";

/*
 * 사이드바 세션 줄에 마우스를 올리면 사이드바 오른쪽 바깥에 뜨는 카드.
 * 대화 끝부분(마지막 메시지)을 AgentChat(composer 없음)으로 보여 준다. 질문·승인·시안·폼은 그 아래 답할 판에서 답한다.
 * composer 없는 AgentChat 은 「확인 필요」를 지우지 않으므로, 지우려면 카드의 「읽음」을 누른다.
 * 플러그인은 react-dom 포털을 못 써서 RN Modal(웹은 body 포털)에 넣고, 막은 CSS 로 포인터를 통과시킨다(web.ts).
 * 포인터 화면(웹·데스크톱)의 넓은 레이아웃에서만 쓴다.
 */

const OPEN_DELAY = 450;
const CLOSE_DELAY = 200;
const CARD_WIDTH = 440;
const CARD_HEIGHT = 520;
/** 사이드바 오른쪽 끝에서 카드까지. 줄은 사이드바 안쪽으로 SPACE[2] 들여 있다. */
const GAP = SPACE[2] + SPACE[2];
const EDGE = 8;

interface Anchor {
  x: number;
  y: number;
  width: number;
}

type Measurable = { measureInWindow(cb: (x: number, y: number, width: number, height: number) => void): void };

/**
 * 줄 하나의 호버 카드. 줄에 ref 와 enter·leave 를 붙이고 card 를 그 줄 안에 그린다.
 * 줄에 머문 지 OPEN_DELAY 뒤에 열고, 줄과 카드 어디에도 포인터가 없으면 CLOSE_DELAY 뒤에 닫는다.
 */
export function useHoverPreview({ agentId, theme, enabled }: { agentId: string | null | undefined; theme: PluginTheme; enabled: boolean }) {
  const ref = useRef<View>(null);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopWaiting = useRef<(() => void) | null>(null);
  const usable = enabled && Boolean(agentId) && Platform.OS === "web" && CAN_CHAT;

  const clear = (timer: typeof openTimer) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (timer !== openTimer) return;
    stopWaiting.current?.();
    stopWaiting.current = null;
  };
  const close = () => {
    clear(openTimer);
    clear(closeTimer);
    setAnchor(null);
  };
  const enter = () => {
    clear(closeTimer);
    if (!usable || anchor || openTimer.current || stopWaiting.current) return;
    const entered = Date.now();
    openTimer.current = setTimeout(() => {
      openTimer.current = null;
      // 메뉴가 닫혀 포인터 밑에 드러난 줄이면 열지 않고, 포인터를 움직이면 그때부터 다시 잰다.
      if (!pointerMovedSince(entered - 50)) {
        stopWaiting.current = onNextPointerMove(() => {
          stopWaiting.current = null;
          enter();
        });
        return;
      }
      (ref.current as Measurable | null)?.measureInWindow((x, y, width) => setAnchor({ x, y, width }));
    }, OPEN_DELAY);
  };
  const leave = () => {
    clear(openTimer);
    clear(closeTimer);
    closeTimer.current = setTimeout(() => setAnchor(null), CLOSE_DELAY);
  };

  useEffect(
    () => () => {
      clear(openTimer);
      clear(closeTimer);
    },
    [],
  );
  useEffect(() => (anchor ? onTypingOutsideHoverCard(close) : undefined), [anchor]);
  // 줄이 선택되는(열리는) 등 쓸 수 없게 되면 닫는다.
  useEffect(() => {
    if (!usable) close();
  }, [usable]);

  const card =
    usable && anchor && agentId ? (
      <HoverCard agentId={agentId} theme={theme} anchor={anchor} onEnter={() => clear(closeTimer)} onLeave={leave} onClose={close} />
    ) : null;
  return { ref, enter, leave, close, card };
}

function HoverCard({
  agentId,
  theme,
  anchor,
  onEnter,
  onLeave,
  onClose,
}: {
  agentId: string;
  theme: PluginTheme;
  anchor: Anchor;
  onEnter(): void;
  onLeave(): void;
  onClose(): void;
}) {
  useEffect(() => ensureHoverCardStyles(), []);
  const [focusRef] = useState(hoverCardFocusRef);
  const session = useSession(agentId);
  const title = useSessionTitle(session);
  const activity = useAgo(session?.lastActivityAt);
  const doing = useActivity(agentId);
  const elapsed = useElapsed(doing?.since);
  const markRead = useRpc(clearAttention);
  const toast = useToast();
  const { width, height } = useWindowDimensions();
  // 「진척 보고해」 라고 묻지 않고, 줄에 올린 채 그사이 한 일을 훑는다.
  const did = useStoryCount(agentId);
  const [story, setStory] = useState(false);
  if (!session) return null;

  const left = anchor.x + anchor.width + GAP;
  const cardWidth = Math.max(0, Math.min(CARD_WIDTH, width - left - EDGE));
  const cardHeight = Math.min(CARD_HEIGHT, height - EDGE * 2);
  const top = Math.max(EDGE, Math.min(anchor.y - SPACE[1], height - cardHeight - EDGE));
  // 답을 기다리는 세션은 답해야 풀리므로 읽음 대신 카드 안 폼으로 답한다.
  const unread = session.state.section === "attention" && !session.pending;
  // dataSet 은 RN Web 전용 prop 이라 RN 타입에 없다(web.ts 의 data-db-hover-layer·data-db-hover-card).
  const layerProps = { dataSet: { dbHoverLayer: "1" } } as object;
  const cardProps = { dataSet: { dbHoverCard: "1" } } as object;

  return (
    <Modal transparent visible animationType="none" onRequestClose={onClose} {...layerProps}>
      <View
        {...cardProps}
        // 마우스만 올려도 뜨는 카드라 포커스를 가져가지 않는다(치던 글이 끊기지 않게).
        ref={focusRef}
        focusable
        accessibilityLabel={`${title} 미리보기`}
        onPointerEnter={onEnter}
        onPointerLeave={onLeave}
        style={{
          position: "absolute",
          top,
          left,
          width: cardWidth,
          height: cardHeight,
          borderRadius: RADIUS.xl,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
          overflow: "hidden",
          boxShadow: "0 8px 24px rgba(0, 0, 0, 0.24)",
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: SPACE[2],
            paddingHorizontal: SPACE[3],
            paddingVertical: SPACE[2],
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
          }}
        >
          <Icon name={session.state.icon} size={14} color={toneColor(theme, session.state.tone)} />
          <View style={{ flex: 1 }}>
            <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>
              {title}
            </Text>
            <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
              {doing && !session.pending ? [session.state.label, elapsed, doing.text].filter(Boolean).join(" · ") : `${session.state.label} · ${activity}`}
            </Text>
          </View>
          {did || story ? (
            <Button
              theme={theme}
              size="sm"
              icon={story ? "MessageSquareText" : "History"}
              label={story ? "대화" : `한 일 ${did}`}
              accessibilityLabel={story ? "대화 보기" : `그사이 한 일 ${did}개 보기`}
              onPress={() => setStory(!story)}
            />
          ) : null}
          {unread ? (
            <Button
              theme={theme}
              size="sm"
              icon="CheckCheck"
              label="읽음"
              accessibilityLabel={`${title} 읽음 처리`}
              onPress={() => void markRead({ agentId }).catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)))}
            />
          ) : null}
        </View>
        {story ? <StoryPopover theme={theme} layout={{ compact: false, platform: "web" }} agentId={agentId} /> : <DockedChat agentId={agentId} hostId={session.hostId} composer={false} theme={theme} compact={false} />}
      </View>
    </Modal>
  );
}
