import { appendFile, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { AgentPermissionRequest, AgentPermissionResponse } from "@getpaseo/plugin";
import type { PluginAgentPermissionDecision } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo-api";
import { rename } from "./core/system";
import { notifyAgent } from "./notify";
import { isLiveAgent } from "./sessions";
import { dataFile } from "./paths";

/*
 * 하위 세션에서 사용자가 직접 한 일을 상위 세션(분배 세션 등)에 기계적으로 알린다.
 * 1. 질문은 하위 세션에서만 띄운다. 상위 세션이 하위 질문(permission-required 알림)을 AskUserQuestion 으로 다시 띄우면
 *    띄우지 않고 거부한다. 「답이 필요한 세션」에 같은 질문이 상위·하위 두 번 나오지 않게 하기 위해서다.
 * 2. 하위 세션에서 고른 답과 하위 세션에 직접 보낸 메시지는 상위 세션 받은편지함 파일에 한 줄씩 쌓는다.
 *    상위 세션의 다음 프롬프트 때 UserPromptSubmit 훅이 넣고 비운다.
 *    하위 턴이 끝나면 Paseo 종료 알림이 상위를 깨우고 그때 같이 읽힌다. 다만 종료 알림 구독은 한 번 알리면 끝나서,
 *    하위가 끝난 뒤 사용자가 하위와 직접 대화하면 상위는 깨어나지 않는다. 그래서 하위 턴이 끝나고 FLUSH_DELAY_MS 뒤에도
 *    받은편지함이 남아 있으면 플러그인이 하위 세션 이름으로 상위에 한 번 묶어 보낸다(queue: 상위 턴을 끊지 않는다).
 * 짝 찾기: 상위 세션 최근 턴의 permission-required 알림에 아직 대기 중인 하위 요청이 있고, 상위 질문의 선택지 라벨이나
 * 질문 앞부분이 그 하위 질문과 겹치면 같은 질문으로 본다.
 */
export const inboxDir = () => dataFile("child-inbox", "~/.claude/state/child-inbox");
/** 그 훅의 머리말과 같게 둔다. */
const INBOX_HEADER =
  "[하위 세션 직접 입력] 사용자가 하위 세션에 직접 보낸 지시·답입니다(플러그인 자동 전달). 계획·결정에 영향이 있으면 반영하고, 같은 것을 사용자에게 다시 묻지 않습니다.";
export const AUTOMATED = /^\[(auto-resume|session-keeper|하위 세션 직접 입력|하위 턴 종료)\]/;
const FLUSH_DELAY_MS = 20_000;
const TEXT_LIMIT = 300;
const PARENT_TURNS = 3;
/** 상위 질문이 하위 질문과 같은지 확인하는 데 쓰는 최대 시간. 그동안 질문이 화면에 뜨지 않는다. */
const MIRROR_WAIT_MS = 5_000;

interface Question {
  question?: string;
  header?: string;
  options?: { label?: string }[];
}
interface Item {
  type?: string;
  text?: string;
  name?: string;
  status?: string;
  callId?: string;
  detail?: { type?: string; label?: string; text?: string; input?: { agentId?: unknown } };
  messageId?: string;
  agentMessage?: { text?: string };
}
interface Entry {
  turnId?: string;
  timestamp?: string;
  item?: Item;
}
interface Notice {
  childId: string;
  requestId: string;
  title: string;
  questions: Question[];
}
interface HookAgent {
  id: string;
  parentAgentId: string | null;
  background: boolean;
  title: string | null;
}

/** 턴을 찾지 못해도 이만큼만 거슬러 읽는다. */
const MAX_PAGES = 40;

/**
 * 최근 기록을 enough 가 참이 될 때까지 거슬러 읽는다. limit 는 턴이 아니라 줄 수이고, Paseo 0.23 부터는 한 번에 200줄·512KB 까지만 주어
 * 긴 턴은 첫머리(사용자 메시지)가 빠진다. 그래서 한 줄씩 청해 그 줄이 든 턴을 통째로 받고, 잘렸으면 이어서 더 받는다.
 */
export async function entriesBack(paseo: PaseoApi, agentId: string, enough: (entries: Entry[]) => boolean): Promise<Entry[]> {
  let entries: Entry[] = [];
  let pages = 0;
  for await (const page of paseo.agents.ref(agentId).timeline.pages({ direction: "tail", limit: 1, wholeTurns: true })) {
    entries = [...(page.entries as unknown as Entry[]), ...entries];
    if (++pages >= MAX_PAGES || enough(entries)) break;
  }
  return entries;
}

/** 최근 턴 turns 개의 기록. 더 오래된 턴의 줄이 섞일 수 있다. */
export function recentEntries(paseo: PaseoApi, agentId: string, turns: number) {
  return entriesBack(paseo, agentId, (entries) => {
    const seen = new Set(entries.flatMap((e) => e.turnId ?? [])).size;
    // 첫 줄이 사용자 메시지면 그 턴의 처음이다.
    return seen > turns || (seen === turns && entries[0]?.item?.type === "user_message");
  });
}

/** Paseo 가 다른 세션의 메시지·알림을 전달한 항목. 세션이 부른 도구가 아니지만 완료된 도구 호출로 기록된다. */
const isDelivery = (item: Item | undefined) => item?.callId?.startsWith("paseo-agent-message:") ?? false;

function notices(entries: Entry[]): Notice[] {
  const found: Notice[] = [];
  for (const { item } of entries) {
    if (!isDelivery(item) || item?.name !== "agent_needs_permission") continue;
    const json = /<permission-request>\s*([\s\S]*?)\s*<\/permission-request>/.exec(item.detail?.text ?? "")?.[1];
    if (!json) continue;
    try {
      const parsed = JSON.parse(json) as { agentId?: string; requestId?: string; request?: { input?: { questions?: Question[] } } };
      if (parsed.agentId && parsed.requestId) {
        found.push({
          childId: parsed.agentId,
          requestId: parsed.requestId,
          title: item.detail?.label ?? "하위 세션",
          questions: parsed.request?.input?.questions ?? [],
        });
      }
    } catch {
      // 잘린 알림은 건너뛴다.
    }
  }
  return found;
}

const norm = (s?: string) =>
  (s ?? "")
    .replace(/\s*\(Recommended\)\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();

/** 상위 질문이 하위 질문을 다시 물은 것인지: 선택지 라벨 하나 또는 하위 질문 앞 30자가 겹친다. */
function mirrors(parentQuestions: Question[], notice: Notice) {
  const labels = new Set(notice.questions.flatMap((q) => (q.options ?? []).map((o) => norm(o.label))).filter(Boolean));
  const heads = notice.questions.map((q) => norm(q.question).slice(0, 30)).filter((h) => h.length >= 10);
  return parentQuestions.some(
    (pq) => (pq.options ?? []).some((o) => labels.has(norm(o.label))) || heads.some((h) => norm(pq.question).includes(h)),
  );
}

function answerText(resolution: AgentPermissionResponse) {
  if (resolution.behavior === "deny") return `답 없이 닫음${resolution.message ? `(${resolution.message})` : ""}`;
  const answers = (resolution.updatedInput as { answers?: Record<string, unknown> } | undefined)?.answers;
  if (!answers || !Object.keys(answers).length) return "허용";
  return Object.entries(answers)
    .map(([key, value]) => `「${norm(key).slice(0, 40)}」=${String(value)}`)
    .join(", ");
}

function who(agent: HookAgent) {
  return `${agent.title ?? "하위 세션"}(${agent.id})`;
}

function clip(text: string) {
  return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}…(전체 ${text.length}자, get_agent_activity 로 확인)` : text;
}

async function appendInbox(parentId: string, lines: string[]) {
  if (!lines.length) return;
  const time = new Date().toTimeString().slice(0, 5);
  await mkdir(inboxDir(), { recursive: true });
  await appendFile(join(inboxDir(), `${parentId}.md`), lines.map((line) => `- ${time} ${line.replace(/\n+/g, " ")}\n`).join(""));
}

async function isPending(paseo: PaseoApi, notice: Notice) {
  const agent = (await paseo.agents.ref(notice.childId).refresh().catch(() => null))?.agent;
  return (agent?.pendingPermissions ?? []).some((p) => p.id === notice.requestId);
}

/** 상위 세션이 하위 질문을 AskUserQuestion 으로 다시 띄우면 띄우기 전에 거부한다. 질문은 하위 세션에서만 받는다. */
export async function blockMirroredQuestion(paseo: PaseoApi, agent: HookAgent, request: AgentPermissionRequest): Promise<PluginAgentPermissionDecision> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // 데몬이 바빠 확인이 늦으면 그대로 띄운다.
  const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), MIRROR_WAIT_MS)));
  return Promise.race([mirrorDecision(paseo, agent, request), late]).finally(() => clearTimeout(timer));
}

async function mirrorDecision(paseo: PaseoApi, agent: HookAgent, request: AgentPermissionRequest): Promise<PluginAgentPermissionDecision> {
  if (request.name !== "AskUserQuestion") return;
  const questions = ((request.input as { questions?: Question[] } | undefined)?.questions ?? []) as Question[];
  const candidates = notices(await recentEntries(paseo, agent.id, PARENT_TURNS)).filter((n) => mirrors(questions, n));
  for (const notice of candidates) {
    if (!(await isPending(paseo, notice))) continue;
    console.log(`[dispatch-board] 상위 중복 질문 닫음: ${agent.id} ${request.id} (하위 ${notice.childId} ${notice.requestId})`);
    return {
      type: "deny",
      message: `하위 세션 ${notice.title}(${notice.childId}) 이 같은 질문을 사용자에게 직접 묻고 있어 이 질문을 닫았습니다. 다시 묻거나 respond_to_permission 을 보내지 마세요. 사용자가 하위에서 답하면 [하위 세션 직접 입력] 으로 답이 전달됩니다.`,
    };
  }
}

/** 하위 세션이 사용자에게 질문하면 알린다. 누르면 그 하위 세션으로 간다. */
export function notifyChildQuestion(agent: HookAgent, request: AgentPermissionRequest) {
  if (!agent.parentAgentId || agent.background || request.name !== "AskUserQuestion") return;
  const first = ((request.input as { questions?: Question[] } | undefined)?.questions ?? [])[0]?.question;
  notifyAgent(agent.id, "하위 세션이 질문에 답을 기다립니다", [agent.title ?? "하위 세션", first].filter(Boolean).join(" — "), `question:${request.id}`);
}

/** 하위 세션의 권한 요청(질문)이 풀리면 답을 상위 받은편지함에 적는다. 상위가 respond_to_permission 으로 답한 것이면 적지 않는다. */
export async function relayChildResolution(paseo: PaseoApi, agent: HookAgent, requestId: string, resolution: AgentPermissionResponse) {
  if (!agent.parentAgentId || agent.background) return;
  const entries = await recentEntries(paseo, agent.parentAgentId, PARENT_TURNS);
  const byParent = entries.some(
    ({ item }) => item?.type === "tool_call" && !isDelivery(item) && JSON.stringify(item).includes(requestId),
  );
  if (byParent) return;
  await appendInbox(agent.parentAgentId, [`${who(agent)}: 사용자가 하위 세션에서 질문에 답함 — ${answerText(resolution)}`]);
}

/**
 * 하위 세션 턴의 사용자 메시지(상위 세션·Paseo 알림·자동 메시지가 아닌 것)를 받은편지함에 적는다.
 * 턴을 연 메시지는 시작 때(start), 실행 중에 끼어든 메시지는 끝날 때(end) 적어 같은 메시지를 두 번 적지 않는다.
 */
export async function reportUserMessages(paseo: PaseoApi, agent: HookAgent, turnId: string | null, phase: "start" | "end") {
  if (!agent.parentAgentId || agent.background || !turnId) return;
  const turn = (await recentEntries(paseo, agent.id, 1)).filter((e) => e.turnId === turnId);
  const lines: string[] = [];
  for (const { item } of phase === "start" ? turn.slice(0, 1) : turn.slice(1)) {
    if (item?.type !== "user_message") continue;
    const text = (item.text ?? "").trim();
    if (!text || AUTOMATED.test(text)) continue;
    lines.push(`${who(agent)}: 사용자가 하위 세션에 직접 보냄 「${clip(text)}」`);
  }
  await appendInbox(agent.parentAgentId, lines);
}

/**
 * 분배 세션이 띄운 하위(라벨 `dispatch`)는 Paseo 종료 알림 없이(create_agent `subscribe: false`) 띄우고, 보고는 하위가
 * send_agent_prompt 로 직접 보낸다. 종료 알림까지 받으면 보고 하나에 상위가 두 번 깨어나서다.
 * 대신 보고 없이 끝난 턴(멈춤·질문만 하고 끝남 등)은 놓치지 않게 마지막 메시지를 붙여 상위에 한 번 알린다.
 * 실패한 턴은 auto-resume 이 이어 가므로, 취소된 턴은 사용자가 하위와 직접 대화 중이므로 알리지 않는다.
 * 정밀 compact(`/compact`) 턴도 알리지 않는다. 남은 일은 compact 뒤 `[compact 뒤 재개]` 턴이 이어 하고 보고한다.
 */
export async function notifySilentTurn(
  paseo: PaseoApi,
  agent: HookAgent,
  turnId: string | null,
  outcome: { kind: string },
) {
  const parentId = agent.parentAgentId;
  if (!parentId || agent.background || !turnId || outcome.kind !== "completed") return;
  const labels = (await paseo.agents.ref(agent.id).refresh().catch(() => null))?.agent.labels;
  if (!labels?.dispatch) return;
  const turn = (await recentEntries(paseo, agent.id, 1)).filter((e) => e.turnId === turnId).map((e) => e.item ?? {});
  // 자기에게 보낸 `/compact` 는 agent_message 로 남는다.
  if (turn.some((item) => /^\/compact\b/.test((item.agentMessage?.text ?? item.text ?? "").trim()))) return;
  const reported = turn.some(
    (item) => item.type === "tool_call" && /send_agent_prompt$/.test(item.name ?? "") && item.detail?.input?.agentId === parentId,
  );
  if (reported) return;
  // 보관된 상위(워크스페이스째 보관 포함)에 보내면 깨어나므로 알리지 않는다.
  if (!(await isLiveAgent(paseo, parentId))) return;
  const last = turn.findLast((item) => item.type === "assistant_message")?.text?.trim() ?? "";
  await paseo.agents.ref(parentId).send(
    `[하위 턴 종료] ${who(agent)} 의 턴이 보고 메시지 없이 끝났습니다(플러그인 자동 전달). 마지막 메시지: 「${clip(last) || "없음"}」`,
    { sourceAgentId: agent.id, activeTurnBehavior: "queue" },
  );
  console.log(`[dispatch-board] 보고 없는 하위 턴 종료 전달: ${agent.id} → ${parentId}`);
}

/**
 * 하위 턴이 끝난 뒤 받은편지함이 FLUSH_DELAY_MS 동안 그대로면(종료 알림으로 상위가 깨어나 훅이 읽지 않았으면)
 * 하위 세션 이름으로 상위에 보낸다. 훅과 같은 파일을 rename 으로 가져가므로 한쪽만 읽는다.
 */
export function flushInboxLater(paseo: PaseoApi, agent: HookAgent, timers: Set<ReturnType<typeof setTimeout>>) {
  const parentId = agent.parentAgentId;
  if (!parentId || agent.background) return;
  const timer = setTimeout(async () => {
    timers.delete(timer);
    const file = join(inboxDir(), `${parentId}.md`);
    const taken = `${file}.flush`;
    try {
      await rename(file, taken);
    } catch {
      return; // 비었거나 훅이 이미 읽었다.
    }
    try {
      const body = (await readFile(taken, "utf8")).trim();
      // 보관된 상위(워크스페이스째 보관 포함)에 보내면 깨어나므로 보내지 않는다.
      if (!body || !(await isLiveAgent(paseo, parentId))) {
        // 보낼 곳이 없으면 되돌려 두고 다음 프롬프트 때 훅이 읽게 한다.
        await appendFile(file, `${body}\n`);
        return;
      }
      try {
        await paseo.agents.ref(parentId).send(`${INBOX_HEADER}\n${body}`, { sourceAgentId: agent.id, activeTurnBehavior: "queue" });
        console.log(`[dispatch-board] 하위 세션 직접 입력 전달: ${agent.id} → ${parentId}`);
      } catch (err) {
        // 보내지 못했으면 지우지 말고 되돌려 다음 프롬프트 때 훅이 읽게 한다.
        await appendFile(file, `${body}\n`);
        console.error("[dispatch-board] 하위 세션 직접 입력 전달 실패", agent.id, err instanceof Error ? err.message : err);
      }
    } catch (err) {
      console.error("[dispatch-board] 하위 세션 받은편지함 처리 실패", agent.id, err instanceof Error ? err.message : err);
    } finally {
      await rm(taken, { force: true });
    }
  }, FLUSH_DELAY_MS);
  timers.add(timer);
}
