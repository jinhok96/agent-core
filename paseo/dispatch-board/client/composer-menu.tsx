import type { PluginButtonContentProps, PluginComposerPillItemProps, PluginComposerPillPopoverProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { ComposerPill, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useState } from "react";
import { Text, View } from "react-native";
import { archiveSession, moveCard, removeCard, unarchiveSession, type Board, type BoardCard } from "../shared/contracts";
import { MenuList, useCardMenu, useSessionMenu, type MenuSection, type ResumeTarget } from "./card-menu";
import { AsksPopover, useAsks } from "./asks";
import type { KanbanColumn } from "./kanban";
import { ResumePanel } from "./schedule-start";
import { openCardEditor } from "./screens";
import { StoryPopover, useStoryGlance } from "./story";
import { COLUMN_ICON, font, Icon, SPACE } from "./ui";
import { useBoard } from "./work-board";

/** 작성창 「메뉴」 pill 팝오버: 지금 보고 있는 세션의 카드 메뉴. 세션 안에서 여니 「세션으로 이동」은 뺀다. */
function SessionMenu(props: PluginComposerPillPopoverProps) {
  const [view, setView] = useState<"asks" | "story" | null>(null);
  const any = (useAsks(props.agentId)?.length ?? 0) > 0;
  const past = Boolean(useStoryGlance(props.agentId)?.since);
  if (view === "asks") return <AsksPopover {...props} />;
  if (view === "story") return <StoryPopover {...props} />;
  const items: MenuItems = [
    ...(past ? [{ key: "story", icon: "History", label: "지나온 일 보기", onPress: () => setView("story") }] : []),
    ...(any ? [{ key: "asks", icon: "ListChecks", label: "부탁 목록 보기", onPress: () => setView("asks") }] : []),
  ];
  return <LookBack.Provider value={items}><SessionMenuBody {...props} /></LookBack.Provider>;
}

type MenuItems = MenuSection["items"];
/** 이 세션을 돌아보는 항목. 메뉴 자리에서 목록을 바로 연다. */
const LookBack = createContext<MenuItems>([]);

function SessionMenuBody({ theme, layout, close, agentId }: PluginComposerPillPopoverProps) {
  const board = useBoard().data;
  const card = board?.cards.find((c) => c.sessionId === agentId) ?? null;
  // 카드 없는 세션(하위 세션 등)은 세션 메뉴만 보인다.
  if (board && !card && agentId) return <CardlessSessionMenu agentId={agentId} theme={theme} compact={layout.compact} close={close} />;
  if (!board || !card) {
    return (
      <View style={{ padding: SPACE[3], maxWidth: 280 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body }}>{board ? "이 세션의 작업 보드 카드가 없습니다" : "불러오는 중..."}</Text>
      </View>
    );
  }
  const columns: KanbanColumn[] = board.columns.map((c) => ({ ...c, icon: COLUMN_ICON[c.id] }));
  return <CardSessionMenu card={card} columns={columns} theme={theme} compact={layout.compact} close={close} />;
}

/**
 * 작업 예약 창. 작성창 팝오버는 Paseo 가 그려 그 안에 모달을 띄우면 바깥 클릭으로 닫히므로 팝오버 안에 그대로 그린다.
 * 팝오버 폭(약 400)·높이(약 440)가 제한되므로 폭을 고정하지 않고 inline 배치를 쓴다.
 */
export function ResumeInPopover({ target, theme, compact, close }: { target: ResumeTarget; theme: PluginButtonContentProps["theme"]; compact: boolean; close(): void }) {
  return (
    <ScrollView contentContainerStyle={{ padding: SPACE[3] }}>
      <ResumePanel theme={theme} compact={compact} agentId={target.agentId} currentAt={target.currentAt} keep={target.keep} titled={target.titled} inline onDone={close} />
    </ScrollView>
  );
}

/** Paseo 는 팝오버(좁은 화면은 아래 시트)에 여백·스크롤 없이 빈 영역만 준다. 시트에서는 여백을 직접 둔다. */
function PopoverMenu({ theme, sections, compact }: { theme: PluginButtonContentProps["theme"]; sections: MenuSection[]; compact: boolean }) {
  const back = useContext(LookBack);
  const all = back.length > 0 ? [...sections, { title: "돌아보기", items: back }] : sections;
  return (
    <ScrollView contentContainerStyle={compact ? { padding: SPACE[3] } : undefined}>
      <MenuList theme={theme} sections={all} compact={compact} />
    </ScrollView>
  );
}

function CardSessionMenu({
  card,
  columns,
  theme,
  compact,
  close,
}: {
  card: BoardCard;
  columns: KanbanColumn[];
  theme: PluginButtonContentProps["theme"];
  compact: boolean;
  close(): void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const move = useRpc(moveCard);
  const remove = useRpc(removeCard);
  const archive = useRpc(archiveSession);
  const unarchive = useRpc(unarchiveSession);
  // 메뉴는 바로 닫고 요청은 뒤에서 보낸다. 실패만 알린다.
  const run = (task: () => Promise<Board | unknown>) => {
    close();
    task()
      .then((result) => {
        if (result && typeof result === "object" && "cards" in result) client.setQueryData(["board"], result);
      })
      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)));
  };
  const { sections, resume } = useCardMenu(
    card,
    columns,
    {
      onMove: (column) => run(() => move({ id: card.id, column })),
      onEdit: () => {
        close();
        openCardEditor(card.id);
      },
      onStartSession: (now) => {
        close();
        openCardEditor(card.id, true, now);
      },
      onReopenSession: (agentId) => run(() => unarchive({ agentId })),
      onArchiveSession: (agentId) => run(() => archive({ agentId })),
      onDelete: () => run(() => remove({ id: card.id })),
    },
    close,
  );
  if (resume) return <ResumeInPopover target={resume} theme={theme} compact={compact} close={close} />;
  return <PopoverMenu theme={theme} sections={sections} compact={compact} />;
}

function CardlessSessionMenu({
  agentId,
  theme,
  compact,
  close,
}: {
  agentId: string;
  theme: PluginButtonContentProps["theme"];
  compact: boolean;
  close(): void;
}) {
  const toast = useToast();
  const archive = useRpc(archiveSession);
  const menu = useSessionMenu(
    agentId,
    {
      onArchiveSession: (id) => {
        close();
        archive({ agentId: id }).catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)));
      },
    },
    close,
  );
  if (!menu) {
    return (
      <View style={{ padding: SPACE[3], maxWidth: 280 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body }}>이 세션의 작업 보드 카드가 없습니다</Text>
      </View>
    );
  }
  if (menu.resume) return <ResumeInPopover target={menu.resume} theme={theme} compact={compact} close={close} />;
  return <PopoverMenu theme={theme} sections={menu.sections} compact={compact} />;
}

/** 작성창 「메뉴」 pill. 작성창 pill 은 세션 단위라 지금 보고 있는 세션을 정확히 안다. */
export function MenuPill({ openPopover }: PluginComposerPillItemProps) {
  return <ComposerPill icon="Menu" label="메뉴" onPress={() => openPopover(SessionMenu)} />;
}
