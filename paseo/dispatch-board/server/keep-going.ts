import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { PaseoApi } from "./paseo-api";
import { cardIdsOf } from "../shared/ask-dock";
import { formatResumeAt, isWorking, scheduledResumeAt } from "../shared/contracts";
import { KEEP_GOING_KEY, KEEP_GOING_MAX_MS, keepGoingOf, type KeepGoing } from "../shared/keep-going";
import { isAutoTurn, leaveQuestion, lineUp } from "./ask-dock";
import { limitStopped, type ListedAgent, type ListedEntries } from "./auto-resume";
import { recentEntries } from "./child-relay";
import { WINDOWS } from "./core/system";
import { cli, HOME } from "./exec";
import { fullPath } from "./paths";
import { listAllAgents } from "./list-all";
import { notifyAgent } from "./notify";
import type { TurnVerdict } from "./progress";
import { descendantsOf, isArchivedIn, liveWorkspaceIds, parentOf } from "./sessions";
import { turnItems } from "./turn-rows";

/** 이어 하기를 받아 돈 턴이 끝나면 잠깐 뒤 또 보낸다. */
const NEXT_MS = 5_000;
/** 사용자가 말을 건 턴이나 질문 뒤에는 사용자가 읽고 답할 만큼 둔다. */
const REPLY_MS = 5 * 60_000;
/** 바깥 일(하위 세션·CI)을 기다리는 세션은 이만큼 두고 본다. 잇따라 기다리면 세 배까지 늘린다. */
const WAIT_MS = 20 * 60_000;
/** 한 일 없는 턴이 잇따르면 이만큼씩 두고 보내고, 다 쓰면 쉰다. 오류로 끝난 턴은 마지막 간격으로 계속 다시 한다(장애가 길어도 밤이 통째로 멈추지 않게). */
const BACK_OFF = [1, 5, 15, 30].map((minutes) => minutes * 60_000);
/** 고친 것이 없어도 이보다 오래 돌았으면 조사처럼 일한 것으로 본다. */
const LONG_MS = 10 * 60_000;
/** 오류가 이만큼 잇따르면 알린다. */
const FAILS_TOLD = 3;

const iso = (at: number) => new Date(at).toISOString();
const write = (paseo: PaseoApi, id: string, state: KeepGoing | null) => paseo.agents.ref(id).setMetadata({ [KEEP_GOING_KEY]: state });

function spanText(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  return [hours ? `${hours}시간` : "", minutes % 60 ? `${minutes % 60}분` : ""].filter(Boolean).join(" ");
}

function nudgeText(state: KeepGoing, now: number) {
  return [
    `[계속] 사용자가 정한 ${formatResumeAt(state.until)} 까지 ${spanText(Date.parse(state.until) - now)} 남았습니다. 멈추지 말고 이어서 하세요.${state.told ? (state.idle ? " 앞 턴에서 한 일이 없었습니다. 같은 확인을 되풀이하지 말고 다른 할 일을 찾습니다. 정말 없으면 남은 것과 정할 것을 보고하고 session_keep_going 으로 끕니다." : " 끝났으면 다음 할 일을 스스로 찾고, 물을 것은 남겨 둡니다.") : ""}`,
    ...(state.goal ? [`할 일: ${state.goal}`] : []),
    ...(state.told
      ? []
      : [
          "- 하던 일이 끝났으면 사용자가 앞에서 부탁한 것의 테두리 안에서 다음으로 나아질 것을 스스로 찾아서 합니다.",
          "- 사용자가 정해야 할 것은 묻고 기다리지 말고 남겨 둔 채 다른 일을 합니다.",
          "- 되돌리기 어려운 일(머지·배포·삭제·밖으로 보내기)은 이 메시지로 허락된 것이 아닙니다.",
          "- 정말 더 할 일이 없을 때만 session_keep_going 에 until 을 null 로 넣어 끄고 까닭을 보고합니다.",
        ]),
  ].join("\n");
}

