import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PaseoApi } from "./paseo-api";
import { ASK_STATES, FINISH_HEAD, isLeft, type AskItem, type AskState } from "../shared/asks";
import { isRoutineLabels } from "../shared/contracts";
import { agentRecord } from "./agent-store";
import { AUTOMATED, entriesBack } from "./child-relay";
import { notifyChange } from "./file-changes";
import { rename } from "./core/system";
import { askSmallModel } from "./core/small-model";
import { saidOf } from "./story";
import { dataFile } from "./paths";

/*
 * 부탁 목록(shared/asks.ts)의 서버 쪽. 대화형 최상위 세션의 턴이 끝나면, 그리고 도는 중에도 내가 말하거나 일이 나아가면 그 턴의 사용자 메시지와 답변을 작은 모델에 넘겨
 * 무엇을 부탁했고 끝났는지를 데이터 폴더의 asks/<세션>.json 에 적는다.
 * 「남은 거 있어?」「다 했어?」를 2주에 40번 물었다(2026-12-12~26). 판정은 실제 세션 다섯 구간으로 맞춰 보았고 턴마다 약 5초, 0.001달러가 든다.
 */

const asksDir = () => dataFile("asks");
/** 처음 보는 세션은 이만큼의 턴을 거슬러 읽는다. 판정한 적이 있으면 그 턴까지 읽는다. */
const TURNS_BACK = 8;
/** 마지막으로 판정한 턴이 멀거나 되감기로 사라졌으면 이만큼에서 멈춘다. */
const TURNS_MAX = 20;
/** 도는 중에 일이 나아간 것은 이 간격으로 모아 판정한다(10분 넘는 턴이 열에 셋이다). 내가 한 말은 바로 판정한다. */
const RUNNING_GAP_MS = 3 * 60_000;
/** 기록 파일의 시각이 Paseo 기록보다 이만큼 앞설 수 있다. */
const CLOCK_SLACK_MS = 2_000;
const REQUEST_LIMIT = 3_000;
const ANSWER_LIMIT = 5_000;
const QUESTION_LIMIT = 800;
/** 남은 부탁이 끝났는지 보이는 커밋·PR·보고는 최근 이만큼만 넘긴다. */
const WORK_SHOWN = 30;
/** 끝난 부탁은 최근 것만 남긴다. */
const KEEP_CLOSED = 40;
/** 이 안에 같은 부탁을 다시 보내지 않는다. */
const RESEND_MS = 10_000;
/** 막 끝난 일을 다시 말할 수 있어, 끝난 것도 최근 몇 개는 모델에 보인다. */
const SHOW_CLOSED = 8;

