import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type AgentRef } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { useAgents } from "./core/hosts";
import { NEW_CARD_TITLE, openSession, type BoardCard, type ScheduledStart } from "../shared/contracts";
import { useChildRefs } from "./agent-index";
import { CardAttachments } from "./attachments";
import { HoverActions } from "./card";
import { useIsUnarchived } from "./data";
import type { KanbanColumn } from "./kanban";
import { DetailBlock, Facts, StateText, useAutosave } from "./list-detail";
import { pasteMarkdown } from "./markdown-paste";
import { PrBlock } from "./pr";
import { cardProjectName, chosenProject, useUserProjects } from "./projects";
import { formatAt } from "./schedule-start";
import { openInBrowser, useSession, useSessionServers, type Navigation } from "./session";
import { ArchivedPicker, cardPrNumber, StartSession, type StartInput } from "./start-session";
import { Button, controlHeight, Empty, FieldInput, FieldLabel, font, RADIUS, Segmented, SPACE, StatusBadge, useAgo, WEIGHT } from "./ui";

/*
 * 작업 보드 오른쪽의 카드 내용. 제목·메모·칸·프로젝트·세션 연결은 고치는 대로 저장한다(저장 단추가 없다).
 */

export interface CardPatch {
  title?: string;
  body?: string;
  sessionId?: string | null;
  parentId?: string | null;
}

/** 제목 칸. 글이 길면 줄을 바꿔 모두 보인다. 같은 글을 그린 보이지 않는 Text 가 높이를 정한다. */
function TitleInput({ theme, value, autoFocus, onChange, onBlur }: { theme: PluginTheme; value: string; autoFocus: boolean; onChange(text: string): void; onBlur(): void }) {
  const [focused, setFocused] = useState(false);
  const text = { fontSize: font(theme).title, lineHeight: font(theme).title + 8, fontWeight: WEIGHT.medium, paddingHorizontal: SPACE[3], paddingVertical: SPACE[2] };
  return (
    <View>
      <Text aria-hidden style={{ ...text, opacity: 0 }}>
        {value || " "}
      </Text>
      <TextInput
        multiline
        value={value}
        autoFocus={autoFocus}
        onChangeText={(next) => onChange(next.replace(/\n/g, " "))}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          onBlur();
        }}
        placeholder="카드 제목"
        placeholderTextColor={theme.colors.foregroundMuted}
        accessibilityLabel="제목"
        style={{
          ...text,
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          color: theme.colors.foreground,
          borderRadius: RADIUS.lg,
          borderWidth: 1,
          borderColor: focused ? theme.colors.accent : theme.colors.border,
          backgroundColor: theme.colors.surface0,
          outlineWidth: 0,
          overflow: "hidden",
        }}
      />
    </View>
  );
}

/** 세션 목록의 한 줄. 카드 안 줄이라 두 번째 줄부터 위 구분선만 둔다. 선택한 줄은 오른쪽에 동작을 둔다. */
function SessionPick({
  reference,
  theme,
  compact,
  first,
  selected,
  onPick,
  onOpen,
  onUnlink,
}: {
  reference: AgentRef;
  theme: PluginTheme;
  compact: boolean;
  first: boolean;
  selected: boolean;
  onPick(id: string): void;
  onOpen(session: { id: string; hostId: string }): void;
  onUnlink(): void;
}) {
  const session = useSession(reference.id);
  const [hovered, setHovered] = useState(false);
  if (!session) return null;
  return (
    // hover 는 줄 전체에서 감지해 오른쪽 버튼 자리까지 함께 칠한다.
    <View
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.border,
        backgroundColor: selected || hovered ? theme.colors.surface2 : "transparent",
      }}
    >
      <Pressable
        accessibilityRole="radio"
        accessibilityState={{ selected }}
        accessibilityLabel={`${session.title}, 연결`}
        onPress={() => onPick(session.id)}
        style={() => ({
          flex: 1,
          flexDirection: "row",
          alignItems: "center",
          gap: SPACE[3],
          paddingHorizontal: SPACE[4],
          paddingVertical: SPACE[3],
        })}
      >
        <Icon name={selected ? "CircleCheck" : "Circle"} size={16} color={selected ? theme.colors.accent : theme.colors.foregroundMuted} />
        <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).body }}>
          {session.title}
        </Text>
        <StatusBadge theme={theme} tone={session.state.tone} icon={session.state.icon} label={session.state.label} />
      </Pressable>
      {/* 선택하지 않은 줄도 버튼 자리를 숨긴 채 유지해, 연결·해제 때 줄 모양이 바뀌지 않게 한다. */}
      <HoverActions visible={selected} style={{ gap: SPACE[2], paddingRight: SPACE[3] }}>
        <Button theme={theme} compact={compact} variant="outline" icon="ArrowUpRight" label="이동" onPress={() => onOpen(session)} />
        <Button theme={theme} compact={compact} variant="outline" icon="Unlink" label="연결 해제" onPress={onUnlink} />
      </HoverActions>
    </View>
  );
}

