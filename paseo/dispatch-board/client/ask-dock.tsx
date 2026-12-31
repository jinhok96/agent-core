import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent, useComposers, useRpc, type PluginClientContext, type PluginComposer, type PluginComposerPillItemProps, type PluginComposerPillPopoverProps } from "@getpaseo/plugin/client";
import { AgentChat, ComposerPill, Markdown, ScrollView, type AgentChatProps } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { useAgents } from "./core/hosts";
import { answerQuestion, ASK_CARD_KEY, cardIdsOf, getAskCard, LOST_QUESTION, pendingRequestsOf, setAskCardOpen, type AskCard, type AskQuestion } from "../shared/ask-dock";
import { getEditApprovals, type EditApprovalItem } from "../shared/edit-approval";
import { addDock, answerOf, askState, patchAsk, addOpenItem, seedAsk, splitLabel, useAskState, useFirstOpen, useHasDock } from "./ask-state";
import { isDrafting, startAskPlace, useAskPlace } from "./ask-place";
import { useFileChanges } from "./data";
import { DesignPane } from "./design-pick";
import { ApprovalPane } from "./edit-approval";
import { FormPane } from "./ask-form";
import { type Quote, QuoteList, quotesOf } from "./quote-dock";
import { Button, controlHeight, FieldInput, font, Icon, PLAIN_MONO, RADIUS, SPACE, TOUCH, WEIGHT } from "./ui";
import { chatTestId, DOCK_PREFIX, reportUse } from "./web";

/*
 * 답할 판: 세션이 기다리는 것(질문·도구 승인·시안 고르기·폼)에 답하는 자리(웹·데스크톱 전용).
 * 세션 탭에서는 작성창 자리(AskDockItem, 자리 잡기는 ask-place.ts), 플러그인이 띄운 대화에서는 대화 바로 아래(DockedChat)에 뜬다.
 * 대화를 위로 올려 읽어도 판은 남고, 답하거나 접으면 작성창이 돌아온다. 휴대폰 앱에서는 Paseo 질문 폼·승인 카드와 대화 안 카드로 답하고, 답 못 한 질문은 알약(LeftPill)에서 답한다.
 */

const DOCKS = Platform.OS === "web";

/** lost: 답하기 전에 다른 요청을 보내 사라진 질문. */
type DockItem = { id: string } & ({ kind: "question"; questions: AskQuestion[]; lost?: boolean; maybe?: boolean } | { kind: "tool"; item: EditApprovalItem } | Exclude<AskCard, { kind: "question" }>);

/** 세션이 띄운 카드(시안·폼)나 답 못 한 질문의 내용. */
function useCard(id: string | null) {
  const getCard = useRpc(getAskCard);
  return useQuery({ queryKey: ["ask-card", id], queryFn: () => getCard({ id: id! }), enabled: id !== null, staleTime: Infinity }).data?.card;
}

function useDockItems(agentId: string): DockItem[] {
  const refs = useAgents({ where: (a) => a.id === agentId });
  const cardId = useAgent(refs[0] ?? "", (a) => cardIdsOf(a.metadata).card) ?? null;
  const leftId = useAgent(refs[0] ?? "", (a) => cardIdsOf(a.metadata).left) ?? null;
  const pending = pendingRequestsOf(useAgent(refs[0] ?? "", (a) => ({ pendingPermissions: a.pendingPermissions })));
  const waitingTool = DOCKS && pending.some((p) => p.kind === "tool");
  const getApprovals = useRpc(getEditApprovals);
  useFileChanges("attention", ["edit-approval"]);
  const approvals = useQuery({ queryKey: ["edit-approval", agentId, pending.map((p) => p.requestId).join()], queryFn: () => getApprovals({ agentId }), enabled: waitingTool });
  const card = useCard(DOCKS ? cardId : null);
  const left = useCard(DOCKS ? leftId : null);
  return useMemo(() => {
    if (!DOCKS) return [];
    const items: DockItem[] = [];
    for (const p of pending) if (p.questions) items.push({ id: p.requestId, kind: "question", questions: p.questions });
    if (waitingTool) for (const item of approvals.data?.items ?? []) if (pending.some((p) => p.requestId === item.requestId)) items.push({ id: item.requestId, kind: "tool", item });
    if (cardId && card && card.kind !== "question") items.push({ id: cardId, ...card });
    if (leftId && left?.kind === "question" && !items.some((i) => i.kind === "question")) items.push({ id: leftId, kind: "question", questions: left.card.questions, lost: true, maybe: left.card.maybe });
    return items;
    // pending 은 그릴 때마다 새 배열이라 내용으로 비교한다.
  }, [JSON.stringify(pending), waitingTool, approvals.data, cardId, card, leftId, left]);
}