const deadlineText = (state: KeepGoing) =>
  `[계속] 사용자가 정한 ${formatResumeAt(state.until)} 이 되었습니다. 새 일은 시작하지 말고 하던 것을 마무리한 뒤, 그동안 한 일과 남은 것, 사용자가 정할 것을 보고하세요.`;

/** 정한 시각까지 계속을 걸거나 끈다. 쉬고 있는 세션은 바로 이어 하기를 받는다. goal 을 비우면 앞서 건 것을 둔다. */
export function setKeepGoing(paseo: PaseoApi, input: { agentId: string; until: string | null; goal?: string }) {
  return inLine(input.agentId, () => set(paseo, input));
}
async function set(paseo: PaseoApi, { agentId, until, goal }: { agentId: string; until: string | null; goal?: string }) {
  if (until === null) {
    await write(paseo, agentId, null);
    return { ok: true as const };
  }
  const at = Date.parse(until);
  const now = Date.now();
  if (Number.isNaN(at) || at <= now) throw new Error("시각을 읽지 못했거나 지난 시각입니다.");
  if (at - now > KEEP_GOING_MAX_MS) throw new Error("사흘 안의 시각만 정할 수 있습니다.");
  const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
  if (agent && parentOf(agent)) throw new Error("하위 세션에는 걸지 않습니다. 상위 세션에 걸면 상위 세션이 하위 세션을 이어 시킵니다.");
  const before = keepGoingOf(agent?.metadata);
  await write(paseo, agentId, { until: iso(at), goal: goal?.trim() || before?.goal || null, at: agent && stopped(agent.status) ? iso(now) : null, nudgedAt: null, idle: 0, fails: 0, waits: 0, told: false, paused: false });
  return { ok: true as const };
}

/** 핑·compact 처럼 세션의 일이 아닌 턴. 앞서 정한 때를 그대로 둔다. */
const NOT_WORK = /^(\[session-keeper\]|\/compact\b)/;
/** 세션마다 상태를 차례로 읽고 쓴다(턴 시작·끝과 점검이 겹친다). */
const inLine = lineUp();
/** 마지막에 시작한 턴. 사용자가 다른 말을 보내느라 끊긴 턴이 새 턴 뒤에 끝을 알려 와 쉬게 만들지 않게. */
const latestTurn = new Map<string, string>();

async function messagesOf(paseo: PaseoApi, agentId: string, turnId: string) {
  return (await recentEntries(paseo, agentId, 1)).flatMap((e) => (e.turnId === turnId && e.item?.type === "user_message" ? [{ text: (e.item.agentMessage?.text ?? e.item.text ?? "").trim(), byAgent: Boolean(e.item.agentMessage) }] : []));
}
const isNudge = (text: string) => text.startsWith("[계속]");
const byPerson = (m: { text: string; byAgent: boolean }) => !m.byAgent && !isNudge(m.text) && !isAutoTurn(m.text);

/** 턴이 시작되면 앞 턴이 정한 때를 지운다. 사용자가 말을 걸었으면 쉬던 것도 풀어, 그 턴이 띄운 질문부터 다룬다. */
export function keepGoingTurnStart(paseo: PaseoApi, agent: { id: string; parentAgentId: string | null }, turnId: string | null) {
  if (agent.parentAgentId || !turnId) return Promise.resolve();
  latestTurn.set(agent.id, turnId);
  return inLine(agent.id, async () => {
    const state = keepGoingOf((await paseo.agents.ref(agent.id).refresh())?.agent.metadata);
    if (!state) return;
    const first = (await messagesOf(paseo, agent.id, turnId))[0];
    if (!first || NOT_WORK.test(first.text) || isNudge(first.text)) return;
    await write(paseo, agent.id, { ...state, at: null, nudgedAt: null, ...(byPerson(first) ? { paused: false, idle: 0, fails: 0 } : {}) });
  });
}

