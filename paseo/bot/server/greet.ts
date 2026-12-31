import type { BotAction, Greeting, News, Waiting } from "../shared/contracts";

/** 이만큼 비웠다 와야 「오셨다」고 한다. */
export const AWAY_MS = 10 * 60_000;
/** 퇴근 인사를 시작하는 시각(분). */
export const EVENING = 18 * 60 + 30;
const MORNING = [5 * 60, 12 * 60] as const;

export const dayOf = (now: Date) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
const minuteOf = (now: Date) => now.getHours() * 60 + now.getMinutes();

export interface Routine {
  agentId: string;
  title: string;
  at: number;
  /** 루틴 결과 판정. 판정 전이면 null. */
  kind: "stuck" | "read" | "quiet" | null;
  line: string;
}

const count = (parts: (string | false)[]) => parts.filter(Boolean).join(", ");
const open = (label: string, agentId: string): BotAction => ({ type: "open", label, agentId });

/** 아침 첫인사: 밤사이 돈 루틴 가운데 볼 것과 답을 기다리는 세션. */
export function morning(routines: readonly Routine[], waiting: readonly Waiting[]): Greeting {
  const stuck = routines.filter((r) => r.kind === "stuck");
  const read = routines.filter((r) => r.kind === "read");
  const lines = ["좋은 아침이에요! 오늘도 옆에 있을게요."];
  if (routines.length) {
    const rest = count([stuck.length > 0 && `${stuck.length}개는 막혔고`, read.length > 0 && `${read.length}개는 읽어 보실 만해요`]);
    lines.push(`밤사이 루틴 ${routines.length}개가 돌았어요. ${rest ? `${rest}.`.replace("막혔고.", "막혔어요.") : "다 잘 끝났어요."}`);
  }
  if (stuck[0]) lines.push(`「${stuck[0].title}」: ${stuck[0].line}`);
  if (waiting.length) lines.push(`답을 기다리는 세션이 ${waiting.length}개 있어요.`);
  const actions: BotAction[] = [];
  if (stuck[0]) {
    actions.push(open("막힌 것 볼래", stuck[0].agentId));
    actions.push({ type: "say", label: "다시 돌려 줘", text: `밤사이 막힌 루틴 「${stuck[0].title}」(세션 ${stuck[0].agentId})이 왜 막혔는지 보고, 다시 돌리면 될 일이면 다시 돌려 줘.` });
  } else if (read[0]) actions.push(open("읽어 볼래", read[0].agentId));
  if (waiting[0] && actions.length < 2) actions.push(open("기다리는 것부터", waiting[0].agentId));
  if (!actions.length) actions.push({ type: "close", label: "고마워" });
  return { mood: "back", text: lines.join("\n"), actions };
}

/** 자리를 비운 사이 끝난 것과 기다리는 것. 달라진 것이 없으면 말을 걸지 않는다. */
export function back(news: readonly News[], waiting: readonly Waiting[], leftAt: number): Greeting | null {
  const of = (kind: News["kind"]) => news.filter((n) => n.kind === kind);
  const [done, fail, merge] = [of("done"), of("fail"), of("merge")];
  if (!news.length && !waiting.some((one) => one.since >= leftAt)) return null;
  const happened = count([done.length > 0 && `${done.length}개 끝났고`, merge.length > 0 && `PR ${merge.length}개가 머지됐고`, fail.length > 0 && `${fail.length}개는 실패했고`]);
  const text = waiting.length ? `${happened ? `그사이 ${happened}, ` : ""}${waiting.length}개는 답을 기다려요.` : `그사이 ${happened.replace(/끝났고$/, "끝났어요").replace(/머지됐고$/, "머지됐어요").replace(/실패했고$/, "실패했어요")}.`;
  const first = waiting[0] ?? fail.find((n) => n.agentId) ?? done.find((n) => n.agentId);
  return { mood: "back", text: `앗, 오셨다! 기다렸어요.\n${text}`, actions: first?.agentId ? [open("같이 보자", first.agentId), { type: "close", label: "이따가" }] : [{ type: "close", label: "고마워" }] };
}

/** 퇴근 인사. 남은 부탁은 적힌 상태를 믿지 않고, 봇에게 세션을 직접 확인하게 시킨다. */
export function evening(running: number, waiting: readonly Waiting[]): Greeting {
  const left = count([running > 0 && `아직 도는 세션이 ${running}개`, waiting.length > 0 && `답을 기다리는 세션이 ${waiting.length}개`]);
  return {
    mood: "sleep",
    text: `오늘도 고생 많으셨어요.\n${left ? `${left} 있어요. ` : ""}가시기 전에 빠뜨린 부탁이 없는지 제가 살펴볼까요?`,
    actions: [
      {
        type: "say",
        label: "응, 살펴봐 줘",
        text: "퇴근 전에 정리하려고 해. asks_list(scope left)로 남은 부탁을 모으고, 적힌 상태가 늦을 수 있으니 그 세션의 최근 대화를 열어 정말 남았는지 확인해 줘. 정말 남은 것만 짧게 알려 주고, 밤사이 맡겨 둘 만한 것이 있으면 골라 줘.",
      },
      { type: "close", label: "괜찮아" },
    ],
  };
}

export type Greeted = { morning: string; evening: string };

/** 지금 할 인사의 종류. 아침·저녁 인사는 하루에 한 번이다. */
export function pick(now: Date, awayMs: number, greeted: Greeted): "morning" | "evening" | "back" | null {
  const minute = minuteOf(now);
  if (minute >= MORNING[0] && minute < MORNING[1] && greeted.morning !== dayOf(now)) return "morning";
  if (minute >= EVENING && greeted.evening !== dayOf(now)) return "evening";
  return awayMs >= AWAY_MS ? "back" : null;
}