let composersOf: PluginClientContext["composers"] | null = null;
/** 지금 답할 항목과 그 상태. 그 세션에 보낼 글을 쓰던 중에 처음 온 항목은 접은 채 시작한다. */
function useOpenItem(agentId: string, items: DockItem[]) {
  const item = useFirstOpen(items);
  if (item) seedAsk(item.id, () => ({ collapsed: (item.kind === "question" && item.lost) || isDrafting(agentId, composersOf !== null && composersOf({ focused: true })[0] === composersOf({ agentId })[0]) }));
  const [state] = useAskState(item?.id ?? "");
  return [item, state] as const;
}

/** 사용 기록은 첫 쉼표 앞을 남기지 않는다. 질문·선택지 글이 기록에 들어가지 않게 이 꼴로 쓴다. */
export const labelOf = (content: string, action: string) => `${content.replace(/,\s*/g, " ")}, ${action}`;

/** 판 하나가 그리는 부품이 함께 받는 것. */
export interface PaneProps {
  id: string;
  agentId: string;
  theme: PluginTheme;
  compact: boolean;
  /** 제목 줄 오른쪽 단추(접기 등). */
  tools: ReactNode;
}

export function IconButton({ theme, compact, name, label, onPress }: { theme: PluginTheme; compact: boolean; name: string; label: string; onPress(): void }) {
  const size = controlHeight(compact, "sm");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      {...({ title: label } as object)}
      onPress={onPress}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ width: size, height: size, alignItems: "center", justifyContent: "center", borderRadius: RADIUS.md, backgroundColor: hovered ? theme.colors.surface2 : "transparent" })}
    >
      <Icon name={name} size={16} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

/** 판 제목 줄: 왼쪽 내용, 오른쪽 접기·닫기. */
export function PaneHead({ theme, icon, title, meta, tools }: { theme: PluginTheme; icon: string; title: string; meta?: ReactNode; tools: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
      <Icon name={icon} size={16} color={theme.colors.accent} />
      <Text numberOfLines={2} accessibilityRole="header" style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).body, lineHeight: Math.round(font(theme).body * 1.45), fontWeight: WEIGHT.medium }}>
        {title}
      </Text>
      {meta}
      {tools}
    </View>
  );
}

/** 판 맨 아래 줄: 글 입력칸과 단추. Enter 는 보내기, Shift+Enter 는 줄바꿈. onEnter 가 없으면 Enter 도 줄바꿈이다. */
export function PaneBar({ theme, compact, value, placeholder, onChange, onEnter, error, children }: { theme: PluginTheme; compact: boolean; value: string; placeholder: string; onChange(text: string): void; onEnter?(): void; error?: string | null; children: ReactNode }) {
  return (
    <View style={{ gap: SPACE[1.5] }}>
      {error ? <Text style={{ color: theme.colors.statusDanger, fontSize: font(theme).meta }}>{error}</Text> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "flex-end", gap: SPACE[2] }}>
        <FieldInput
          theme={theme}
          compact={compact}
          multiline
          value={value}
          placeholder={placeholder}
          accessibilityLabel={placeholder}
          onChangeText={onChange}
          onKeyPress={(event) => {
            const e = event.nativeEvent as unknown as { key: string; shiftKey?: boolean; isComposing?: boolean };
            if (!onEnter || e.key !== "Enter" || e.shiftKey || e.isComposing) return;
            event.preventDefault();
            onEnter();
          }}
          style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160, minHeight: controlHeight(compact), paddingVertical: SPACE[1.5], lineHeight: 20, resize: "none" }}
        />
        <View style={{ flexDirection: "row", gap: SPACE[2] }}>{children}</View>
      </View>
    </View>
  );
}