const SYSTEM_PROMPT = [
  "너는 사용자가 코딩 에이전트 세션에 부탁한 일의 목록을 관리한다. 턴 하나가 끝날 때마다 목록을 고친다.",
  "시간 순서: 지금 목록 → 사용자 메시지 → 에이전트가 일함 → 답변. 상태는 답변까지 끝난 지금을 기준으로 쓴다. 사용자가 무엇이 잘못됐다고 지적했고 답변이 그것을 고쳤다고 하면 done 이다.",
  "부탁: 사용자가 해 달라고 한 일(고치기·만들기·확인·머지·배포·조사 등). 한 메시지에 여러 일이 있으면 나눈다. 한 일의 세부 조건은 나누지 않는다.",
  "사용자가 앞에서 부탁한 일의 목록을 다시 보내며 마저 해 달라고 하면 새 부탁이 아니다. 답변이 항목마다 적은 결과로 그 id 들을 고친다.",
  "부탁이 아닌 것: 그 턴에 답을 받은 단순 질문, 맞장구, 승인, 진행 재촉(「이어서」「다 했어?」), 다른 에이전트의 보고, 자동 알림, 에이전트의 질문에서 선택지를 고른 것(「이슈 발행하고 수정」을 골라도 「이슈 발행」을 add 하지 않는다. 직접 써 넣은 새 일만 부탁이다). 에이전트가 스스로 한 일도 부탁이 아니다.",
  "add: 이번 턴에 새로 나온 부탁만. text 는 사용자가 알아볼 한국어 명사구 30자 이내. 목록에 있는 일을 다시 말하거나 고쳐 달라고 한 것이면 add 하지 말고 그 id 를 고친다.",
  "목록의 일을 이루는 작은 단계나 같은 일을 다른 말로 한 것도 add 하지 않는다. 답변이 더 큰 말로 보고했어도(「문서 40쪽을 올렸습니다」) 목록의 일(「정책 문서 업데이트」)과 같은 일이면 그 id 를 고친다.",
  "left: 목록의 [open]·[missing]·[ask] 를 하나도 빠짐없이 id 마다 다시 판정한다. 바뀌지 않았으면 지금 state 와 note 를 그대로 쓴다. why 에 끝났다는 근거(답변·한 일의 구절)나 아직인 까닭을 먼저 쓰고 state 를 정한다.",
  "left 를 done 으로 고치는 때: 답변이 했다고 말했다, 「그 뒤로 한 일」에 그 일을 한 커밋·PR·보고가 있다, 그 일이 든 PR 이 머지되거나 배포됐다, 그 일을 포함한 더 큰 일이 끝났다. 하나라도 맞으면 답변이 그 이름을 다시 말하지 않았어도 done 이다.",
  "한 일을 사용자가 보고 고칠 것을 말해 주기를 기다릴 뿐이면 ask·open 이 아니라 done 이다. 부탁한 일은 했고 딸린 것 일부를 다른 PR·나중으로 미루기로 했으면 done 이고 미룬 것은 note 에 쓴다.",
  "left 를 drop 으로 고치는 때: 나중 부탁이 그 일을 대신했거나, 사용자가 빼라고 했거나, note·답변이 이번 작업에서 뺐다·제외했다고 한다(「아직 안 함」이라도 open 이 아니라 drop). 근거가 없으면 끝났다고 짐작하지 않고 그대로 둔다.",
  "update: 목록의 [done]·[drop] 중 사용자가 다시 고쳐 달라고 했거나 결과가 바뀐 것만 id 로.",
  "state:",
  "- done: 답변이 했다고 말한다. 커밋·확인 같은 뒷일이 남았어도 부탁한 일 자체를 했으면 done 이고, 남은 것은 note 에 쓴다.",
  "- open: 답변이 아직 안 했거나 하는 중이거나 일부만 했다고 말한다.",
  "- missing: 부탁했는데 답변에 아무 말이 없다.",
  "- ask: 사용자가 정하거나 확인해 줘야 이어 갈 수 있다고 답변이 말한다.",
  "- drop: 사용자가 취소했거나 하지 않기로 했다.",
  "「이 턴은 아직 도는 중이다」나 「이 턴은 일하다 멈췄다」라고 적혀 있으면 답변은 거기까지 쓴 것이다. 답변이 끝냈다고 분명히 말한 일만 done 이고, 하는 중이거나 아직 말이 없는 일은 open 이다. missing 은 쓰지 않는다.",
  "「앞에서 이미 목록에 넣은 메시지」의 일은 다시 add 하지 않는다. 답변을 보고 목록의 그 id 를 고친다. 턴이 끝났는데 답변이 그 일을 말하지 않았으면 missing 으로 고친다.",
  "답변 안의 「(에이전트의 질문에 사용자가 답함)」은 묻던 것이 정해졌다는 뜻이다. 그 답을 기다리던 ask 는 답 뒤에 일을 끝냈으면 done, 하지 않기로 답했으면 drop, 아니면 open 으로 고친다.",
  "note: 결과나 남은 까닭을 40자 이내 한국어로. 답변에 있는 사실만 쓴다. 마침표 없이. missing 이면 비운다.",
  "같은 화면·요소 이야기라도 해 달라는 내용이 목록의 일과 다르면 새 부탁이다. 목록의 일에 합치거나 그 note 에 적지 않고 add 한다. 답변이 다른 세션에 맡겼다고 하면 open 이다.",
  "답변이 사용자에게 명령 실행·로그인·값 전달·고르기를 해 달라고 하고, 그 일을 아직 하지 못했으면 open 이 아니라 ask 다. 이미 한 일에 앱 확인·새로고침·재시작이 남았거나 「원하면 더 하겠다」는 제안이 붙은 것은 done 이다.",
  "예:",
  "- 목록 「1. [open] 목록 표 뱃지 색 통일」, 사용자 「이 표 줄 간격도 좁혀 줘」, 답변 「둘 다 작업 세션에 맡겼습니다」 → add 「표 줄 간격 좁히기」 open, left 1 open 그대로",
  "- 사용자 「버튼은 새 컴포넌트로 바꾸고, 겹치는 요소도 검수해 줘」, 답변 「버튼은 바꿔 푸시했고 겹침은 확인 중입니다」 → add 「버튼 새 컴포넌트로 바꾸기」 done, 「겹치는 요소 검수」 open",
  "- 사용자 「이 PC 에서도 열리게 해 줘」, 답변 「아래 명령을 그 PC 에서 실행해 주시면 됩니다」 → add 「이 PC 에서 열리게 하기」 ask",
  "- 사용자 「버튼 글자를 키워 줘」, 답변 「16px 로 키웠습니다. 새로고침해 확인해 주세요. 제목도 키우길 원하시면 말씀해 주세요」 → add 「버튼 글자 키우기」 done. 제안은 부탁이 아니라 add 하지 않는다",
  "- 「이 턴은 아직 도는 중이다」, 사용자 「색을 바꾸고, 여백도 줄여 줘」, 답변 「색을 바꿔 커밋했습니다. 이제 여백을 봅니다」 → add 「색 바꾸기」 done, 「여백 줄이기」 open",
  "- 목록 「1. [open] 저장 버튼 고치기」, 사용자 「(없음. 자동으로 이어진 턴)」, 답변 「저장 버튼을 고쳐 푸시했습니다」 → left 1 done",
  "- 목록 「1. [open] 스위치 크기 줄이기 — 반영하는 중」, 그 뒤로 한 일 「커밋: 목록 스위치를 작은 크기로」 「PR 머지: #463」, 답변 「#463 을 머지했습니다」 → left 1 done",
].join("\n");