/** 세션 탭. 쓰는 순서(새로 열기 → 열린 세션 연결 → 보관된 세션 연결)대로 둔다. */
type SessionTab = "new" | "open" | "archived";

/**
 * 세션을 새로 열거나 있는 세션을 고른다. 세션 없는 카드는 고른 세션을 상위 세션으로 삼아, 시작하면 그 하위 세션으로 연다.
 * 세션이 있는 카드는 고른 세션으로 연결을 바꾼다.
 */
function SessionPicker({
  card,
  theme,
  compact,
  prompt,
  starting,
  startOpen,
  navigation,
  onPatch,
  onPickProject,
  onStart,
  onSchedule,
}: {
  card: BoardCard;
  theme: PluginTheme;
  compact: boolean;
  prompt: string;
  starting: boolean;
  startOpen: boolean;
  navigation: Navigation;
  onPatch(patch: CardPatch): void;
  onPickProject(id: string | null): void;
  onStart(patch: CardPatch, input: StartInput): void;
  onSchedule(patch: CardPatch, start: ScheduledStart | null): void;
}) {
  const ownSession = Boolean(card.sessionId);
  const parentId = card.parentId ?? null;
  const picked = ownSession ? card.sessionId : parentId;
  const pick = (id: string | null) => onPatch(ownSession ? { sessionId: id } : { parentId: id });
  const parent = useSession(parentId);
  const isUnarchived = useIsUnarchived();
  const recent = useAgents({
    where: (a) => !a.background && isUnarchived(a),
    orderBy: ["lastActivityAt", "desc"],
  }).slice(0, 12);
  // 처음에는 카드 상태에 맞는 탭을 보여 준다. 사용자가 탭을 고르면 그 탭을 유지한다.
  const [tab, setTab] = useState<SessionTab | null>(startOpen ? "new" : null);
  const shownTab = tab ?? (picked ? (recent.some((ref) => ref.id === picked) ? "open" : "archived") : "new");
  const openArchived = useRpc(openSession);
  const toast = useToast();
  // 「새 세션」 탭은 상위 없이, 열린·보관된 세션 탭은 고른 상위 세션의 하위로 연다.
  const parentFor = shownTab === "new" ? null : parentId;
  return (
    <View style={{ gap: SPACE[3] }}>
      <Segmented<SessionTab>
        theme={theme}
        compact={compact}
        value={shownTab}
        options={[
          { value: "new", label: "새 세션", icon: "SquarePlus" },
          { value: "open", label: "열린 세션", icon: "MessageSquare" },
          { value: "archived", label: "보관된 세션", icon: "Archive" },
        ]}
        onChange={setTab}
      />
      {shownTab === "new" || (!ownSession && parentId) ? (
        <StartSession
          theme={theme}
          compact={compact}
          prompt={prompt}
          project={chosenProject(card)}
          prOf={(project) => cardPrNumber(card, project)}
          attachmentCount={card.attachments?.length ?? 0}
          pending={starting}
          parentTitle={shownTab === "new" ? undefined : (parent?.title ?? "고른 세션")}
          onStart={(input) => onStart({ sessionId: card.sessionId, parentId: parentFor }, input)}
          scheduledAt={card.scheduledStart?.at ?? null}
          scheduleError={card.scheduleError ?? null}
          onSchedule={(start) => onSchedule({ parentId: parentFor }, start)}
          onPick={onPickProject}
        />
      ) : null}
      {shownTab === "open" ? (
        recent.length === 0 ? (
          <Empty theme={theme} text="열린 세션이 없습니다" />
        ) : (
          <View style={{ borderRadius: RADIUS.lg, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1, overflow: "hidden" }}>
            {recent.map((ref, i) => (
              <SessionPick
                key={ref.key}
                reference={ref}
                theme={theme}
                compact={compact}
                first={i === 0}
                selected={ref.id === picked}
                onPick={pick}
                onOpen={(session) => navigation?.openAgent({ agentId: session.id, serverId: session.hostId })}
                onUnlink={() => pick(null)}
              />
            ))}
          </View>
        )
      ) : null}
      {shownTab === "archived" ? (
        <ArchivedPicker
          theme={theme}
          compact={compact}
          selectedId={picked}
          onPick={pick}
          onOpen={(agentId) => {
            openArchived({ agentId }).catch((error: unknown) => toast.error(`세션을 열지 못했습니다: ${error instanceof Error ? error.message : String(error)}`));
          }}
        />
      ) : null}
    </View>
  );
}