/** 누를 수 없을 때 흐리게 두는 단추. */
export function PaneButton({ disabled = false, ...props }: Parameters<typeof Button>[0] & { disabled?: boolean }) {
  return (
    <View pointerEvents={disabled ? "none" : "auto"} aria-disabled={disabled} style={{ opacity: disabled ? 0.45 : 1 }}>
      <Button {...props} />
    </View>
  );
}

/** 긴 미리보기는 PREVIEW_LINES 줄까지만 보이고 펼친다. 선택지들이 한눈에 들어오게. */
const PREVIEW_LINES = 12;
function OptionPreview({ theme, compact, name, text }: { theme: PluginTheme; compact: boolean; name: string; text: string }) {
  const [open, setOpen] = useState(false);
  const lines = text.trimEnd().split("\n").length;
  const manyLines = lines > PREVIEW_LINES + 2;
  // 줄바꿈 없이 길어도 접는다.
  const long = manyLines || text.length > 900;
  return (
    <View style={{ alignItems: "flex-start", gap: SPACE[1], marginTop: SPACE[1] }}>
      {/* 여백을 글에 두면 줄인 글의 다음 줄이 여백에 비친다. */}
      <View style={{ alignSelf: "stretch", padding: SPACE[2], borderRadius: RADIUS.md, backgroundColor: theme.colors.surface0 }}>
        <Text numberOfLines={long && !open ? PREVIEW_LINES : undefined} style={{ color: theme.colors.foreground, fontFamily: PLAIN_MONO, fontSize: font(theme).meta }}>
          {text}
        </Text>
      </View>
      {long ? <Button theme={theme} compact={compact} size="sm" variant="ghost" icon={open ? "ChevronUp" : "ChevronDown"} label={open ? "줄여 보기" : manyLines ? `나머지 ${lines - PREVIEW_LINES}줄 보기` : "모두 보기"} accessibilityLabel={labelOf(name, open ? "미리보기 줄여 보기" : "미리보기 모두 보기")} onPress={() => setOpen(!open)} /> : null}
    </View>
  );
}