const state = { enum: ASK_STATES };
const SCHEMA = {
  type: "object",
  properties: {
    add: { type: "array", items: { type: "object", properties: { text: { type: "string" }, state, note: { type: "string" } }, required: ["text", "state", "note"] } },
    left: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, why: { type: "string" }, state, note: { type: "string" } }, required: ["id", "why", "state", "note"] } },
    update: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, state, note: { type: "string" } }, required: ["id", "state", "note"] } },
  },
  required: ["left", "add", "update"],
};

interface Verdict {
  add?: { text: string; state: AskState; note: string }[];
  left?: { id: number; state: AskState; note: string }[];
  update?: { id: number; state: AskState; note: string }[];
}
interface Saved {
  items: AskItem[];
  /** 마지막으로 판정한 턴. */
  turnId: string | null;
  /** 아직 끝나지 않은 턴에서 이미 목록에 넣은 사용자 메시지 id. */
  read?: string[];
}
/** running: 도는 중. stopped: 사용자가 멈췄거나 실패했다. */
type When = "running" | "end" | "stopped";
interface HookAgent {
  id: string;
  parentAgentId: string | null;
  background: boolean;
}

const fileOf = (agentId: string) => join(asksDir(), `${agentId.replace(/[^\w-]/g, "_")}.json`);

async function read(agentId: string): Promise<Saved> {
  try {
    return JSON.parse(await readFile(fileOf(agentId), "utf8")) as Saved;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { items: [], turnId: null };
    throw error;
  }
}

