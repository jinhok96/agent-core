import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PaseoApi } from "./paseo-api";
import { ASK_CARD_KEY, cardIdsOf, LEFT_QUESTION_KEY, LOST_QUESTION, readQuestions, type AskCard, type AskQuestion } from "../shared/ask-dock";
import { DESIGN_PICK_KIND } from "../shared/design-pick";
import { keepGoingOf } from "../shared/keep-going";
import { AUTOMATED, recentEntries } from "./child-relay";
import { dataFile } from "./paths";

/*
 * 답할 판(shared/ask-dock.ts)의 서버 쪽. 시안·폼 카드 내용은 데이터 폴더의 ask-card/<id>.json 에 두고
 * 세션 metadata 에는 id 만 남긴다(폼 HTML 이 세션 갱신마다 모든 앱에 가지 않게). 14일 지난 파일은 지운다.
 */

const cardDir = () => dataFile("ask-card");
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
/** 사람이 보내지 않은 메시지. 답한 메시지([시안 선택] 등)는 카드를 스스로 내린다. child-relay 와 서로 불러 쓰므로 AUTOMATED 는 부를 때만 읽는다. */
export const isAutoTurn = (text: string) => AUTOMATED.test(text) || /^\[(scheduled-resume|compact|계속\])/.test(text);
const fileOf = (id: string) => join(cardDir(), `${id.replace(/[^\w-]/g, "_")}.json`);

async function prune() {
  for (const name of await readdir(cardDir())) {
    const path = join(cardDir(), name);
    if (Date.now() - (await stat(path)).mtimeMs > KEEP_MS) await rm(path, { force: true });
  }
}

/** 같은 열쇠(세션)의 일을 차례로 한다. */
export function lineUp() {
  const lines = new Map<string, Promise<unknown>>();
  return <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const next = (lines.get(key) ?? Promise.resolve()).then(run, run);
    lines.set(key, next);
    void next.catch(() => {}).then(() => lines.get(key) === next && lines.delete(key));
    return next;
  };
}
/** 세션마다 metadata 를 차례로 쓴다. 옛 카드를 내리는 사이에 올린 새 카드가 지워지지 않게. */
const inLine = lineUp();

/** 카드를 답할 판에 올린다. 앞 카드가 남아 있으면 새 카드가 자리를 잇는다. 답 못 한 질문은 시안·폼과 칸이 달라 서로 덮지 않는다. */
export async function openAskCard(paseo: PaseoApi, agentId: string, card: AskCard) {
  await mkdir(cardDir(), { recursive: true });
  await writeFile(fileOf(card.card.id), JSON.stringify(card));
  await inLine(agentId, () => paseo.agents.ref(agentId).setMetadata({ [card.kind === "question" ? LEFT_QUESTION_KEY : ASK_CARD_KEY]: card.card.id }));
  void prune().catch(() => {});
}

/** 답했거나 닫은 카드를 내린다. 그 사이 새 카드가 올라왔으면 그대로 둔다. */
export function closeAskCard(paseo: PaseoApi, agentId: string, id: string) {
  return inLine(agentId, async () => {
    const handle = paseo.agents.ref(agentId);
    const metadata = (await handle.refresh())?.agent.metadata as Record<string, unknown> | undefined;
    for (const key of [ASK_CARD_KEY, LEFT_QUESTION_KEY]) if (metadata?.[key] === id) await handle.setMetadata({ [key]: null });
  });
}

export async function getAskCard({ id }: { id: string }): Promise<{ card: AskCard | null }> {
  try {
    return { card: JSON.parse(await readFile(fileOf(id), "utf8")) as AskCard };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { card: null };
    throw error;
  }
}