function OptionRow({ theme, compact, index, label, description, preview, multi, chosen, sendLabel, onPick, onSend }: { theme: PluginTheme; compact: boolean; index: number; label: string; description?: string; preview?: string; multi: boolean; chosen: boolean; sendLabel: string; onPick(): void; onSend(): void }) {
  const { name, recommended } = splitLabel(label);
  // dataSet 은 RN Web 전용 prop 이라 RN 타입에 없다(ask-place.ts 의 CSS 가 읽는다).
  const mark = { dataSet: { dbAskRow: "1" } } as object;
  const sendMark = { dataSet: { dbAskSend: "1" } } as object;
  return (
    <Pressable
      {...mark}
      testID="db-ask-option"
      accessibilityRole={multi ? "checkbox" : "radio"}
      aria-checked={chosen}
      accessibilityLabel={labelOf(name, "고르기")}
      onPress={onPick}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE[3],
        paddingHorizontal: SPACE[3],
        paddingVertical: SPACE[2],
        borderRadius: RADIUS.lg,
        backgroundColor: chosen || hovered ? theme.colors.surface2 : "transparent",
      })}
    >
      <View
        style={{
          width: 22,
          height: 22,
          alignItems: "center",
          justifyContent: "center",
          alignSelf: "flex-start",
          marginTop: 1,
          borderRadius: multi ? RADIUS.md : RADIUS.full,
          borderWidth: 1,
          borderColor: chosen ? theme.colors.accent : theme.colors.border,
          backgroundColor: chosen ? theme.colors.accent : "transparent",
        }}
      >
        {chosen ? <Icon name="Check" size={14} color={theme.colors.accentForeground} /> : <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{index + 1}</Text>}
      </View>
      <View style={{ flex: 1, gap: SPACE[0.5] }}>
        <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body, lineHeight: Math.round(font(theme).body * 1.5), fontWeight: WEIGHT.medium }}>
          {name}
          {recommended ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, fontWeight: WEIGHT.normal }}>{"  · 추천"}</Text> : null}
        </Text>
        {description ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta + 1, lineHeight: Math.round((font(theme).meta + 1) * 1.45) }}>{description}</Text> : null}
        {preview ? <OptionPreview theme={theme} compact={compact} name={name} text={preview} /> : null}
      </View>
      {multi ? null : (
        <View {...sendMark}>
          <Button theme={theme} compact={compact} size="sm" variant="default" label={sendLabel} accessibilityLabel={labelOf(name, sendLabel)} onPress={onSend} />
        </View>
      )}
    </Pressable>
  );
}