const SENT = /\bgit (?:commit|push|merge|rebase)\b(?!-)|\bgh (?:pr|issue) (?:create|edit|comment|merge)\b/;
/** 도구를 이만큼 썼으면 고친 것이 없어도 조사처럼 일한 것으로 본다. */
const MANY_CALLS = 10;

/** 웹을 이만큼 찾아봤으면 조사한 것으로 본다. */
const MANY_READS = 3;
/** 보기만 하는 명령. 이것뿐인 턴은 같은 폴더에서 다른 세션이 고친 것이 있어도 일한 것이 아니다. */
const LOOKING = /^(?:git (?:-C \S+ )?(?:status|diff|log|show|fetch|branch|rev-parse|merge-base|ls-files)|gh (?:pr|run|issue|api|repo) ?(?!create|edit|comment|merge|close|rerun)|cat|ls|rg|grep|head|tail|sed -n|awk|jq|wc|sort|uniq|cut|tr|sleep|date|echo|printf|pwd|cd|ps|curl|find|stat|test|true|\[)\b/;
const looksOnly = (command: string) =>
  command.split(/&&|\|\||[;|\n]/).map((c) => c.trim().replace(/^(?:\w+=\S+\s+)+/, "")).filter((c) => c && !c.startsWith("#")).every((c) => LOOKING.test(c));

/** 명령에 적힌 홈 폴더 안의 경로와, 명령이 옮겨 간 폴더. Windows 의 세션은 드라이브를 `C:/…`·`/c/…` 로 적는다. */
const IN_HOME = WINDOWS ? /(?:~|\$HOME|(?:[A-Za-z]:|\/[A-Za-z])[\\/]+Users)[\\/][^\s"';&|<>()]+/g : /(?:~|\$HOME|\/Users)\/[^\s"';&|<>()]+/g;
const WENT = WINDOWS ? /(?:\bcd|\bgit -C)\s+["']?((?:~|\$HOME|[A-Za-z]:)?[\\/][^\s"';&|]+)/g : /(?:\bcd|\bgit -C)\s+["']?((?:~|\$HOME)?\/[^\s"';&|]+)/g;

/** 그 폴더의 레포에서 since 뒤에 고친 파일이나 커밋이 있는지. */
const touchedSince = (path: string, since: number) => stat(path).then((s) => s.mtimeMs > since, () => null);

async function changedIn(dir: string, since: number) {
  const git = (...args: string[]) => cli("git", ["-C", dir, ...args]).catch(() => "");
  if (Number(await git("log", "-1", "--format=%ct")) * 1000 > since) return true;
  const root = (await git("rev-parse", "--show-toplevel")).trim();
  // 지우거나 이름을 바꾼 파일은 없으므로 그것이 있던 폴더가 바뀐 때를 본다. 이름을 바꾼 것은 앞 이름이 따로 한 칸을 차지하고 상태 글자가 없다.
  const files = (await git("status", "--porcelain", "-z", "-uall")).split("\0").filter(Boolean).slice(0, 2000);
  return (await Promise.all(files.map((f) => touchedSince(join(root, f.slice(3)), since).then((t) => t ?? touchedSince(dirname(join(root, f.slice(3))), since))))).includes(true);
}

/**
 * 이 턴에 파일을 고쳤거나 커밋했거나 하위 세션을 시켰다. 확인만 한 턴이 끝없이 되풀이되지 않게 본다.
 * 셸 명령은 글만 보고 고쳤는지 알 수 없어(확인한 것을 /tmp 에 적기, 스크립트로 고치기) 세션 폴더와 명령이 간 폴더의 git 을 본다.
 */
async function didWork(paseo: PaseoApi, agentId: string, cwd: string, turnId: string, since: number) {
  const calls = (await turnItems(paseo, agentId, turnId)).filter((item) => item.type === "tool_call");
  if (calls.length >= MANY_CALLS) return true;
  const commands = calls.flatMap((item) => (item.detail?.type === "shell" ? [item.detail.command ?? ""] : []));
  if (calls.some((item) => /^(edit|write)$/.test(item.detail?.type ?? "") || (item.detail?.type !== "shell" && /create_agent|send_agent_prompt|^mcp__.*(create|update|write|add|move)/.test(item.name ?? "")))) return true;
  if (commands.some((c) => SENT.test(c))) return true;
  if (calls.filter((item) => /WebSearch|WebFetch|web[-_]?(search|fetch)/i.test(item.name ?? "")).length >= MANY_READS) return true;
  const doing = commands.filter((c) => !looksOnly(c));
  if (!doing.length) return false;
  // 레포 밖 보고서처럼 git 에 남지 않는 파일. 확인한 것을 적어 두는 /tmp 는 뺀다.
  const paths = doing.flatMap((c) => [...c.matchAll(IN_HOME)].map((m) => fullPath(m[0].replace(/^(~|\$HOME)/, HOME))));
  if ((await Promise.all([...new Set(paths)].slice(0, 20).map((p) => stat(p).then((s) => s.isFile() && s.mtimeMs > since, () => false)))).includes(true)) return true;
  const dirs = new Set([cwd, ...commands.flatMap((c) => [...c.matchAll(WENT)].map((m) => fullPath(m[1].replace(/^(~|\$HOME)/, HOME))))]);
  return (await Promise.all([...dirs].slice(0, 6).map((dir) => changedIn(dir, since)))).includes(true);
}

/** 턴이 끝나면 다음 이어 하기를 언제 보낼지 정한다. finishTurnWait 가 판정 대기를 지우기 전에 부른다. */
export function keepGoingTurnEnd(paseo: PaseoApi, agent: { id: string; title: string | null; parentAgentId: string | null }, turnId: string | null, outcome: { kind: "completed" | "failed" | "canceled"; error?: { message: string } }, verdict: TurnVerdict | null) {
  if (agent.parentAgentId) return Promise.resolve();
  return inLine(agent.id, async () => {
    const current = (await paseo.agents.ref(agent.id).refresh())?.agent;
    const state = keepGoingOf(current?.metadata);
    if (!current || !state) return;
    // 끝을 다루기 전에 다음 턴이 시작됐으면 그 턴이 정한다.
    if (turnId && (latestTurn.get(agent.id) ?? turnId) !== turnId) return;
    const now = Date.now();
    if (outcome.kind === "canceled") return void (await write(paseo, agent.id, { ...state, at: null, nudgedAt: null, paused: true }));
    const messages = turnId ? await messagesOf(paseo, agent.id, turnId) : [];
    const spoke = messages.some(byPerson);
    if (state.paused && !spoke) return;
    if (messages[0] && NOT_WORK.test(messages[0].text) && !spoke) return;
    if (outcome.kind === "failed") {
      const fails = state.fails + 1;
      await write(paseo, agent.id, { ...state, at: iso(now + BACK_OFF[Math.min(fails, BACK_OFF.length - 1)]), nudgedAt: null, fails, waits: 0, paused: false });
      if (fails === FAILS_TOLD) notifyAgent(agent.id, "오류가 잇따라 뜸하게 다시 하고 있습니다", `${agent.title ?? agent.id} · ${(outcome.error?.message ?? "").slice(0, 120)}`, `keep-going:${agent.id}`);
      return;
    }
    const busy = verdict?.waiting || descendantsOf((await listAllAgents(paseo)).entries.map((e) => e.agent), agent.id).some(isWorking);
    // 기다리던 것이 와서 돈 턴이면 새로 기다리는 것이다. 이어 하기를 받고도 또 기다린 것만 잇따른 것으로 센다.
    const waits = !busy ? 0 : state.nudgedAt ? state.waits + 1 : 1;
    const idle = busy || spoke || !state.nudgedAt || now - Date.parse(state.nudgedAt) >= LONG_MS || (turnId && (await didWork(paseo, agent.id, current.cwd, turnId, Date.parse(state.nudgedAt)))) ? 0 : state.idle + 1;
    if (idle > BACK_OFF.length) {
      await write(paseo, agent.id, { ...state, at: null, nudgedAt: null, idle: 0, waits: 0, fails: 0, paused: true });
      notifyAgent(agent.id, "할 일을 찾지 못해 쉽니다", `${agent.title ?? agent.id} · 할 일을 보내면 ${formatResumeAt(state.until)} 까지 이어 갑니다`, `keep-going:${agent.id}`);
      return;
    }
    const next = now + (busy ? WAIT_MS * Math.min(waits, 3) : idle ? BACK_OFF[idle - 1] : spoke ? REPLY_MS : NEXT_MS);
    // 이 턴이 띄운 시안·폼은 사용자가 고를 만큼 둔다. 카드 id 끝이 띄운 때다.
    const shown = Number(/\d{13}$/.exec(cardIdsOf(current.metadata).card ?? "")?.[0] ?? 0);
    await write(paseo, agent.id, { ...state, at: iso(Math.max(next, shown + REPLY_MS)), nudgedAt: null, idle, waits, fails: 0, paused: false });
  });
}

/** 질문을 처음 본 때. 이 뒤로 REPLY_MS 가 지나도 답이 없으면 남겨 두고 다른 일을 하게 한다. */
const askedAt = new Map<string, number>();
type Pending = { id: string; kind?: string; name?: string; title?: string; input?: Record<string, unknown> };
/** 사용자를 기다리는 질문과 도구 승인. */
const waitsOf = (agent: ListedAgent) => ((agent.pendingPermissions ?? []) as Pending[]).filter((p) => p.name === "AskUserQuestion" || p.kind === "tool");
const stopped = (status: string) => status !== "running" && status !== "initializing";

/** 이 세션을 다음에 볼 때들(server/due.ts). below 는 하위 세션들이다. */
export function keepGoingTimes(agent: ListedAgent, below: readonly ListedAgent[]): number[] {
  const state = keepGoingOf(agent.metadata);
  if (!state) return [];
  const times = [Date.parse(state.until)];
  if (state.paused) return times;
  for (const { id } of [agent, ...below].flatMap(waitsOf)) times.push((askedAt.get(id) ?? Date.now()) + REPLY_MS);
  if (state.at && canNudge(agent)) times.push(Date.parse(state.at));
  return times;
}

/** 쉬고 있고, 기다리는 요청이나 다른 이어 하기(작업 예약·한도 초기화 뒤)가 없다. */
const canNudge = (agent: ListedAgent) => stopped(agent.status) && !agent.pendingPermissions?.length && !scheduledResumeAt(agent.metadata) && !limitStopped(agent);

/** 때가 된 세션에 이어 하기를 보내고, 답 없는 질문을 남겨 두고, 정한 시각이 지난 것을 끝낸다. 다룬 일이 있으면 true. */
export async function tendKeepGoing(paseo: PaseoApi, listed: ListedEntries): Promise<boolean> {
  const kept = listed.map((e) => e.agent).filter((agent) => keepGoingOf(agent.metadata) && !agent.archivedAt);
  if (!kept.length) return false;
  const archived = isArchivedIn(await liveWorkspaceIds(paseo));
  let touched = false;
  for (const agent of kept) {
    const below = descendantsOf(listed.map((e) => e.agent), agent.id).filter((a) => !archived(a));
    await inLine(agent.id, () => (archived(agent) ? write(paseo, agent.id, null).then(() => true) : tend(paseo, agent.id, below))).then(
      (did) => (touched ||= did),
      (error: unknown) => console.error("[dispatch-board] 정한 시각까지 계속 실패", agent.id, error instanceof Error ? error.message : error),
    );
  }
  return touched;
}

/** 답이 없는 질문을 남겨 두고 세션에 돌려준다. 하위 세션의 질문도 사용자가 볼 상위 세션에 남긴다. 도구 승인은 거절로 돌려주고 보고에 적게 한다. */
async function putAside(paseo: PaseoApi, root: ListedAgent, asker: ListedAgent, until: string, now: number) {
  let touched = false;
  for (const { id, input, name, title } of waitsOf(asker)) {
    const at = askedAt.get(id) ?? now;
    askedAt.set(id, at);
    if (now - at < REPLY_MS) continue;
    touched = true;
    askedAt.delete(id);
    if (name !== "AskUserQuestion") {
      await paseo.agents.ref(asker.id).respondToPermission({
        requestId: id,
        response: { behavior: "deny", message: `사용자가 자리에 없어 허락받지 못했습니다. 다른 방법으로 같은 일을 하지 말고, 마지막 보고에 「허락이 필요한 것」으로 적은 뒤 허락이 없어도 되는 다른 일을 ${formatResumeAt(until)} 까지 이어서 하세요.` },
      });
      notifyAgent(root.id, "허락을 기다리던 일을 건너뛰었습니다", `${asker.title ?? asker.id} · ${title ?? name ?? "도구"}`, `keep-going:${id}`);
      continue;
    }
    const child = asker.id !== root.id;
    const left = await leaveQuestion(paseo, root.id, input, child ? `하위 세션 「${asker.title ?? "제목 없음"}」` : undefined);
    const where = left ? `이 질문은 사용자가 돌아와 답할 수 있게 ${child ? "상위 세션에 " : ""}남겨 두었으니 다시 묻지 말고` : "이 질문은 화면에 남기지 못했으니 마지막 보고에 「정할 것」으로 적고";
    await paseo.agents.ref(asker.id).respondToPermission({
      requestId: id,
      response: { behavior: "deny", message: `사용자가 자리에 없습니다. ${where}, 답이 없어도 되는 다른 일을 ${formatResumeAt(until)} 까지 이어서 하세요. 답이 오면 메시지로 갑니다.` },
    });
  }
  return touched;
}

async function tend(paseo: PaseoApi, agentId: string, below: readonly ListedAgent[], now = Date.now()): Promise<boolean> {
  const handle = paseo.agents.ref(agentId);
  const agent = (await handle.refresh())?.agent as ListedAgent | undefined;
  const state = keepGoingOf(agent?.metadata);
  if (!agent || !state || agent.archivedAt) return false;
  if (Date.parse(state.until) <= now) {
    await write(paseo, agent.id, null);
    // 돌고 있으면 그 턴 뒤에, 쉬고 있으면 바로 그동안의 보고를 받는다. 자리를 비웠다 돌아온 사람이 가장 먼저 볼 것이다.
    if (agent.status === "running" || (state.told && !state.paused && canNudge(agent))) await handle.send(deadlineText(state), { activeTurnBehavior: "queue" });
    else if (!state.paused) notifyAgent(agent.id, "계속하기로 한 시각이 되었습니다", agent.title ?? agent.id, `keep-going:${agent.id}`);
    return true;
  }
  if (state.paused) return false;
  let touched = false;
  for (const asker of [agent, ...below]) touched = (await putAside(paseo, agent, asker, state.until, now)) || touched;
  if (!canNudge(agent)) return touched;
  // 턴이 끝난 뒤 판정이 오는 몇 초 사이거나, 데몬이 다시 떠 턴 끝을 놓쳤다. 판정이 오면 그것이 덮는다.
  if (!state.at) {
    await write(paseo, agent.id, { ...state, at: iso(now + REPLY_MS) });
    return true;
  }
  if (Date.parse(state.at) > now) return touched;
  // 먼저 적고 보낸다. 적지 못하면 보내지 않아 같은 메시지가 되풀이되지 않는다.
  await write(paseo, agent.id, { ...state, at: null, nudgedAt: iso(now), told: true });
  await handle.send(nudgeText(state, now), { activeTurnBehavior: "queue" }).catch(async (error: unknown) => {
    await write(paseo, agent.id, { ...state, at: iso(now + REPLY_MS) }).catch(() => undefined);
    throw error;
  });
  console.log(`[dispatch-board] 정한 시각까지 이어 하기: ${agent.id} ${agent.title ?? ""}`);
  return true;
}