/** 카드에 답하지 않고 다른 말을 보냈으면 카드를 내린다. 다른 세션·예약·자동 메시지로 연 턴에서는 남긴다. */
export async function dropAskCardOnUserTurn(paseo: PaseoApi, agentId: string, turnId: string | null, startedAt: number) {
  if (!turnId) return;
  const ids = cardIdsOf((await paseo.agents.ref(agentId).refresh())?.agent.metadata as Record<string, unknown> | undefined);
  // 이 턴이 벌써 띄운 카드(id 끝이 띄운 때)는 둔다.
  const [card, left] = [ids.card, ids.left].map((id) => (id && Number(/\d{13}$/.exec(id)?.[0] ?? 0) < startedAt ? id : null));
  if (!card && !left) return;
  const first = (await recentEntries(paseo, agentId, 1)).find((e) => e.turnId === turnId && e.item?.type === "user_message")?.item;
  if (!first || first.agentMessage || isAutoTurn((first.text ?? "").trim())) return;
  // 되살린 질문은 분명히 답한 것만 하나씩 내린다. 「고마워 계속해」 같은 말로 사라지면 물은 것을 다시 잃는다.
  if (left) await trimLeft(paseo, agentId, left, first.text ?? "");
  if (!card) return;
  await markPicked(paseo, agentId, card, first.text ?? "").catch((error: unknown) => console.error("[dispatch-board] 고른 시안 표시 실패", error instanceof Error ? error.message : error));
  await closeAskCard(paseo, agentId, card);
}

async function trimLeft(paseo: PaseoApi, agentId: string, id: string, text: string) {
  const card = (await getAskCard({ id })).card;
  if (card?.kind !== "question") return closeAskCard(paseo, agentId, id);
  const left = unanswered(card.card.questions, text);
  if (left.questions.length === card.card.questions.length && left.maybe === Boolean(card.card.maybe)) return;
  if (left.questions.length) await openAskCard(paseo, agentId, { kind: "question", card: { id: `${LOST_QUESTION}${Date.now()}`, ...left } });
  else await closeAskCard(paseo, agentId, id);
}

/** 카드에서 고른 것은 submitDesignPick 이 이미 표시했다. */
export const pickedOnCard = new Set<string>();
/** 시안을 카드가 아니라 브라우저 탭의 막대(ab-browser page_looks)에서 골랐으면 대화의 카드도 고른 상태로 바꾼다. */
async function markPicked(paseo: PaseoApi, agentId: string, id: string, text: string) {
  const said = /^\[시안 선택\] [A-F] 안 — ([^\n]+)\n질문: [\s\S]*?(?:\n덧붙임: ([\s\S]+))?$/.exec(text.trim());
  const card = said && (await getAskCard({ id })).card;
  const index = card?.kind === "design" && !pickedOnCard.has(id) ? card.card.paths.indexOf(said![1].trim()) : -1;
  if (card?.kind !== "design" || index < 0) return;
  await paseo.agents.ref(agentId).timeline.append({ type: "plugin", id, kind: DESIGN_PICK_KIND, version: 1, data: { ...card.card, picked: { index, note: said![2]?.trim() ?? "" } } });
}

/*
 * 사라진 질문. 질문이 떠 있을 때 메시지를 보내면 Paseo 가 질문을 닫고 그 메시지로 새 턴을 연다. 브라우저에서 고른 요소·캡처는
 * 질문의 답이 아니라 그 사이에 본 다른 것이라, 질문을 잃고 「질문 다시 줘봐」 라고 부탁해야 했다. 접힌 판으로 되살린다.
 * 글로 쓴 메시지는 대개 질문에 대한 말이므로 되살리지 않는다.
 */