async function save(agentId: string, saved: Saved) {
  const closed = saved.items.filter((item) => !isLeft(item) && item.state !== "ask");
  const old = new Set(closed.slice(0, Math.max(0, closed.length - KEEP_CLOSED)));
  await mkdir(asksDir(), { recursive: true });
  const path = fileOf(agentId);
  await writeFile(`${path}.tmp`, JSON.stringify({ ...saved, items: saved.items.filter((item) => !old.has(item)) }));
  await rename(`${path}.tmp`, path);
  notifyChange("asks", agentId);
}

/** 세션마다 차례로 한다. 판정(몇 초)끼리, 파일 고치기끼리 따로 줄을 세워 사용자가 누른 것은 판정을 기다리지 않는다. */
type Lines = Map<string, Promise<unknown>>;
const judging: Lines = new Map();
const writing: Lines = new Map();
function inLine<T>(lines: Lines, agentId: string, run: () => Promise<T>): Promise<T> {
  const next = (lines.get(agentId) ?? Promise.resolve()).then(run, run);
  lines.set(agentId, next);
  void next.catch(() => {}).then(() => lines.get(agentId) === next && lines.delete(agentId));
  return next;
}

interface Turn {
  id: string;
  at: number;
  requests: { id: string; text: string }[];
  answers: string[];
  /** 마지막 부탁 뒤에 답변이 없다. */
  unanswered: boolean;
}

