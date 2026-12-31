import type { PaseoApi } from "./paseo-api";
import { isRoutineLabels, PROGRESS_KEY, progressOf, TURN_WAIT_KEY, turnWaitOf } from "../shared/contracts";
import { isAutoTurn } from "./ask-dock";
import { recentEntries } from "./child-relay";
import { cli } from "./exec";
import { askSmallModel } from "./core/small-model";

/*
 * 대화형 최상위 세션의 진행 상태 한 줄(워크스페이스 metadata progress)을 플러그인이 쓴다.
 * 세션이 턴마다 update_workspace 를 부르면 큰 컨텍스트로 모델 단계가 한 번 더 돌고 그 도구를 불러오는 ToolSearch 도 든다
 * (2026-12 7일 집계, 호출 id 중복 제거: update_workspace 737회, 그 ToolSearch 165회). 여기서는 턴 끝(또는 질문을 띄웠을 때)에
 * 그 턴의 사용자 요청·마지막 답변만 작은 모델에 넘겨 한 줄을 받는다. 제목에 한글이 없으면 같은 호출로 한국어 제목도 받는다.
 * 하위 세션·루틴 세션·캐시 유지 핑·compact 턴은 쓰지 않는다. 세션이 update_workspace 를 직접 부른 직후면 그 값을 둔다.
 */

const REQUEST_LIMIT = 800;
const ANSWER_LIMIT = 2_000;
const SKIP_TURN = /^(\[session-keeper\]|\/compact\b)/;

export const SYSTEM_PROMPT = [
  "너는 작업 보드에 보일 세션 진행 상태 한 줄을 쓴다.",
  "progress: 한국어 한 줄, 40자 안팎. 어디까지 했고 다음은 무엇인지, 또는 무엇을 기다리는지 쓴다. 문장 끝 마침표·따옴표·접두어 없이 쓴다.",
  "대기 중인 질문이 있으면 무엇에 대한 답을 기다리는지 쓴다.",
  "title: 「제목 필요」라고 적힌 경우에만 이 작업을 가리키는 한국어 제목(20자 이내)을 쓴다. 아니면 비운다.",
  "waiting: 마지막 답변이 알림·구독한 다른 세션·CI·배포·정한 시각 같은 바깥 일을 기다렸다가 세션이 스스로 이어 하겠다고 하면 true.",
  "다른 세션에 일을 맡겼고 그 결과가 아직 오지 않았으면 기다린다는 말이 없어도 true. 일부를 끝냈어도 맡긴 일이나 CI 가 남았으면 true.",
  "일을 마쳤거나, 사용자의 다음 지시나 답을 기다리기만 하면 false. 언젠가 할 후속 일을 적어 둔 것이나, 사용자가 확인하면 끝나는 것은 기다리는 일이 아니다.",
  "done: 이 답변이 스스로 끝냈다고 말하는 일을 40자 안에서 적는다. 고침·만듦·커밋·푸시·배포·머지·검사 결과, 이 턴에 직접 확인하거나 점검해 알아낸 것(반영됨·통과·에러 없음)과 정한 것(대상·범위), 새로 찾은 버그나 막힌 것, 확인하지 못했다고 밝힌 것이 여기에 든다. 답변이 「기다리는 중」으로 끝나도 앞에 이런 일이 있으면 적는다. 다른 세션이나 순번 작업이 어디까지 갔다는 말, 일을 맡겼다는 말, 준비를 마쳤다는 말뿐이면 빈 문자열.",
  "see: 사용자가 이 답변을 지금 읽어야 하면 true. 부탁한 일의 결과나 완료 보고, 사용자가 고르거나 승인하거나 직접 해야 할 것, 실패·위험·막힌 일, 물어본 것에 대한 답이 있으면 true.",
  "읽어도 할 일이 없는 중간 알림이면 false. 아직 기다리는 중이라는 말, 다른 세션이 어디까지 했다는 경과, 자동 알림을 받았다는 확인, 앞에서 이미 말한 내용의 되풀이가 여기에 든다. 헷갈리면 true.",
  "예:",
  "- 「표 간격 건을 작업 세션에 넘겼습니다. 다음 번호는 12 입니다」 → waiting true, done 빈 문자열, see false",
  "- 「11번을 PR 에 올렸고 CI 를 기다립니다」 → waiting true, done 「11번 PR 에 올림」, see true",
  "- 「백엔드에 필드가 올라온 것을 확인했고, S1 에 이어서 구현하라고 했습니다」 → waiting true, done 「백엔드 필드 반영 확인」, see false",
  "- 「고쳐서 커밋·푸시했습니다. 앱에서 한 번 확인해 주세요」 → waiting false, done 「고쳐서 푸시함」, see true",
  "- 「이 알림은 보고가 아니라 할 일이 없습니다. 결과를 계속 기다립니다」 → waiting true, done 빈 문자열, see false",
].join("\n");