function QuestionPane({ id, agentId, theme, compact, tools, questions }: PaneProps & { questions: AskQuestion[] }) {
  const answer = useRpc(answerQuestion);
  const [state, patch] = useAskState(id);
  const step = Math.min(state.step, questions.length - 1);
  const question = questions[step];
  const picks = state.picks[step] ?? [];
  const typed = state.texts[step] ?? "";
  const answers = (picked = state.picks) => questions.map((q, i) => answerOf(q, picked[i], state.texts[i]));
  /** 이 질문 말고 아직 답하지 않은 질문. 뒤쪽부터 찾고 없으면 앞으로 돌아간다. */
  const rest = (given: (string | null)[]) => [...questions.keys()].map((i) => (step + 1 + i) % questions.length).find((i) => i !== step && given[i] === null);
  const next = rest(answers());
  const sendLabel = next === undefined ? "보내기" : "다음 질문";

  const pick = (index: number) => {
    const has = picks.includes(index);
    patch({ picks: { ...state.picks, [step]: question.multiSelect ? (has ? picks.filter((i) => i !== index) : [...picks, index].sort((a, b) => a - b)) : has ? [] : [index] }, error: null });
  };
  const send = (index?: number) => {
    const picked = index === undefined ? state.picks : { ...state.picks, [step]: [index] };
    const given = answers(picked);
    if (given[step] === null) return;
    const to = rest(given);
    if (to !== undefined) return patch({ picks: picked, step: to });
    patch({ picks: picked, sent: true, error: null });
    reportUse("dispatch-board", index === undefined ? "ask-send" : "ask-send-row");
    answer({ agentId, requestId: id, answers: Object.fromEntries(questions.map((q, i) => [q.question, given[i] ?? ""])) }).catch((e: unknown) => patch({ sent: false, error: e instanceof Error ? e.message : String(e) }));
  };
  const skip = () => {
    patch({ sent: true, error: null });
    reportUse("dispatch-board", "ask-skip");
    answer({ agentId, requestId: id, answers: null }).catch((e: unknown) => patch({ sent: false, error: e instanceof Error ? e.message : String(e) }));
  };
  const ready = answers()[step] !== null;
  const textual = question.allowOther;
  // 펴도 앞에 못 한 답인 줄 알게 한다(새 질문처럼 보이지 않게).
  const lost = id.startsWith(LOST_QUESTION);
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
        {questions.length > 1 ? (
          <View accessibilityRole="tablist" style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", gap: SPACE[1] }}>
            {questions.map((q, i) => {
              const done = answers()[i] !== null;
              const here = i === step;
              return (
                <Pressable
                  key={q.question}
                  testID="db-ask-step"
                  accessibilityRole="tab"
                  aria-selected={here}
                  accessibilityLabel={labelOf(q.header, `${i + 1}번 질문${done ? " 답함" : ""}`)}
                  onPress={() => patch({ step: i })}
                  style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: "row", alignItems: "center", gap: SPACE[1], height: controlHeight(compact, "sm"), paddingHorizontal: SPACE[2], borderRadius: RADIUS.lg, backgroundColor: here || hovered ? theme.colors.surface2 : "transparent" })}
                >
                  {done ? <Icon name="Check" size={14} color={theme.colors.statusSuccess} /> : <Text style={{ width: 14, textAlign: "center", color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{i + 1}</Text>}
                  <Text style={{ color: here ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: font(theme).body, fontWeight: here ? WEIGHT.medium : WEIGHT.normal }}>{q.header}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : (
          <>
            <Icon name="MessageCircleQuestion" size={16} color={theme.colors.accent} />
            <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: font(theme).body }}>
              {`${DOCKS && lost ? "답 못 한 질문 · " : ""}${question.header}`}
            </Text>
          </>
        )}
        <Button theme={theme} compact={compact} size="sm" variant="ghost" label="답하지 않음" onPress={skip} />
        {tools}
      </View>
      <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: SPACE[2] }}>
        <View style={{ paddingHorizontal: SPACE[1] }}>
          {DOCKS && lost && questions.length > 1 ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>답 못 한 질문</Text> : null}
          <Markdown>{question.question}</Markdown>
        </View>
        <View accessibilityRole={question.multiSelect ? undefined : "radiogroup"} style={{ gap: SPACE[0.5] }}>
          {question.options.map((option, i) => (
            <OptionRow key={option.label} theme={theme} compact={compact} index={i} {...option} multi={question.multiSelect} chosen={picks.includes(i)} sendLabel={sendLabel} onPick={() => pick(i)} onSend={() => send(i)} />
          ))}
        </View>
      </ScrollView>
      {textual ? (
        <PaneBar
          theme={theme}
          compact={compact}
          value={typed}
          placeholder={question.placeholder ?? (question.options.length ? "직접 쓰거나 고른 답에 덧붙이기" : "답 쓰기")}
          onChange={(text) => patch({ texts: { ...state.texts, [step]: text }, error: null })}
          onEnter={() => send()}
          error={state.error}
        >
          <View testID="db-ask-primary" aria-disabled={!ready}>
            <PaneButton theme={theme} compact={compact} variant={ready ? "default" : "secondary"} disabled={!ready} label={sendLabel} onPress={() => send()} />
          </View>
        </PaneBar>
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: SPACE[2] }}>
          {state.error ? <Text style={{ flex: 1, color: theme.colors.statusDanger, fontSize: font(theme).meta }}>{state.error}</Text> : null}
          <View testID="db-ask-primary" aria-disabled={!ready}>
            <PaneButton theme={theme} compact={compact} variant={ready ? "default" : "secondary"} disabled={!ready} label={sendLabel} onPress={() => send()} />
          </View>
        </View>
      )}
    </>
  );
}

const titleOf = (item: DockItem) =>
  item.kind === "question" ? `${item.lost ? (item.maybe ? "답하셨나요? · " : `답 못 한 질문${item.questions.length > 1 ? ` ${item.questions.length}개` : ""} · `) : ""}${item.questions[0].question}` : item.kind === "design" ? item.card.question : item.kind === "form" ? item.card.title : `${item.item.tool} 허용할까요?`;
const ICON = { question: "MessageCircleQuestion", tool: "ShieldQuestion", design: "Columns3", form: "ClipboardList" } as const;