const FROM_PAGE = /\[브라우저 (요소|캡처|움직임)\]|<browser-(element|capture)\b/;
/** 선택지 뒤가 이렇게 맺으면 고른 것이다(「main 으로 열어줘.」「이번 주에 하자」). 「삭제를 누르면 …」「main 영역 여백」 처럼 말이 이어지면 다른 이야기일 수 있다. */
const CHOSE = /^\s*(?:브랜치|쪽|안)?\s*(?:이요|요|으로|로|에|을|를|만)?\s*(?:(?:ㄱㄱ|ㄱ|하자|할게|할래|해\s?주세요|해\s?줘요?|해요?|가자|열어\s?줘|열자|옮겨\s?줘|올려\s?줘|진행(?:해|하자|해\s?줘)?|부탁해?)\s*)?(?:$|\n|[.!~]+(?:\s|$))/;
/** 무엇에 대한 말인지 몰라도 답일 수 있는 짧은 말. */
const NOD = /^(?:네|넵|예|응|ㅇㅇ|ㅇㅋ|ㄴㄴ|오케이|좋아|그래|아니|아직|나중에|둘\s?다|다\s?해|ㄱㄱ|추천대로|추천으로|\d\s*번|[a-d]\s*(?:안|로|으로|$))/;
/** 짧은 말이 질문이나 선택지의 말로 시작한다(「만들까요?」 에 「만들어줘」, 「둥근 뱃지」 에 「둥근 거로」). */
const echoes = (q: AskQuestion, said: string) => {
  const asked = [q.question, ...q.options.map((o) => o.label)].join(" ").toLowerCase().split(/[\s:·,.?()]+/);
  return said.split(/\s+/).some((word) => word.length > 1 && asked.some((a) => a.length > 1 && (a.startsWith(word.slice(0, 2)) || (/[워해]\s?줘$/.test(word) && word.length < 4 && a[0] === word[0]))));
};
/** 보낸 글에 답이 있는 질문을 뺀다. 답 같지만 분명하지 않으면 남기고 maybe 로 알린다. */
export function unanswered(questions: readonly AskQuestion[], text: string): { questions: AskQuestion[]; maybe: boolean } {
  const said = text.split(FROM_PAGE)[0].replace(/^요청: .*$/gm, "").trim().toLowerCase().replace(/^메인/, "main").replace(/^릴리[즈스]/, "release");
  const short = said.length > 0 && said.length <= 14;
  let maybe = short && NOD.test(said);
  const left = questions.filter((q) => {
    if (short && echoes(q, said)) maybe = true;
    for (const o of q.options) {
      const label = o.label.replace(/\s*\((추천|recommended)\)\s*$/i, "").trim().toLowerCase();
      const at = label.length > 1 ? said.indexOf(label) : -1;
      if (at < 0) continue;
      // 글의 첫머리나 새 문장에서 선택지를 말하고 맺은 것만 답이다.
      if ((at === 0 || /[\n.,!]\s*$/.test(said.slice(0, at)) || /^(?:그냥|음|그럼|일단)\s*$/.test(said.slice(0, at))) && CHOSE.test(said.slice(at + label.length)) && !/\?\s*$/.test(said)) return false;
      maybe = true;
    }
    return true;
  });
  return { questions: left, maybe: maybe && left.length > 0 };
}
/** 질문이 닫힌 뒤 이 안에 열린 턴이 그 질문을 닫은 것이다. */
const CLOSED_BY_MS = 15_000;
const asked = new Map<string, { requestId: string; questions: AskQuestion[]; at: number; closedAt?: number }>();

export async function noteQuestion(paseo: PaseoApi, agentId: string, requestId: string, input: Record<string, unknown> | undefined) {
  const questions = readQuestions(input);
  if (questions) asked.set(agentId, { requestId, questions, at: Date.now() });
  // 새로 물었으면 앞에 잃은 질문은 내린다. 정한 시각까지 계속하는 동안 남겨 둔 질문은 사용자가 돌아와 답할 것이라 둔다.
  const metadata = (await paseo.agents.ref(agentId).refresh())?.agent.metadata as Record<string, unknown> | undefined;
  if (keepGoingOf(metadata)) return;
  const { left } = cardIdsOf(metadata);
  if (left) await closeAskCard(paseo, agentId, left);
}

/** 답했거나 닫은 질문은 잊고, 메시지에 밀려 닫힌 질문만 남긴다. */
export function noteQuestionClosed(agentId: string, requestId: string, resolution: { behavior: string; message?: string }) {
  const one = asked.get(agentId);
  if (one?.requestId !== requestId) return;
  if (resolution.behavior === "deny" && /canceled|instead of approving|Interrupted/.test(resolution.message ?? "")) one.closedAt = Date.now();
  else asked.delete(agentId);
}