export const SCHEMA = {
  type: "object",
  properties: { progress: { type: "string" }, title: { type: "string" }, waiting: { type: "boolean" }, done: { type: "string" }, see: { type: "boolean" } },
  required: ["progress", "waiting", "done", "see"],
};

interface Item {
  type?: string;
  text?: string;
  name?: string;
  agentMessage?: { text?: string };
}
interface Entry {
  turnId?: string;
  item?: Item;
}
interface HookAgent {
  id: string;
  workspaceId: string | null;
  parentAgentId: string | null;
  background: boolean;
}

/** 턴 끝 판정. quiet 는 자동으로 이어진 턴이 사용자가 읽을 것 없이 끝났다는 뜻이다. 사용자가 말을 건 턴은 답을 기다리므로 늘 false. */
export interface TurnVerdict {
  waiting: boolean;
  quiet: boolean;
}

/** 워크스페이스마다 마지막으로 시작한 생성 번호. 늦게 끝난 앞 턴의 결과가 새 턴 결과를 덮지 않게 한다. */
const latest = new Map<string, number>();
let seq = 0;

const clip = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}…` : text);
/** 긴 답은 결론(앞)과 사용자에게 바라는 것(끝)을 남긴다. */
export const clipEnds = (text: string) => (text.length > ANSWER_LIMIT ? `${text.slice(0, ANSWER_LIMIT - 700)}\n…\n${text.slice(-700)}` : text);

/**
 * 진행 상태 한 줄을 만들어 적는다. turnId 가 없으면 지금 돌고 있는 마지막 턴을 본다.
 * waiting 은 지금 사용자 답을 기다리는 질문(AskUserQuestion) 글이다.
 */
export async function writeProgress(paseo: PaseoApi, agent: HookAgent, turnId: string | null, waiting?: string): Promise<TurnVerdict | null> {
  const workspaceId = agent.workspaceId;
  if (agent.parentAgentId || agent.background || !workspaceId) return null;
  const snapshot = (await paseo.agents.ref(agent.id).refresh().catch(() => null))?.agent;
  if (isRoutineLabels(snapshot?.labels)) return null;
  const entries: Entry[] = await recentEntries(paseo, agent.id, 1);
  const id = turnId ?? entries.at(-1)?.turnId;
  const turn = entries.filter((e) => e.turnId === id).map((e) => e.item ?? {});
  const request = (turn.find((item) => item.type === "user_message")?.text ?? "").trim();
  if (SKIP_TURN.test(request)) return null;
  if (turn.some((item) => SKIP_TURN.test((item.agentMessage?.text ?? "").trim()))) return null;
  // 세션이 직접 적은 직후(그 뒤로 질문 말고 다른 도구를 안 썼으면)는 그 값을 둔다. 질문에 답해도 턴이 이어지므로 턴 전체로 보면 이후를 다 놓친다.
  const written = turn.findLastIndex((item) => item.type === "tool_call" && /update_workspace$/.test(item.name ?? ""));
  if (written !== -1 && turn.slice(written + 1).every((item) => item.type !== "tool_call" || /AskUserQuestion$/.test(item.name ?? ""))) return null;
  const answer = (turn.findLast((item) => item.type === "assistant_message")?.text ?? "").trim();
  if (!answer && !waiting) return null;

  const byUser = turn.some((item) => (item.type === "user_message" && !item.agentMessage && !isAutoTurn((item.text ?? "").trim())) || (item.type === "tool_call" && /AskUserQuestion$/.test(item.name ?? "")));

  const mine = ++seq;
  latest.set(workspaceId, mine);
  const workspace = paseo.workspaces.ref(workspaceId);
  const current = await workspace.refresh();
  const needTitle = !/[가-힣]/.test(current?.title ?? "");
  const input = [
    `사용자 요청: ${byUser ? clip(request, REQUEST_LIMIT) || "(없음)" : "(없음. 자동으로 이어진 턴)"}`,
    `마지막 답변: ${clipEnds(answer) || "(없음)"}`,
    waiting ? `대기 중인 질문: ${clip(waiting, REQUEST_LIMIT)}` : null,
    `이전 진행 한 줄: ${progressOf(current?.metadata) ?? "(없음)"}`,
    needTitle ? `제목 필요(지금 제목: ${current?.title ?? "없음"})` : null,
  ]
    .filter(Boolean)
    .join("\n");
  const out = await askSmallModel<{ progress?: string; title?: string; waiting?: boolean; done?: string; see?: boolean }>(SYSTEM_PROMPT, SCHEMA, input);
  const verdict = typeof out?.waiting === "boolean" ? { waiting: out.waiting, quiet: !byUser && out.see === false && !out.done?.trim() } : null;
  const progress = out?.progress?.trim();
  if (!progress || latest.get(workspaceId) !== mine) return verdict;
  await workspace.setMetadata({ [PROGRESS_KEY]: progress });
  const title = out?.title?.trim();
  if (!needTitle || !title) return verdict;
  await workspace.setTitle(title);
  // 탭과 사이드바 카드는 세션 이름을 보여 준다. 세션 이름에도 한글이 없으면 같은 제목으로 맞춘다(SDK 에 이름 바꾸기가 없어 CLI 로).
  if (!/[가-힣]/.test(snapshot?.title ?? "")) await cli("paseo", ["agent", "update", agent.id, "--name", title], { timeout: 20_000 });
  return verdict;
}

/*
 * 턴 끝 판정(TURN_WAIT_KEY). 턴이 끝나 세션이 쉬는 순간 카드 동기화가 돌면 판정(작은 모델, 몇 초)이 오기 전에 「완료」로 옮길 수 있어
 * 턴 시작에 pending 을 적어 두고, 턴 끝에 판정으로 바꾼다. 판정하지 않는 턴(캐시 유지 핑·compact·실패)은 앞 판정을 그대로 둔다.
 */

/** 최상위 대화형 세션의 턴이 시작되면 판정 대기를 적는다. */
export async function startTurnWait(paseo: PaseoApi, agent: HookAgent, turnId: string | null) {
  if (agent.parentAgentId || agent.background || !turnId) return;
  const handle = paseo.agents.ref(agent.id);
  const prev = turnWaitOf((await handle.refresh())?.agent.metadata);
  await handle.setMetadata({ [TURN_WAIT_KEY]: { ...prev, pending: turnId, since: new Date().toISOString() } });
}

/** 턴이 끝나면 판정을 적고 대기를 지운다. verdict 가 null 이면 앞 판정을 두고, "stopped" 면 내가 멈춘 것으로 적는다. 그새 다음 턴이 시작됐으면 건드리지 않는다. */
export async function finishTurnWait(paseo: PaseoApi, agent: HookAgent, turnId: string | null, verdict: TurnVerdict | "stopped" | null) {
  if (agent.parentAgentId || agent.background) return;
  const handle = paseo.agents.ref(agent.id);
  const prev = turnWaitOf((await handle.refresh())?.agent.metadata);
  if (prev.pending && turnId && prev.pending !== turnId) return;
  const at = new Date().toISOString();
  const next =
    verdict === null
      ? { waiting: prev.waiting, at: prev.at, ...(prev.stopped ? { stopped: true } : {}) }
      : verdict === "stopped"
        ? { waiting: false, at, stopped: true }
        : { waiting: verdict.waiting, at };
  await handle.setMetadata({ [TURN_WAIT_KEY]: next });
}