/**
 * 대화 안 시안·폼 카드가 쓴다. 답할 판이 있는 화면이 아니면 null(카드에서 바로 답한다).
 * 판에 떠 있지 않으면(닫았거나 다른 말을 보냈다) reopen 으로 다시 올린다.
 */
export function useAskCardRow(agentId: string, card: AskCard): { reopen: (() => void) | null } | null {
  const has = useHasDock(agentId);
  const refs = useAgents({ where: (a) => a.id === agentId });
  const current = useAgent(refs[0] ?? "", (a) => a.metadata[ASK_CARD_KEY]) === card.card.id;
  const setOpen = useRpc(setAskCardOpen);
  // 행이 가진 내용을 판에 넘겨 서버에서 다시 읽기를 기다리지 않게 한다. 14일이 지나 서버 쪽 내용이 지워졌어도 판이 뜬다.
  const query = useQueryClient();
  const key = ["ask-card", card.card.id];
  const known = useQuery<{ card: AskCard | null }>({ queryKey: key, enabled: false }).data?.card;
  useEffect(() => {
    if (DOCKS && !known) query.setQueryData(key, { card });
  }, [known, card.card.id]);
  if (!DOCKS || !has) return null;
  return { reopen: current ? null : () => (patchAsk(card.card.id, { sent: false, collapsed: false }), void setOpen({ agentId, card, open: true })) };
}

/** inset: 플러그인이 띄운 대화 아래에서 둘레를 띄운다. */
/** 채팅으로 이미 답한 것 같은 질문을 치운다. */
function AnsweredButton({ theme, compact, agentId, id }: { theme: PluginTheme; compact: boolean; agentId: string; id: string }) {
  const answer = useRpc(answerQuestion);
  return (
    <Button
      theme={theme}
      compact={compact}
      size="sm"
      variant="ghost"
      label="답했음"
      onPress={() => {
        patchAsk(id, { sent: true });
        answer({ agentId, requestId: id, answers: null }).catch(() => patchAsk(id, { sent: false }));
      }}
    />
  );
}

export function AskDock({ agentId, theme, compact, items, inset = false }: { agentId: string; theme: PluginTheme; compact: boolean; items: DockItem[]; inset?: boolean }) {
  useEffect(() => addDock(agentId), [agentId]);
  const composer = useComposers({ agentId })[0];
  const quotes = quotesOf(composer);
  if (!items.length && !quotes.length) return null;
  return <Dock key={agentId} agentId={agentId} theme={theme} compact={compact || TOUCH} items={items} composer={composer} quotes={quotes} inset={inset} />;
}

function Dock({ agentId, theme, compact, items, composer, quotes, inset }: { agentId: string; theme: PluginTheme; compact: boolean; items: DockItem[]; composer: PluginComposer | undefined; quotes: readonly Quote[]; inset: boolean }) {
  const ref = useRef<View>(null);
  const [item, state] = useOpenItem(agentId, items);
  const kinds = [...new Set(items.map((i) => i.kind))].join(" ");
  const expanded = item !== null && !state.collapsed;
  const openId = expanded ? item.id : null;
  useEffect(() => (openId ? addOpenItem(agentId, openId) : undefined), [agentId, openId]);
  const quoting = !expanded && composer !== undefined && quotes.length > 0;
  useAskPlace(ref, { kinds, expanded, wide: expanded && item.kind === "design", quoting: quoting ? quotes.length : 0 });
  // 보낸 뒤 요청이 풀릴 때까지는 Paseo 카드가 되살아나 보이지 않게 자리만 남긴다.
  if (!item && !quoting) return <View ref={ref} testID={DOCK_PREFIX + agentId} style={{ display: "none" }} />;
  return (
    <View ref={ref} testID={DOCK_PREFIX + agentId} style={{ order: 1, flexBasis: "100%", minWidth: 0, flexShrink: 1, minHeight: 0, gap: SPACE[2], ...(inset ? { paddingHorizontal: SPACE[2], paddingBottom: SPACE[2] } : null) } as object}>
      {item ? <AskCardView agentId={agentId} theme={theme} compact={compact} item={item} collapsed={state.collapsed} left={items.filter((i) => !askState(i.id).sent).length - 1} /> : null}
      {quoting ? <QuoteList theme={theme} compact={compact} composer={composer} quotes={quotes} /> : null}
    </View>
  );
}