/** 브라우저에서 붙인 칩에서 판정에 쓸 줄. 나머지(선택자·컴포넌트·안내)는 길기만 하다. */
const CHIP_LINE = /^(요청|바로 조절|코멘트|text|element|\[브라우저)/;
const chipLines = (text: string) => text.split("\n").filter((line) => CHIP_LINE.test(line)).map((line) => line.slice(0, 400)).join("\n");
/** 첨부 칩이나 인용으로 시작하는 글. */
const CHIP = /^(요청: |바로 조절: |번호: |\[브라우저 |사용자가 아래 부분을 인용하고)/m;

/** Paseo 기록에는 첨부로 붙인 글이 빠져 있어(칩만 보내면 빈 글), 세션 기록 파일에서 같은 말을 찾아 채운다. */
function withChips(text: string, at: number, said: { at: number; text: string }[]): string {
  const full = said.find((one) => one.at >= at - CLOCK_SLACK_MS && (text ? one.text.includes(text) : CHIP.test(one.text)))?.text;
  if (!full || full === text) return text;
  const rest = text ? full.replace(text, "") : full;
  return [text, rest.includes("[브라우저 ") ? chipLines(rest) : rest.trim()].filter(Boolean).join("\n");
}

function turnsOf(entries: Awaited<ReturnType<typeof entriesBack>>, said: { at: number; text: string }[]): Turn[] {
  const turns = new Map<string, Turn>();
  for (const { turnId, item, timestamp } of entries) {
    if (!turnId || !item) continue;
    const turn = turns.get(turnId) ?? { id: turnId, at: Date.parse(timestamp ?? "") || 0, requests: [], answers: [], unanswered: false };
    turns.set(turnId, turn);
    const own = (item.text ?? "").trim();
    // 다른 세션·예약·자동 메시지는 사용자의 부탁이 아니다.
    if (item.type === "user_message" && !item.agentMessage && !AUTOMATED.test(own) && !/^(\/compact\b|\[(scheduled-resume|compact|계속\]))/.test(own)) {
      const text = withChips(own, Date.parse(timestamp ?? ""), said);
      if (!text) continue;
      turn.requests.push({ id: item.messageId ?? text, text });
      turn.unanswered = true;
    }
    // 질문과 고른 답이 함께 든다. 답했으면 더는 내 답을 기다리지 않는다.
    if (item.type === "tool_call" && item.name === "AskUserQuestion" && item.status === "completed" && item.detail?.text) turn.answers.push(`(에이전트의 질문에 사용자가 답함)\n${item.detail.text.slice(0, QUESTION_LIMIT)}\n(답 끝)`);
    if (item.type === "assistant_message" && own) {
      turn.answers.push(own);
      turn.unanswered = false;
    }
  }
  return [...turns.values()];
}

/** 모델에 넘길 글. 판정할 것이 없으면 input 이 null 이다. */
function judgeInput(before: Saved, fresh: Turn[], when: When, work: { at: number; text: string }[]) {
  const running = when === "running";
  const known = before.items.filter((item) => !item.mine);
  const active = known.filter((item) => isLeft(item) || item.state === "ask");
  if (fresh.length === 0 || (active.length === 0 && fresh.every((turn) => turn.requests.length === 0))) return { input: null, shown: new Set<AskItem>() };
  const shown = new Set([...active, ...known.filter((item) => !active.includes(item)).slice(-SHOW_CLOSED)]);
  // 답변이 이름을 다시 말하지 않은 일도 커밋·PR 로는 끝난 것이 보인다.
  const since = Math.min(fresh[0].at, ...active.map((item) => Date.parse(item.at)));
  const did = work.filter((one) => one.at >= since).slice(-WORK_SHOWN);
  const share = Math.min(3, fresh.length);
  const old = new Set(before.read);
  const said = (list: Turn["requests"]) => list.map((one) => one.text).join("\n\n").slice(0, REQUEST_LIMIT);
  const input = [
    `지금 목록:\n${before.items.filter((item) => shown.has(item)).map((item) => `${item.id}. [${item.state}] ${item.text} — ${item.note}`).join("\n") || "(없음)"}`,
    did.length > 0 ? `그 뒤로 한 일(오래된 것부터):\n${did.map((one) => `- ${one.text}`).join("\n")}` : null,
    ...fresh.map((turn, i) => {
      const told = turn.requests.filter((one) => old.has(one.id));
      const asked = turn.requests.filter((one) => !old.has(one.id));
      const last = i === fresh.length - 1;
      return [
        fresh.length > 1 ? `## 턴 ${i + 1}` : null,
        last && running ? "이 턴은 아직 도는 중이다." : last && when === "stopped" ? "이 턴은 일하다 멈췄다." : null,
        told.length > 0 ? `앞에서 이미 목록에 넣은 메시지:\n${said(told)}` : null,
        asked.length > 0 || told.length === 0 ? `사용자 메시지:\n${said(asked) || "(없음. 자동으로 이어진 턴)"}` : null,
        `답변:\n${turn.answers.join("\n").slice(-Math.round(ANSWER_LIMIT / share)) || (last && running ? "(아직 없음)" : "(답하기 전에 멈춤)")}`,
      ]
        .filter(Boolean)
        .join("\n\n");
    }),
  ]
    .filter(Boolean)
    .join("\n\n");
  return { input, shown };
}

function readVerdict(verdict: Verdict, fresh: Turn[], when: When) {
  // 답할 새가 없었던 부탁(도는 중, 멈춘 턴, compact 하는 동안 보낸 말)은 빠뜨린 것이 아니다.
  const early = when !== "end" || fresh.at(-1)?.unanswered;
  return {
    stateOf: (state: AskState) => (early && state === "missing" ? "open" : state),
    changes: new Map([...(verdict.update ?? []), ...(verdict.left ?? [])].map((change) => [change.id, change])),
    now: new Date().toISOString(),
  };
}

/** 세션의 부탁 목록을 고친다. */
export function judgeAsks(paseo: PaseoApi, agent: HookAgent, turnId: string | null, when: When) {
  if (agent.parentAgentId || agent.background || !turnId) return Promise.resolve();
  const running = when === "running";
  return inLine(judging, agent.id, async () => {
    // 줄을 서는 동안 턴이 끝났으면 끝난 판정이 대신한다.
    if (running && live.get(agent.id)?.turnId !== turnId) return;
    if (isRoutineLabels((await paseo.agents.ref(agent.id).refresh().catch(() => null))?.agent.labels)) return;
    const before = await read(agent.id);
    const entries = await entriesBack(paseo, agent.id, (got) => {
      const ids = new Set(got.flatMap((e) => e.turnId ?? []));
      return ids.size > (before.turnId ? TURNS_MAX : TURNS_BACK) || (before.turnId !== null && ids.has(before.turnId));
    });
    const story = await saidOf(agent.id).catch(() => ({ said: [], work: [] }));
    const turns = turnsOf(entries, story.said);
    const seen = turns.findIndex((turn) => turn.id === before.turnId);
    const end = turns.findIndex((turn) => turn.id === turnId);
    const fresh = turns.slice(seen + 1, end + 1).filter((turn) => turn.requests.length > 0 || turn.answers.length > 0);
    const { input, shown } = judgeInput(before, fresh, when, story.work);
    if (!input) return;
    const verdict = await askSmallModel<Verdict>(SYSTEM_PROMPT, SCHEMA, input);
    if (!verdict || (running && live.get(agent.id)?.turnId !== turnId)) return;
    const { stateOf, changes, now } = readVerdict(verdict, fresh, when);
    const judged = new Map([...shown].map((item) => [item.id, item]));
    const finished = !running && fresh.some((turn) => turn.requests.some(({ text }) => text.startsWith(FINISH_HEAD)));
    await inLine(writing, agent.id, async () => {
      // 판정하는 동안 사용자가 누른 것은 그대로 둔다.
      const items = (await read(agent.id)).items.map(({ asked, doing, ...item }) => {
        const change = judged.get(item.id)?.changedAt === item.changedAt ? changes.get(item.id) : undefined;
        return { ...item, ...(asked && !finished ? { asked } : null), ...(doing && running ? { doing } : null), ...(change ? { state: stateOf(change.state), note: change.note.trim(), changedAt: now } : null) };
      });
      let id = Math.max(0, ...items.map((item) => item.id));
      for (const { text, state, note } of verdict.add ?? []) items.push({ id: ++id, text: text.trim(), state: stateOf(state), note: note.trim(), at: now, changedAt: now, ...(running ? { doing: true } : null) });
      await save(agent.id, running ? { items, turnId: before.turnId, read: fresh.flatMap((turn) => turn.requests.map((one) => one.id)) } : { items, turnId });
    });
  });
}

/** 도는 턴. said·did 는 마지막으로 판정할 때 내가 한 말과 세션이 한 일의 수. */
interface Live {
  agent: HookAgent;
  turnId: string;
  said: number;
  did: number;
  at: number;
  timer: ReturnType<typeof setTimeout> | null;
}
const live = new Map<string, Live>();
/** 세션마다 마지막으로 끝난 턴. 끝난 뒤 늦게 온 기록으로 다시 도는 것으로 보지 않는다. */
const ended = new Map<string, string>();

/** 턴이 시작되면 부른다. 끝나면 turnId 를 null 로 준다. */
export function asksTurnStart(agent: HookAgent, turnId: string | null) {
  const last = live.get(agent.id);
  if (last?.timer) clearTimeout(last.timer);
  if (last && !turnId) ended.set(agent.id, last.turnId);
  live.delete(agent.id);
  if (!turnId || agent.parentAgentId || agent.background) return;
  live.set(agent.id, { agent, turnId, said: -1, did: 0, at: 0, timer: null });
}

export function stopAsks() {
  for (const { timer } of live.values()) if (timer) clearTimeout(timer);
  live.clear();
}

/** 도는 턴을 지금까지 한 말로 판정한다. */
export function judgeRunning(paseo: PaseoApi, agentId: string) {
  const turn = live.get(agentId);
  if (!turn) return;
  if (turn.timer) clearTimeout(turn.timer);
  turn.timer = null;
  turn.at = Date.now();
  judgeAsks(paseo, turn.agent, turn.turnId, "running").catch((error) => console.error("[dispatch-board] 도는 중 부탁 목록 쓰기 실패", error instanceof Error ? error.message : error));
}

/** 도는 세션의 기록이 늘면 부른다. 내가 말했으면 바로, 세션이 일을 했으면 RUNNING_GAP_MS 간격으로 판정한다. */
export function asksGrew(paseo: PaseoApi, agentId: string, turnId: string) {
  // 플러그인이 다시 올라오기 전부터 돌던 턴은 시작을 받지 못했다.
  if (!live.has(agentId) && turnId && ended.get(agentId) !== turnId) {
    const record = agentRecord(agentId);
    if (record) asksTurnStart({ id: agentId, parentAgentId: record.labels?.["paseo.parent-agent-id"] ?? null, background: false }, turnId);
  }
  const turn = live.get(agentId);
  if (!turn) return;
  void saidOf(agentId)
    .then(({ mine, all }) => {
      if (live.get(agentId) !== turn || (turn.said === mine && turn.did === all)) return;
      const spoke = turn.said !== mine;
      Object.assign(turn, { said: mine, did: all });
      if (spoke) judgeRunning(paseo, agentId);
      else turn.timer ??= setTimeout(() => judgeRunning(paseo, agentId), Math.max(0, turn.at + RUNNING_GAP_MS - Date.now()));
    })
    .catch((error) => console.error("[dispatch-board] 도는 세션 기록 읽기 실패", error instanceof Error ? error.message : error));
}

export async function listAsks({ agentId }: { agentId: string }) {
  return { items: (await read(agentId)).items };
}

/** 보관하지 않은 세션들의 끝나지 않은 부탁. 최근에 바뀐 세션부터. */
export async function listLeftAsks(paseo: PaseoApi) {
  const names = await readdir(asksDir()).catch(() => [] as string[]);
  const sessions = await Promise.all(
    names
      .filter((name) => name.endsWith(".json"))
      .map(async (name) => {
        const agentId = name.slice(0, -".json".length);
        const items = (await read(agentId)).items.filter((item) => isLeft(item) || item.state === "ask");
        const agent = items.length > 0 ? (await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent : null;
        return agent && !agent.archivedAt ? { agentId, title: agent.title ?? null, items, last: items.map((item) => item.changedAt).sort().at(-1) ?? "" } : null;
      }),
  );
  return sessions.filter((s) => s !== null).sort((a, b) => b.last.localeCompare(a.last));
}

export function markAsk({ agentId, id, state }: { agentId: string; id: number; state: AskState }) {
  return inLine(writing, agentId, async () => {
    const saved = await read(agentId);
    const items = saved.items.map((item) => (item.id === id ? { ...item, state, mine: !isLeft({ ...item, state }), changedAt: new Date().toISOString() } : item));
    await save(agentId, { ...saved, items });
    return { items };
  });
}

export async function finishAsks(paseo: PaseoApi, { agentId, ids }: { agentId: string; ids: number[] }) {
  // 두 번 눌러도 한 번만 보내도록, 보내기 전에 적는다.
  const items = await inLine(writing, agentId, async () => {
    const saved = await read(agentId);
    const now = Date.now();
    const picked = saved.items.filter((item) => ids.includes(item.id) && !(item.asked && now - Date.parse(item.asked) < RESEND_MS));
    if (picked.length > 0) await save(agentId, { ...saved, items: saved.items.map((item) => (picked.includes(item) ? { ...item, asked: new Date(now).toISOString() } : item)) });
    return picked;
  });
  if (items.length === 0) return { ok: false };
  await paseo.agents.ref(agentId).send(
    [
      `${FINISH_HEAD} 하나씩 지금 상태를 확인해서 안 된 것은 마저 하고, 끝에 항목마다 결과를 한 줄씩 적어 주세요.`,
      ...items.map((item) => `- ${item.text}${item.note ? ` (${item.note})` : ""}`),
    ].join("\n"),
    { activeTurnBehavior: "queue" },
  );
  return { ok: true };
}