export async function keepLostQuestion(paseo: PaseoApi, agentId: string, turnId: string | null, startedAt: number) {
  const one = asked.get(agentId);
  // 이 턴이 벌써 물은 질문은 아직 떠 있다.
  if (!one || !turnId || one.at >= startedAt) return;
  asked.delete(agentId);
  if (one.closedAt !== undefined && startedAt - one.closedAt > CLOSED_BY_MS) return;
  const first = (await recentEntries(paseo, agentId, 1)).find((e) => e.turnId === turnId && e.item?.type === "user_message")?.item;
  if (!first || first.agentMessage || !FROM_PAGE.test(first.text ?? "")) return;
  const left = unanswered(one.questions, first.text ?? "");
  if (left.questions.length) await openAskCard(paseo, agentId, { kind: "question", card: { id: `${LOST_QUESTION}${Date.now()}`, ...left } });
}

/** 사용자가 자리를 비워 답하지 못한 질문을 남겨 둔다(server/keep-going.ts). 앞서 남긴 것이 있으면 뒤에 붙인다. 남기지 못했으면 false. from 은 물은 하위 세션의 이름이다. */
export async function leaveQuestion(paseo: PaseoApi, agentId: string, input: Record<string, unknown> | undefined, from?: string): Promise<boolean> {
  asked.delete(agentId);
  const fresh = readQuestions(input)?.map((q) => (from ? { ...q, question: `(${from}) ${q.question}` } : q));
  if (!fresh) return false;
  const id = cardIdsOf((await paseo.agents.ref(agentId).refresh())?.agent.metadata as Record<string, unknown> | undefined).left;
  const before = id ? (await getAskCard({ id })).card : null;
  const left = before?.kind === "question" ? before.card.questions : [];
  await openAskCard(paseo, agentId, { kind: "question", card: { id: `${LOST_QUESTION}${Date.now()}`, questions: [...left, ...fresh.filter((q) => !left.some((l) => l.question === q.question))] } });
  return true;
}

async function answerLostQuestion(paseo: PaseoApi, agentId: string, id: string, answers: Record<string, string> | null) {
  if (answers) {
    const lines = Object.entries(answers).map(([question, answer]) => `- ${question.replace(/\s+/g, " ").trim()}\n  답: ${answer || "(비움)"}`);
    await paseo.agents.ref(agentId).send(["앞에서 물었는데 다른 요청을 먼저 보내느라 답하지 못한 질문의 답입니다.", ...lines].join("\n"), { activeTurnBehavior: "queue" });
  }
  await closeAskCard(paseo, agentId, id);
  return { ok: true };
}

/** Paseo 질문 폼과 같은 응답을 보낸다. 답은 질문 글과 머리말을 모두 열쇠로 담는다. */
export async function answerQuestion(paseo: PaseoApi, { agentId, requestId, answers }: { agentId: string; requestId: string; answers: Record<string, string> | null }) {
  if (requestId.startsWith(LOST_QUESTION)) return answerLostQuestion(paseo, agentId, requestId, answers);
  const handle = paseo.agents.ref(agentId);
  if (!answers) {
    await handle.respondToPermission({ requestId, response: { behavior: "deny", message: "Dismissed by user" } });
    return { ok: true };
  }
  const pending = ((await handle.refresh())?.agent.pendingPermissions ?? []) as { id: string; input?: Record<string, unknown> }[];
  const input = pending.find((request) => request.id === requestId)?.input;
  const questions = readQuestions(input);
  if (!questions) throw new Error("이미 답했거나 사라진 질문입니다.");
  const byKey: Record<string, string> = {};
  for (const { question, header } of questions) if (answers[question] !== undefined) byKey[header] = byKey[question] = answers[question];
  await handle.respondToPermission({ requestId, response: { behavior: "allow", updatedInput: { ...input, answers: byKey } } });
  return { ok: true };
}