function AskCardView({ agentId, theme, compact, item, collapsed, left }: { agentId: string; theme: PluginTheme; compact: boolean; item: DockItem; collapsed: boolean; left: number }) {
  const setOpen = useRpc(setAskCardOpen);
  const collapse = (collapsed: boolean) => {
    patchAsk(item.id, { collapsed });
    reportUse("dispatch-board", collapsed ? "ask-collapse" : "ask-expand");
  };
  const tools = (
    <>
      {left > 0 ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{`다음 ${left}개`}</Text> : null}
      <IconButton theme={theme} compact={compact} name="ChevronDown" label="접고 작성창 쓰기" onPress={() => collapse(true)} />
      {item.kind === "design" || item.kind === "form" ? (
        <IconButton
          theme={theme}
          compact={compact}
          name="X"
          label="답하지 않고 닫기"
          onPress={() => {
            const { id, kind, card } = item;
            patchAsk(id, { sent: true });
            setOpen({ agentId, card: { kind, card } as AskCard, open: false }).then(
              () => patchAsk(id, { sent: false }),
              (e: unknown) => patchAsk(id, { sent: false, error: e instanceof Error ? e.message : String(e) }),
            );
          }}
        />
      ) : null}
    </>
  );
  // dataSet 은 RN Web 전용 prop 이라 RN 타입에 없다(ask-place.ts 의 CSS 와 question-keys.ts 가 읽는다).
  const mark = { dataSet: { dbDock: item.kind } } as object;
  const frame = { borderWidth: 1, borderColor: theme.colors.accent, borderRadius: 16, backgroundColor: theme.colors.surface1 } as const;
  if (collapsed)
    return (
      <Pressable
        testID="db-ask-collapsed"
        accessibilityRole="button"
        accessibilityLabel={labelOf(titleOf(item), "펴서 답하기")}
        onPress={() => collapse(false)}
        style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ ...frame, flexDirection: "row", alignItems: "center", gap: SPACE[2], minHeight: controlHeight(compact) + 8, paddingHorizontal: SPACE[4], backgroundColor: hovered ? theme.colors.surface2 : theme.colors.surface1 })}
      >
        <Icon name={ICON[item.kind]} size={16} color={theme.colors.accent} />
        <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).body }}>
          {titleOf(item).replace(/\s+/g, " ")}
        </Text>
        {item.kind === "question" && item.maybe ? (
          <AnsweredButton theme={theme} compact={compact} agentId={agentId} id={item.id} />
        ) : null}
        <View style={{ paddingHorizontal: SPACE[3], paddingVertical: SPACE[1], borderRadius: RADIUS.full, backgroundColor: theme.colors.accent }}>
          <Text style={{ color: theme.colors.accentForeground, fontSize: font(theme).meta + 1, fontWeight: WEIGHT.medium }}>답하기</Text>
        </View>
      </Pressable>
    );
  const pane = { id: item.id, agentId, theme, compact, tools };
  return (
    <View testID="db-ask-card" {...mark} style={{ ...frame, flexShrink: 1, minHeight: 0, gap: SPACE[3], paddingHorizontal: SPACE[4], paddingVertical: SPACE[3], boxShadow: "0 -8px 24px rgba(0, 0, 0, 0.06)" }}>
      {item.kind === "question" ? (
        <QuestionPane {...pane} questions={item.questions} />
      ) : item.kind === "tool" ? (
        <ApprovalPane {...pane} item={item.item} />
      ) : item.kind === "design" ? (
        <DesignPane {...pane} card={item.card} />
      ) : (
        <FormPane {...pane} card={item.card} />
      )}
    </View>
  );
}

