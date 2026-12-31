import { useRpc, type PluginClientContext, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { HtmlFrame, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import { useWindowDimensions, View } from "react-native";
import { ASK_FORM_KIND, askFormCard, submitAskForm, type AskFormCard } from "../shared/ask-form";
import { formDocument } from "./ask-form-kit";
import { PaneBar, PaneButton, PaneHead, useAskCardRow, type PaneProps } from "./ask-dock";
import { useAskState } from "./ask-state";
import { ChatCard } from "./chat-card";
import { Button } from "./ui";
import { reportUse } from "./web";

/*
 * 질문 폼(대화 행은 ask_form 도구가 붙인다, server/ask-form.ts). 웹·데스크톱은 답할 판의 FormPane 에서, 휴대폰 앱은 대화 안 카드에서 채운다.
 * 「보내기」를 누르면 프레임에 값을 모으게 하고(collect), 받은 값을 서버가 세션에 「[폼 응답] …」 메시지로 보낸다.
 * 보낸 카드는 프레임이 준비되면 보낸 값을 채우고 잠근다(fill).
 */

const FRAME = { min: 80, max: 900 };

type FrameMessage = { askForm?: string; values?: AskFormCard["submitted"]; message?: string } | null;

/** 보내기 전에 쓰던 값. 접거나 다른 질문이 먼저 뜨거나 화면을 옮겨 프레임이 사라져도 다시 채운다. */
const drafts = new Map<string, NonNullable<AskFormCard["submitted"]>>();

/** 폼 프레임. collect 를 부르면 값을 모아 onValues 로 넘긴다. 보낸 폼(submitted)은 값을 채워 잠근다. */
function useFormFrame({ card, theme, max, onValues, onError }: { card: AskFormCard; theme: PluginTheme; max: number; onValues(values: NonNullable<AskFormCard["submitted"]>): void; onError(message: string): void }) {
  const frame = useRef<HtmlFrameHandle>(null);
  // 프레임이 문서를 다시 불러올 때(테마 변경 등)마다 올라가, 보낸 값 채우기·잠금을 다시 보낸다.
  const [ready, setReady] = useState(0);
  const html = useMemo(() => formDocument(card.html, theme), [card.html, theme]);
  useEffect(() => {
    if (!ready) return;
    const draft = drafts.get(card.id);
    if (card.submitted) frame.current?.postMessage({ askForm: "fill", values: card.submitted });
    else if (draft) frame.current?.postMessage({ askForm: "restore", values: draft });
  }, [ready, card.id, card.submitted]);
  const onMessage = (raw: unknown) => {
    const m = raw as FrameMessage;
    if (m?.askForm === "ready") setReady((n) => n + 1);
    else if (m?.askForm === "invalid") onError(m.message ?? "입력을 확인하세요.");
    else if (m?.askForm === "draft" && m.values) drafts.set(card.id, m.values);
    else if (m?.askForm === "values" && m.values) onValues(m.values);
  };
  return {
    ready: ready > 0,
    collect: () => frame.current?.postMessage({ askForm: "collect" }),
    view: <HtmlFrame ref={frame} html={html} autoHeight={{ min: FRAME.min, max }} onMessage={onMessage} onError={(e) => e.type === "script" && onError(`폼 스크립트 오류: ${e.message}`)} />,
  };
}

/** 답할 판의 폼. */
export function FormPane({ id, agentId, theme, compact, tools, card }: PaneProps & { card: AskFormCard }) {
  const submit = useRpc(submitAskForm);
  const [state, patch] = useAskState(id);
  const { height } = useWindowDimensions();
  const note = state.texts[0] ?? "";
  const form = useFormFrame({
    card,
    theme,
    max: Math.max(160, Math.round(height * 0.62) - 140),
    onError: (error) => patch({ error }),
    onValues: (values) => {
      patch({ sent: true, error: null });
      reportUse("dispatch-board", "ask-form");
      submit({ agentId, card, values, note }).catch((e: unknown) => patch({ sent: false, error: e instanceof Error ? e.message : String(e) }));
    },
  });
  const send = () => {
    if (!form.ready) return;
    patch({ error: null });
    form.collect();
  };
  return (
    <>
      <PaneHead theme={theme} icon="ClipboardList" title={card.title} tools={tools} />
      <View style={{ flexShrink: 1, minHeight: 0 }}>{form.view}</View>
      <PaneBar theme={theme} compact={compact} value={note} placeholder="덧붙일 말" onChange={(text) => patch({ texts: { 0: text }, error: null })} onEnter={send} error={state.error}>
        <PaneButton theme={theme} compact={compact} variant="default" disabled={!form.ready} label="보내기" onPress={send} />
      </PaneBar>
    </>
  );
}

/** 대화 안 카드. 판이 있는 화면에서는 한 줄로 줄이고, 휴대폰 앱에서는 카드에서 바로 채운다. */
function AskFormView({ item, theme, agentId, layout }: PluginTimelineItemProps<AskFormCard>) {
  const card = item.data;
  const docked = useAskCardRow(agentId, { kind: "form", card });
  const [shown, setShown] = useState(false);
  if (card.submitted)
    return (
      <ChatCard theme={theme} icon="ClipboardList" title={card.title} right={<Button theme={theme} compact={layout.compact} size="sm" variant="ghost" icon={shown ? "ChevronUp" : "ChevronDown"} label={shown ? "접기" : "보낸 값 보기"} onPress={() => setShown(!shown)} />}>
        {shown ? <SentForm card={card} theme={theme} /> : null}
      </ChatCard>
    );
  if (docked)
    return (
      <ChatCard
        theme={theme}
        icon="ClipboardList"
        title={card.title}
        right={docked.reopen ? <Button theme={theme} compact={layout.compact} size="sm" label="채우기" onPress={docked.reopen} /> : null}
        note={docked.reopen ? "아직 답하지 않았습니다." : "아래에서 채웁니다."}
      />
    );
  return <InlineForm card={card} theme={theme} agentId={agentId} compact={layout.compact} />;
}

function SentForm({ card, theme }: { card: AskFormCard; theme: PluginTheme }) {
  return useFormFrame({ card, theme, max: FRAME.max, onValues: () => {}, onError: () => {} }).view;
}

function InlineForm({ card, theme, agentId, compact }: { card: AskFormCard; theme: PluginTheme; agentId: string; compact: boolean }) {
  const submit = useRpc(submitAskForm);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useFormFrame({
    card,
    theme,
    max: FRAME.max,
    onError: (message) => {
      setSending(false);
      setError(message);
    },
    onValues: (values) =>
      void submit({ agentId, card, values })
        .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
        .finally(() => setSending(false)),
  });
  const send = () => {
    setSending(true);
    setError(null);
    form.collect();
  };
  return (
    <ChatCard theme={theme} icon="ClipboardList" title={card.title} error={error} actions={<PaneButton theme={theme} compact={compact} variant="default" disabled={!form.ready || sending} label={sending ? "보내는 중…" : "보내기"} onPress={send} />}>
      {form.view}
    </ChatCard>
  );
}

export function registerAskForm(client: PluginClientContext) {
  const removeRenderer = client.addTimelineRenderer({ kind: ASK_FORM_KIND, version: 1, schema: askFormCard, Component: AskFormView });
  return () => void removeRenderer();
}
