import { useAgent, useWorkspace, type PluginClientContext, type PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { useEffect } from "react";
import { useAgents } from "./core/hosts";
import { isRoutineLabels } from "../shared/contracts";
import { useIsUnarchived, usePending } from "./data";
import { agentState, pendingState, useAgo } from "./ui";
import { reportUse } from "./web";

/*
 * 「다음 차례」. 지금 세션에 답할 것이 없고 다른 세션이 나를 기다리면, 작성창 위에 그 세션 하나를 보이고 누르거나 ⌘⇧J 로 간다.
 * 순서는 사이드바 「내 차례」 와 같다(질문·권한은 오래 기다린 것부터, 그다음 에러, 확인 필요는 최근 활동부터). 하위 세션은 상위가 챙기므로 답을 기다릴 때만 넣는다.
 */

const ACTION = "next-turn";
const TITLE_MAX = 22;
/** 답을 이만큼 기다리면 알약에 기다린 시간을 적는다. 10분 넘게 걸린 답 72건 중 56건은 앱에서 다른 대화를 보던 때였다(2026-12-09~26). */
const LONG_WAIT_MS = 5 * 60_000;
/** 「내 차례」 화면의 작성창에서는 이 글로 알약을 찾아 감춘다(question-keys.ts CSS). */
export const PILL_HINT = "누르면 이 세션으로 갑니다";

type Listen = (type: string, listener: (event: { target: Field | null }) => void, capture: boolean) => void;
interface Field {
  blur?(): void;
  closest?(selector: string): unknown;
}
declare const document: { activeElement: Field | null; addEventListener: Listen; removeEventListener: Listen } | undefined;
const COMPOSER = "[data-composer-input]";

let goTo: (agentId: string, answering: boolean) => void = () => {};
/** 작성창(세션)마다 지금 보이는 다음 세션. 단축키가 포커스된 세션의 것을 쓴다. */
const nexts = new Map<string, { id: string; answering: boolean } | null>();

function go(next: { id: string; answering: boolean }) {
  reportUse("dispatch-board", "next-turn");
  goTo(next.id, next.answering);
}

/**
 * 답할 질문이 떠 있는 세션을 열면 작성창 포커스를 풀어 숫자키로 바로 고르게 한다(question-keys).
 * Paseo 는 세션을 연 뒤에도 한 번 더 포커스를 주므로 잠깐 지켜본다. 사용자가 누르거나 치면 바로 멈춘다.
 */
function releaseComposer() {
  const doc = typeof document === "undefined" ? undefined : document;
  if (!doc) return;
  const release = (field: Field | null) => void (field?.closest?.(COMPOSER) && field.blur?.());
  const onFocus = (event: { target: Field | null }) => release(event.target);
  const stop = () => {
    clearTimeout(timer);
    doc.removeEventListener("focusin", onFocus, true);
    for (const type of ["pointerdown", "keydown"]) doc.removeEventListener(type, stop, true);
  };
  const timer = setTimeout(stop, 1000);
  doc.addEventListener("focusin", onFocus, true);
  for (const type of ["pointerdown", "keydown"]) doc.addEventListener(type, stop, true);
  release(doc.activeElement);
}

export function NextTurnPill({ agentId }: PluginComposerPillItemProps) {
  const pending = usePending();
  const isUnarchived = useIsUnarchived();
  const busy = pending.has(agentId);
  const rank = (a: Parameters<typeof agentState>[0] & { id: string }) => (pending.has(a.id) ? 0 : agentState(a).rank);
  const groups = useAgents({
    where: (a) => {
      if (a.id === agentId || a.background || !isUnarchived(a)) return false;
      const r = rank(a);
      return r === 0 || (r <= 2 && !a.parentAgentId && !isRoutineLabels(a.labels));
    },
    orderBy: ["lastActivityAt", "desc"],
    groupBy: (a) => String(rank(a)),
  });
  const refs = [...groups].sort((a, b) => Number(a.key) - Number(b.key)).flatMap((g) => (g.key === "0" ? [...g.items].reverse() : g.items));
  const ref = refs[0] ?? null;
  const next = useAgent(ref ?? "", (a) => ({ id: a.id, title: a.title, workspace: a.workspace, state: agentState(a), since: pending.has(a.id) ? a.lastActivityAt : null }));
  const since = useAgo(next?.since);
  const workspace = useWorkspace(next?.workspace ?? "", (w) => w.title);

  const answering = ref !== null && pending.has(ref.id);
  useEffect(() => {
    nexts.set(agentId, ref && { id: ref.id, answering });
    return () => void nexts.delete(agentId);
  }, [agentId, ref?.id, answering]);

  if (busy || !next) return null;
  const waiting = pending.get(next.id)?.[0];
  const state = waiting ? pendingState(waiting.kind) : next.state;
  const title = workspace || next.title || "제목 없음";
  const wait = next.since && Date.now() - new Date(next.since).getTime() >= LONG_WAIT_MS ? `답 대기 ${since.replace(" 전", "")}` : "다음";
  const more = refs.length > 1 ? ` 외 ${refs.length - 1}` : "";
  return (
    <ComposerPill
      icon={state.icon}
      label={`${wait} · ${title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX)}…` : title}${more}`}
      title={`${state.label} · ${title}${waiting?.title ? `\n${waiting.title}` : ""}\n${PILL_HINT} (⌘/Ctrl+Shift+J)`}
      onPress={() => go({ id: next.id, answering })}
    />
  );
}

export function registerNextTurn(client: PluginClientContext): () => void {
  // 작성창에 포커스를 주면 Paseo 가 그 세션을 연다.
  goTo = (agentId, answering) => void client.composers({ agentId })[0]?.focus().then(() => answering && releaseComposer(), () => {});
  const removes = [
    client.addComposerPillItem({ id: "next-turn", title: "다음 차례", Component: NextTurnPill }),
    client.addAction({
      id: ACTION,
      title: "다음 차례 세션으로 가기",
      icon: "SkipForward",
      context: "agent",
      run: ({ agent }) => {
        const next = nexts.get(agent.id);
        if (next) go(next);
      },
    }),
    client.addKeybinding({ action: ACTION, combo: "Mod+Shift+J" }),
  ];
  return () => removes.forEach((remove) => void remove());
}