/** 세션 탭: 작성창 위 알약 줄 자리에 판을 그린다. */
function AskDockItem({ agentId, theme, layout }: PluginComposerPillItemProps) {
  const items = useDockItems(agentId);
  return <AskDock agentId={agentId} theme={theme} compact={layout.compact} items={items} />;
}

/** 0.20 미만 앱에는 AgentChat 이 없다. */
export const CAN_CHAT = Boolean(AgentChat);

/** 플러그인이 띄운 대화와 그 아래의 답할 판. 판을 편 동안에는 작성창을 두지 않는다. */
export function DockedChat({ agentId, hostId, composer, theme, compact }: { agentId: string; hostId?: string; composer?: AgentChatProps["composer"]; theme: PluginTheme; compact: boolean }) {
  const items = useDockItems(agentId);
  const [item, state] = useOpenItem(agentId, items);
  const mark = { dataSet: { dbAskHost: "1" } } as object;
  return (
    <View {...mark} style={{ flex: 1, minHeight: 0 }}>
      <View style={{ flex: 1, minHeight: 0 }}>
        <AgentChat agentId={agentId} hostId={hostId} composer={item && !state.collapsed ? false : composer} testID={chatTestId(agentId)} />
      </View>
      {/* 접은 판·인용은 작성창과 위아래를 바꿔 앉으므로(ask-place.ts) 이 칸이 작성창 위를 덮는다. 누름은 안쪽 판만 받는다. */}
      <View pointerEvents="box-none" style={{ flexShrink: 1, minHeight: 0, maxHeight: "88%" }}>
        <AskDock agentId={agentId} theme={theme} compact={compact} items={items} inset />
      </View>
    </View>
  );
}

function LeftPopover({ agentId, theme, layout, close }: PluginComposerPillPopoverProps) {
  const id = useAgent(agentId, (a) => cardIdsOf(a.metadata).left) ?? null;
  const card = useCard(id);
  useEffect(() => {
    if (!id) close();
  }, [id]);
  return id && card?.kind === "question" ? (
    <View style={{ flexShrink: 1, gap: SPACE[3], paddingHorizontal: SPACE[3], paddingBottom: SPACE[3] }}>
      <QuestionPane id={id} agentId={agentId} theme={theme} compact={layout.compact} tools={card.card.maybe ? <AnsweredButton theme={theme} compact={layout.compact} agentId={agentId} id={id} /> : null} questions={card.card.questions} />
    </View>
  ) : null;
}

/** 휴대폰 앱: 자리를 비운 사이 남긴 질문을 작성창 알약에서 연다. 알약 줄 맨 앞에 두려고 다른 알약보다 먼저 등록한다. */
function LeftPill({ agentId, openPopover }: PluginComposerPillItemProps) {
  const id = useAgent(agentId, (a) => cardIdsOf(a.metadata).left) ?? null;
  const card = useCard(id);
  if (card?.kind !== "question") return null;
  return <ComposerPill icon="MessageCircleQuestion" label={`답 못 한 질문 ${card.card.questions.length}`} onPress={() => (reportUse("dispatch-board", "left-open"), openPopover(LeftPopover))} />;
}

export function registerLeftPill(client: PluginClientContext) {
  if (!DOCKS) client.addComposerPillItem({ id: "left-question", title: "답 못 한 질문", Component: LeftPill });
}

export function registerAskDock(client: PluginClientContext) {
  if (!DOCKS) {
    return () => {};
  }
  composersOf = (selector) => client.composers(selector);
  const stopPlace = startAskPlace();
  // 알약 줄 맨 앞이 아니어도 판은 줄 아래로 내려간다(order, ask-place.ts).
  const remove = client.addComposerPillItem({ id: "ask-dock", title: "답할 판", Component: AskDockItem });
  return () => {
    stopPlace();
    void remove();
  };
}