function Activity({ theme, at }: { theme: PluginTheme; at: string }) {
  return <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body, lineHeight: font(theme).body + 7 }}>{useAgo(at)}</Text>;
}

/** DOM 타입을 쓰지 않는 tsconfig 라 필요한 만큼만 선언한다(휴대폰 앱에는 없다). */
declare const IntersectionObserver: undefined | (new (changed: () => void) => { observe(box: unknown): void; disconnect(): void });

export function CardDetail({
  card,
  columns,
  theme,
  compact,
  navigation,
  isNew,
  startOpen,
  starting,
  headRight,
  picked,
  onPatch,
  onDiscard,
  onMove,
  onPickProject,
  onOpen,
  onReopen,
  onStart,
  onSchedule,
  onDelete,
  onClose,
}: {
  card: BoardCard;
  columns: readonly KanbanColumn[];
  theme: PluginTheme;
  compact: boolean;
  navigation: Navigation;
  /** 「카드 추가」로 막 만든 카드. 제목을 비워 두고 시작하고, 아무것도 쓰지 않고 떠나면 지운다. */
  isNew: boolean;
  /** 처음부터 새 세션 시작 칸을 연다(카드 메뉴의 「이 카드로 새 세션 열기」). */
  startOpen: boolean;
  starting: boolean;
  /** 머리 오른쪽 단추(⋯·닫기). */
  headRight: ReactNode;
  /** 사용자가 직접 연 카드인지(저절로 골라 둔 것이 아닌지). */
  picked: boolean;
  onPatch(patch: CardPatch): void;
  onDiscard(): void;
  onMove(column: string): void;
  onPickProject(id: string | null): void;
  /** 카드의 세션을 연다(보관된·숨은 세션 포함). */
  onOpen(session: { id: string; hostId: string } | null): void;
  onReopen(agentId: string): void;
  /** 고친 글을 저장한 뒤 카드 내용으로 새 세션을 연다. */
  onStart(patch: CardPatch, input: StartInput): void;
  onSchedule(patch: CardPatch, start: ScheduledStart | null): void;
  onDelete(): void;
  /** 내용 칸을 닫는다(빈 새 카드의 Esc). */
  onClose(): void;
}) {
  const session = useSession(card.sessionId);
  const servers = useSessionServers(session);
  const isUnarchived = useIsUnarchived();
  const children = useChildRefs(card.sessionId ?? "", isUnarchived);
  const projectName = cardProjectName(card, useUserProjects().data);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDone, setConfirmDone] = useState(false);
  const [linking, setLinking] = useState(startOpen);

  // 고치는 동안은 내 글을, 아니면 카드의 글을 보인다(세션 제목을 따라가는 카드, 다른 곳에서 고친 메모).
  const cardTitle = card.autoTitle && session ? session.title : card.title;
  const [title, setTitle] = useState<string | null>(isNew && card.title === NEW_CARD_TITLE ? "" : null);
  const [body, setBody] = useState<string | null>(null);
  const shownTitle = title ?? cardTitle;
  const shownBody = body ?? card.body;
  /** 고쳤지만 아직 저장되지 않은 칸. 저장된 옛 글을 들고 있다가 다른 곳(에이전트 도구 등)에서 바꾼 글을 덮지 않게 한다. */
  const dirty = useRef({ title: false, body: false });
  /** 저장을 보냈고 아직 카드에 오지 않은 글. 그 사이 옛 글로 되돌려도 저장할 것이 있다고 본다. */
  const sent = useRef<{ title?: string; body?: string }>({});
  useEffect(() => void (sent.current.title = undefined), [cardTitle]);
  useEffect(() => void (sent.current.body = undefined), [card.body]);
  const settled = (text: string, saved: string, waiting?: string) => text === saved && (waiting === undefined || waiting === text);
  useEffect(() => {
    if (!title?.trim()) return;
    if (settled(title.trim(), cardTitle, sent.current.title)) dirty.current.title = false;
    else if (!dirty.current.title) setTitle(null);
  }, [title, cardTitle]);
  useEffect(() => {
    if (body === null) return;
    if (settled(body.trim(), card.body.trim(), sent.current.body)) dirty.current.body = false;
    else if (!dirty.current.body) setBody(null);
  }, [body, card.body]);
  /** 고친 칸만 담은 저장 내용. 보낼 때만 부른다. */
  const edited = (): CardPatch => {
    // 제목은 고쳤을 때만 넣는다(세션 제목을 따라가는 카드가 고정되지 않게). 비운 제목은 저장하지 않는다.
    if (dirty.current.title && title?.trim()) sent.current.title = title.trim();
    if (dirty.current.body && body !== null) sent.current.body = body.trim();
    return {
      ...(dirty.current.title && title?.trim() ? { title: title.trim() } : null),
      ...(dirty.current.body && body !== null ? { body } : null),
    };
  };
  const typing = useAutosave(() => {
    const patch = edited();
    if (Object.keys(patch).length) onPatch(patch);
  });
  // 새 카드를 만들고 아무것도 쓰지 않은 채 떠나면 지운다.
  const leave = useRef(() => {});
  leave.current = () => {
    if (isNew && !title?.trim() && !shownBody.trim()) onDiscard();
  };
  useEffect(() => () => leave.current(), []);
  // 다른 화면으로 옮겨 가면 보드는 숨은 채 남아 언마운트되지 않으므로, 새 카드가 가려졌을 때도 떠난 것으로 본다.
  const head = useRef<View>(null);
  useEffect(() => {
    if (!isNew || typeof IntersectionObserver === "undefined") return undefined;
    const box = head.current as unknown as { checkVisibility(options: object): boolean } | null;
    if (!box) return undefined;
    const observer = new IntersectionObserver(() => {
      if (!box.checkVisibility({ visibilityProperty: true })) leave.current();
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [isNew]);
  // 빈 새 카드의 Esc 는 포커스가 어디 있어도 취소다(웹·데스크톱). 열린 메뉴·창의 Esc 는 그쪽 것이다.
  const cancelNew = useRef(() => {});
  cancelNew.current = () => {
    if (!title?.trim() && !shownBody.trim()) onClose();
  };
  useEffect(() => {
    if (!isNew || !picked || Platform.OS !== "web") return undefined;
    const doc = (globalThis as unknown as { document: { querySelector(selector: string): unknown; addEventListener(type: string, on: (event: { key: string }) => void, capture: boolean): void; removeEventListener(type: string, on: (event: { key: string }) => void, capture: boolean): void } }).document;
    const onKey = ({ key }: { key: string }) => {
      if (key === "Escape" && !doc.querySelector('[role="menu"], [role="dialog"]')) cancelNew.current();
    };
    // 입력칸은 keydown 을 위로 올리지 않으므로 먼저 받는다.
    doc.addEventListener("keydown", onKey, true);
    return () => doc.removeEventListener("keydown", onKey, true);
  }, [isNew, picked]);
  const withText = (patch: CardPatch): CardPatch => {
    typing.cancel();
    return { ...edited(), ...patch };
  };

  const hidden = !session && Boolean(card.sessionId) && card.archived === false;
  const prUrls = session?.prUrls ?? card.prUrls ?? [];
  const state = session?.state;
  const picker = (
    <SessionPicker
      card={card}
      theme={theme}
      compact={compact}
      prompt={[shownTitle.trim(), shownBody.trim()].filter(Boolean).join("\n\n")}
      starting={starting}
      startOpen={startOpen}
      navigation={navigation}
      onPatch={onPatch}
      onPickProject={onPickProject}
      onStart={(patch, input) => onStart(withText(patch), input)}
      onSchedule={(patch, start) => onSchedule(withText(patch), start)}
    />
  );
  const facts: [string, ReactNode][] = [];
  if (session?.progress) facts.push(["진행", session.progress]);
  if (projectName) facts.push(["프로젝트", projectName]);
  if (session) facts.push(["레포", session.repo], ["마지막 활동", <Activity key="at" theme={theme} at={session.lastActivityAt} />]);
  if (children.length) facts.push(["하위 세션", `${children.length}개`]);
  if (session?.resumeAt) facts.push(["작업 예약", `${formatAt(session.resumeAt)}에 이어 함`]);
  if (session?.keep) facts.push(["계속하기", `${formatAt(session.keep.until)}까지${session.keep.paused ? " · 멈춤" : ""}`]);

  return (
    <>
      <View ref={head} style={{ gap: SPACE[2] }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], minHeight: controlHeight(compact) }}>
          <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
            {state ? (
              <StateText theme={theme} tone={state.tone} icon={state.icon} label={state.label} />
            ) : card.sessionId ? (
              <StateText theme={theme} tone="muted" label={hidden ? "숨은 워크스페이스 세션" : "보관된 세션"} />
            ) : (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>세션 없는 카드</Text>
            )}
            {card.scheduled || session?.scheduled ? <StatusBadge theme={theme} tone="muted" icon="CalendarClock" label="일정" /> : null}
          </View>
          {headRight}
        </View>
        <TitleInput
          theme={theme}
          value={shownTitle}
          autoFocus={isNew}
          onChange={(text) => {
            dirty.current.title = true;
            setTitle(text);
            typing.touch();
          }}
          onBlur={() => {
            typing.flush();
            // 비운 채 떠나면 원래 제목으로 돌아간다.
            if (!isNew && !title?.trim()) setTitle(null);
          }}
        />
      </View>
      {card.sessionId ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE[2] }}>
          {session || hidden ? (
            <Button theme={theme} compact={compact} variant="default" icon="MessageSquare" label="세션 열기" onPress={() => onOpen(session)} />
          ) : (
            <>
              <Button theme={theme} compact={compact} variant="default" icon="ArchiveRestore" label="보관 해제하고 이어 하기" onPress={() => card.sessionId && onReopen(card.sessionId)} />
              <Button theme={theme} compact={compact} variant="secondary" icon="MessageSquare" label="대화 보기" onPress={() => onOpen(session)} />
            </>
          )}
          {session
            ? servers.map((server) => (
                <Button
                  key={server.port}
                  theme={theme}
                  compact={compact}
                  variant="secondary"
                  icon="Globe"
                  label={String(server.port)}
                  accessibilityLabel={`localhost:${server.port} 브라우저로 열기`}
                  onPress={() => openInBrowser(navigation, { url: `http://localhost:${server.port}`, workspaceId: session.workspaceId, serverId: session.hostId })}
                />
              ))
            : null}
        </View>
      ) : null}
      <View style={{ gap: SPACE[2] }}>
        <Segmented
          theme={theme}
          compact={compact}
          value={card.column}
          options={columns.map((c) => ({ value: c.id, label: c.title }))}
          // 「완료」는 세션을 보관하므로 살아 있는 세션이면 한 번 더 묻는다.
          onChange={(id) => (id === card.column ? setConfirmDone(false) : id === "done" && session ? setConfirmDone(true) : onMove(id))}
        />
        {confirmDone && session && card.column !== "done" ? (
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: SPACE[2] }}>
            <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>「완료」로 옮기면 세션을 보관합니다</Text>
            <Button theme={theme} compact={compact} size="sm" variant="secondary" icon="Archive" label="옮기고 보관" onPress={() => (setConfirmDone(false), onMove("done"))} />
            <Button theme={theme} compact={compact} size="sm" variant="ghost" label="취소" onPress={() => setConfirmDone(false)} />
          </View>
        ) : null}
      </View>
      {card.sessionId && facts.length ? <Facts theme={theme} rows={facts} /> : null}
      {prUrls.length ? (
        <DetailBlock theme={theme} title="PR">
          {prUrls.map((url) => (
            <PrBlock key={url} url={url} theme={theme} />
          ))}
        </DetailBlock>
      ) : null}
      <View ref={pasteMarkdown} style={{ gap: SPACE[2] }}>
        <FieldLabel theme={theme} icon="AlignLeft" text="메모" />
        <FieldInput
          theme={theme}
          compact={compact}
          value={shownBody}
          onChangeText={(text) => {
            dirty.current.body = true;
            setBody(text);
            typing.touch();
          }}
          onBlur={typing.flush}
          multiline
          placeholder="자세한 내용, 링크, 할 일 목록"
          accessibilityLabel="메모"
        />
      </View>
      {card.sessionId ? null : (
        <View style={{ gap: SPACE[2] }}>
          <FieldLabel theme={theme} icon="Play" text="세션" />
          {picker}
        </View>
      )}
      <CardAttachments cardId={card.id} attachments={card.attachments ?? []} picked={picked} theme={theme} compact={compact} />
      {card.sessionId ? (
        <View style={{ gap: SPACE[2] }}>
          <View style={{ flexDirection: "row" }}>
            <Button theme={theme} compact={compact} size="sm" variant="ghost" icon={linking ? "ChevronUp" : "Link"} label="다른 세션으로 바꾸거나 새로 열기" onPress={() => setLinking((v) => !v)} />
          </View>
          {linking ? picker : null}
        </View>
      ) : null}
      {/* 살아 있는 세션의 카드는 지워도 동기화가 다시 올리므로 삭제를 감춘다(card-menu 와 같은 기준). */}
      {session ? null : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
          {confirmDelete ? (
            <>
              <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>이 카드를 지울까요?</Text>
              <Button
                theme={theme}
                compact={compact}
                variant="outline"
                danger
                icon="Trash2"
                label="지우기"
                onPress={() => {
                  typing.cancel();
                  onDelete();
                }}
              />
              <Button theme={theme} compact={compact} variant="ghost" label="취소" onPress={() => setConfirmDelete(false)} />
            </>
          ) : (
            <Button theme={theme} compact={compact} size="sm" variant="ghost" icon="Trash2" label="카드 삭제" onPress={() => setConfirmDelete(true)} />
          )}
        </View>
      )}
    </>
  );
}
