import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { PaseoApi } from "./paseo-api";
import { BOARD_COLUMNS, DELETED_COLUMN, isOldCard, isRoutineLabels, NEW_CARD_TITLE, NEWEST_FIRST_COLUMNS, type Board, type BoardCard, type CardAttachment, type ScheduledStart } from "../shared/contracts";
import { fileName } from "../shared/paths";
import { appendMoves, backfillMoves, columnsOf, diffMoves, type MoveBy } from "./board-moves";
import { rename, WINDOWS } from "./core/system";
import { fileStamp } from "./exec";
import { listAllAgents } from "./list-all";
import { dataFile } from "./paths";

export const boardPath = () => dataFile("board.json");
export const attachmentsDir = () => dataFile("board-attachments");
/** base64 로 RPC 에 실어 오므로 너무 큰 파일은 받지 않는다. */
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
/** 새 세션 카드가 들어가는 칸. */
const SESSION_COLUMN = "doing";
const DONE_COLUMN = "done";
/**
 * 하위 세션의 상위 세션 id. Paseo 는 상위 세션을 보관할 때 다른 워크스페이스에 있거나 탭이 열린 하위 세션을
 * 보관하지 않고 `paseo.parent-agent-id` 라벨만 지워 떼어 내므로, 떼어진 뒤에도 알아보게 metadata 에 적어 둔다.
 */
export const PARENT_METADATA_KEY = "dispatch-board.parent";

let queue: Promise<unknown> = Promise.resolve();
/** 읽고-고치고-쓰기를 한 줄로 세워 동시 요청이 서로의 변경을 덮지 않게 한다. */
function serial<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
}

function empty(): Board {
  return { columns: BOARD_COLUMNS.map((c) => ({ ...c })), cards: [] };
}

/** 마지막으로 읽은(쓴) board.json 의 카드별 칸. save() 가 견주어 칸 이동을 이력(board-moves.jsonl)에 남긴다. */
let persisted = new Map<string, string>();

async function load(): Promise<Board | null> {
  if (!existsSync(boardPath())) return null;
  const board = JSON.parse(await readFile(boardPath(), "utf8")) as Board;
  persisted = columnsOf(board);
  await backfillMoves(board);
  return board;
}

/** 마지막으로 읽은 board.json 과 그때의 파일 상태. */
let viewed: { stamp: string; board: Board } | null = null;

/** 읽기만 할 board.json. 파일이 그대로면 다시 읽고 해석하지 않는다. 여럿이 같은 객체를 쓰므로 고치지 않는다. 파일이 없으면 null. */
async function view(): Promise<Board | null> {
  if (!existsSync(boardPath())) return null;
  const stamp = await fileStamp(boardPath());
  if (viewed?.stamp !== stamp) viewed = { stamp, board: JSON.parse(await readFile(boardPath(), "utf8")) as Board };
  return viewed.board;
}

async function save(board: Board, by: MoveBy = "auto") {
  // 쓰기 전에 견준다. 쓰는 동안 serial 밖의 load()(nextCardStartAt)가 persisted 를 새 내용으로 바꿔도 이동을 놓치지 않게.
  const moves = diffMoves(persisted, board, by);
  const tmp = `${boardPath()}.tmp`;
  await mkdir(dirname(tmp), { recursive: true });
  await writeFile(tmp, `${JSON.stringify(board, null, 2)}\n`);
  await rename(tmp, boardPath());
  persisted = columnsOf(board);
  await appendMoves(moves);
  const done = moves.flatMap((m) => (m.to === DONE_COLUMN && m.from ? board.cards.filter((c) => c.id === m.cardId && c.sessionId) : []));
  if (done.length) onCardsDone?.(done, board);
}

/** 세션 카드가 다른 칸에서 「완료」로 옮겨질 때(자동·직접 모두) 부른다. 확장의 onCardsDone 이 쓴다. */
let onCardsDone: ((cards: BoardCard[], board: Board) => void) | null = null;
export function setCardsDoneListener(listener: typeof onCardsDone) {
  onCardsDone = listener;
}

function newCard(input: {
  title: string;
  column: string;
  body?: string;
  sessionId?: string | null;
  autoTitle?: boolean;
}): BoardCard {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    title: input.title.trim(),
    body: input.body?.trim() ?? "",
    column: input.column,
    sessionId: input.sessionId ?? null,
    autoTitle: input.autoTitle ?? false,
    pinned: false,
    repo: null,
    project: null,
    attachments: [],
    createdAt: now,
    updatedAt: now,
  };
}

/** 칸 안 index 자리에 넣는다. cards 배열 순서가 곧 칸 안 순서다. index 가 없으면 NEWEST_FIRST_COLUMNS 규칙을 따른다. */
function insert(board: Board, card: BoardCard, index?: number) {
  const inColumn = board.cards.filter((c) => c.column === card.column);
  if (index === undefined && NEWEST_FIRST_COLUMNS.includes(card.column)) index = 0;
  if (index === undefined || index >= inColumn.length) {
    const last = inColumn[inColumn.length - 1];
    const at = last ? board.cards.indexOf(last) + 1 : board.cards.length;
    board.cards.splice(at, 0, card);
    return;
  }
  board.cards.splice(board.cards.indexOf(inColumn[Math.max(0, index)]), 0, card);
}

function sessionTitle(agent: { title: string | null; cwd: string }) {
  return agent.title?.trim() || fileName(agent.cwd) || "세션";
}

/** 처음 만들 때는 지금 떠 있는 최상위 세션을 「진행 중」 카드로 채운다. */
async function create(paseo: PaseoApi): Promise<Board> {
  const board = empty();
  try {
    const { entries } = await listAllAgents(paseo);
    for (const { agent } of entries) {
      if (agent.background || agent.archivedAt || agent.labels?.["paseo.parent-agent-id"]) continue;
      board.cards.push(newCard({ title: sessionTitle(agent), column: SESSION_COLUMN, sessionId: agent.id, autoTitle: true }));
    }
  } catch (error) {
    console.error("[dispatch-board] 세션 목록을 못 읽어 빈 보드로 시작합니다", error);
  }
  await save(board);
  return board;
}

/** 가벼운 보드(shared getBoard 참고). 지난 「삭제됨」 카드는 작업 사이드바 「삭제됨」 목록에 남도록 본문·첨부만 비운다. */
export function slimBoard(board: Board): Board {
  const now = Date.now();
  return {
    ...board,
    cards: board.cards.flatMap((c) => (!isOldCard(c, now) ? [c] : c.column === "deleted" ? [{ ...c, body: "", attachments: [] }] : [])),
  };
}

export function getBoard(paseo: PaseoApi) {
  return serial(async () => (await load()) ?? (await create(paseo)));
}

/** 화면에 보낼 보드. 고치지 않는 곳만 쓴다(고칠 곳은 getBoard). */
export function viewBoard(paseo: PaseoApi) {
  return serial(async () => (await view()) ?? (await create(paseo)));
}

async function mutate(paseo: PaseoApi, change: (board: Board) => void, by: MoveBy = "manual") {
  return serial(async () => {
    const board = (await load()) ?? (await create(paseo));
    change(board);
    await save(board, by);
    return board;
  });
}

function find(board: Board, id: string) {
  const card = board.cards.find((c) => c.id === id);
  if (!card) throw new Error("카드가 없습니다. 다른 곳에서 지워졌을 수 있습니다.");
  return card;
}

export function addCard(
  paseo: PaseoApi,
  input: { title: string; column: string; body?: string; sessionId?: string | null; index?: number },
) {
  return mutate(paseo, (board) => insert(board, newCard(input), input.index));
}

export function updateCard(
  paseo: PaseoApi,
  input: { id: string; title?: string; body?: string; sessionId?: string | null; parentId?: string | null },
) {
  return mutate(paseo, (board) => {
    const card = find(board, input.id);
    if (input.title !== undefined && input.title.trim() && input.title.trim() !== card.title) {
      card.title = input.title.trim();
      card.autoTitle = false;
    }
    if (input.body !== undefined) card.body = input.body.trim();
    if (input.sessionId !== undefined) card.sessionId = input.sessionId;
    if (input.parentId !== undefined) card.parentId = input.parentId;
    card.updatedAt = new Date().toISOString();
  });
}

/** 직접 옮겨 멈춘 자동 이동을 다시 켠다. 다음 동기화가 세션·PR 상태에 맞는 칸으로 옮긴다. */
export function resumeAutoMove(paseo: PaseoApi, cardId: string) {
  return mutate(paseo, (board) => {
    find(board, cardId).pinned = false;
  });
}

export function moveCard(paseo: PaseoApi, input: { id: string; column: string; index?: number }) {
  return mutate(paseo, (board) => {
    const card = find(board, input.id);
    board.cards.splice(board.cards.indexOf(card), 1);
    if (card.column !== input.column) {
      card.pinned = true;
      // 「완료」로 들어오면 세션 보관을 예약하고, 「완료」에서 나가면 예약을 지운다.
      card.archivePending = input.column === DONE_COLUMN;
    }
    card.column = input.column;
    card.updatedAt = new Date().toISOString();
    insert(board, card, input.index);
  });
}

/*
 * 세션에 연결된 카드의 첨부 파일은 카드를 지우거나 첨부를 빼도 남긴다.
 * 그 세션 채팅의 첫 메시지가 파일 경로로 썸네일을 그리고, Claude 가 그 경로를 다시 읽을 수 있다.
 */
export async function removeCard(paseo: PaseoApi, input: { id: string; ifEmpty?: boolean }) {
  let linked = false;
  const board = await mutate(paseo, (board) => {
    if (input.ifEmpty) {
      const card = board.cards.find((c) => c.id === input.id);
      if (!card || card.title !== NEW_CARD_TITLE || card.body || card.sessionId || card.scheduledStart || card.attachments?.length) {
        linked = true;
        return;
      }
    }
    const card = find(board, input.id);
    linked = Boolean(card.sessionId);
    board.cards.splice(board.cards.indexOf(card), 1);
  });
  if (!linked) await rm(join(attachmentsDir(), basename(input.id)), { recursive: true, force: true });
  return board;
}

/** 하위 세션으로 시작한 카드를 지운다. 첨부 파일은 그 세션 첫 메시지가 쓰므로 남긴다(removeCard 의 연결된 카드와 같음). */
export function dropStartedCard(paseo: PaseoApi, cardId: string) {
  return mutate(paseo, (board) => {
    board.cards.splice(board.cards.indexOf(find(board, cardId)), 1);
  });
}

export function attachmentPath(cardId: string, attachment: CardAttachment) {
  const name = basename(attachment.name);
  // Windows 는 이런 글자가 든 파일을 만들지 못하고, `:` 뒤는 파일의 숨은 스트림에 쓴다.
  return join(attachmentsDir(), basename(cardId), `${attachment.id}-${WINDOWS ? name.replace(/[<>:"|?*]/g, "_") : name}`);
}

export async function attachFile(paseo: PaseoApi, input: { cardId: string; name: string; mimeType: string; data: string }) {
  const bytes = Buffer.from(input.data, "base64");
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw new Error(`${input.name}: 20MB 보다 큰 파일은 첨부할 수 없습니다.`);
  const attachment: CardAttachment = {
    id: randomUUID().slice(0, 8),
    name: basename(input.name),
    mimeType: input.mimeType || "application/octet-stream",
    size: bytes.length,
  };
  const path = attachmentPath(input.cardId, attachment);
  await mkdir(join(attachmentsDir(), basename(input.cardId)), { recursive: true });
  await writeFile(path, bytes);
  try {
    return await mutate(paseo, (board) => {
      const card = find(board, input.cardId);
      card.attachments = [...(card.attachments ?? []), attachment];
      card.updatedAt = new Date().toISOString();
    });
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
}

export async function detachFile(paseo: PaseoApi, input: { cardId: string; attachmentId: string }) {
  let removed: CardAttachment | undefined;
  const board = await mutate(paseo, (board) => {
    const card = find(board, input.cardId);
    removed = card.sessionId ? undefined : card.attachments?.find((a) => a.id === input.attachmentId);
    card.attachments = (card.attachments ?? []).filter((a) => a.id !== input.attachmentId);
    card.updatedAt = new Date().toISOString();
  });
  if (removed) await rm(attachmentPath(input.cardId, removed), { force: true });
  return board;
}

/** 카드 첨부와 그 파일 경로. */
export async function cardAttachments(paseo: PaseoApi, cardId: string) {
  const card = find(await getBoard(paseo), cardId);
  return (card.attachments ?? []).map((a) => ({ ...a, path: attachmentPath(cardId, a) }));
}

/** 디스크에서 바로 읽는다(카드를 지운 뒤에도 세션 채팅이 썸네일을 그릴 수 있게). */
export async function readAttachment(input: { cardId: string; attachmentId: string }) {
  const dir = join(attachmentsDir(), basename(input.cardId));
  const prefix = `${basename(input.attachmentId)}-`;
  const name = existsSync(dir) ? (await readdir(dir)).find((f) => f.startsWith(prefix)) : undefined;
  if (!name) throw new Error("첨부 파일이 없습니다. 지워졌을 수 있습니다.");
  return { data: (await readFile(join(dir, name))).toString("base64") };
}

/** 새 최상위 세션은 「진행 중」 맨 아래에 카드로 넣는다. 분배 세션의 하위 세션은 카드로 만들지 않는다. */
export function addSessionCard(
  paseo: PaseoApi,
  agent: {
    id: string;
    title: string | null;
    cwd: string;
    background: boolean;
    parentAgentId: string | null;
    metadata?: Record<string, unknown>;
  },
  /** 세션 폴더로 판정한 사용자 프로젝트. 주기 동기화를 기다리지 않고 처음부터 프로젝트에 넣는다. */
  project: string | null = null,
) {
  // 카드에서 「새 세션 시작」으로 만든 세션은 그 카드에 붙으므로 새 카드를 만들지 않는다.
  if (agent.background || agent.parentAgentId || agent.metadata?.["dispatch-board.card"]) return Promise.resolve(null);
  return mutate(paseo, (board) => {
    if (board.cards.some((c) => c.sessionId === agent.id)) return;
    insert(board, { ...newCard({ title: sessionTitle(agent), column: SESSION_COLUMN, sessionId: agent.id, autoTitle: true }), project });
  }, "auto");
}

/**
 * 카드가 없는 살아 있는 최상위 세션(보드 밖 세션)을 「진행 중」 맨 아래 카드로 올린다.
 * 생성 훅을 놓친 세션(플러그인이 꺼져 있던 때 만든 세션 등)이나 카드를 지운 세션을 주기 동기화가 메운다.
 * 카드에서 만든 세션은 그 카드가 남아 있으면 곧 그 카드에 붙으므로 건너뛴다.
 */
export function addMissingSessionCards(
  paseo: PaseoApi,
  agents: {
    id: string;
    title: string | null;
    cwd: string;
    background?: boolean;
    status: string;
    archivedAt?: string | null;
    labels?: Record<string, string>;
    metadata?: Record<string, unknown>;
  }[],
) {
  return serial(async () => {
    const board = (await load()) ?? (await create(paseo));
    const linked = new Set(board.cards.map((c) => c.sessionId));
    const cardIds = new Set(board.cards.map((c) => c.id));
    let added = 0;
    for (const agent of agents) {
      if (agent.background || agent.archivedAt || agent.status === "closed" || agent.labels?.["paseo.parent-agent-id"]) continue;
      if (isRoutineLabels(agent.labels)) continue; // 루틴 세션은 루틴 보드에서 본다.
      if (agent.metadata?.[PARENT_METADATA_KEY]) continue; // 상위 세션 보관 때 떼어진 하위 세션. 곧 같이 보관한다.
      if (linked.has(agent.id)) continue;
      const cardId = agent.metadata?.["dispatch-board.card"];
      if (typeof cardId === "string" && cardIds.has(cardId)) continue;
      insert(board, newCard({ title: sessionTitle(agent), column: SESSION_COLUMN, sessionId: agent.id, autoTitle: true }));
      added += 1;
    }
    // 바뀐 게 없으면 쓰지 않는다(주기 동기화가 매번 파일을 다시 쓰지 않게).
    if (added > 0) await save(board);
    return added;
  });
}

/** 보안 패치 PR 카드를 「진행 중」 맨 아래에 넣는다. 이미 그 PR 을 가진 카드(세션 카드 포함)가 있으면 넣지 않는다. */
export function addSecurityPrCards(
  paseo: PaseoApi,
  prs: { url: string; title: string; repo: string; project: string | null }[],
) {
  return serial(async () => {
    const board = (await load()) ?? (await create(paseo));
    const linked = new Set(board.cards.flatMap((c) => c.prUrls ?? []));
    let added = 0;
    for (const pr of prs) {
      if (linked.has(pr.url)) continue;
      insert(board, { ...newCard({ title: pr.title, column: SESSION_COLUMN }), prUrls: [pr.url], repo: pr.repo, project: pr.project });
      added += 1;
    }
    if (added > 0) await save(board);
    return added;
  });
}

/** 보안 패치 PR 카드 중 아직 자동 이동 대상인 것: 세션 없고, 직접 옮기지 않았고, 「완료」·「삭제됨」 밖. */
export function securityPrCards(board: Board, securityUrls: Set<string>) {
  return board.cards.filter(
    (c) =>
      !c.sessionId &&
      !c.pinned &&
      c.column !== DONE_COLUMN &&
      c.column !== DELETED_COLUMN &&
      c.prUrls?.length === 1 &&
      securityUrls.has(c.prUrls[0]),
  );
}

/** PR 이 머지·닫힌 보안 패치 PR 카드를 「완료」 맨 위로 옮긴다. 세션이 없으므로 보관 예약은 하지 않는다. */
export function finishSecurityPrCards(paseo: PaseoApi, securityUrls: Set<string>, finished: Set<string>) {
  return serial(async () => {
    const board = (await load()) ?? (await create(paseo));
    const cards = securityPrCards(board, securityUrls).filter((c) => finished.has(c.prUrls?.[0] as string));
    for (const card of cards) {
      board.cards.splice(board.cards.indexOf(card), 1);
      card.column = DONE_COLUMN;
      card.updatedAt = new Date().toISOString();
      insert(board, card);
    }
    if (cards.length) await save(board);
    return cards.length;
  });
}

/** 카드의 프로젝트를 직접 정한다(projectId null 은 「기타」). auto 면 직접 정한 것을 지워 다음 동기화가 자동으로 맞춘다. */
export function setCardProject(paseo: PaseoApi, input: { cardId: string; projectId: string | null; auto?: boolean }) {
  return mutate(paseo, (board) => {
    const card = find(board, input.cardId);
    card.projectManual = input.auto ? false : true;
    if (!input.auto) card.project = input.projectId;
  });
}

/**
 * 카드를 세션에 연결하고 「진행 중」 맨 아래로 옮긴다. 프로젝트를 골라 시작했으면 그 프로젝트로 직접 정한다.
 * 그 뒤로는 세션이 처음부터 연 카드처럼 제목이 세션 이름을 따라간다(세션 이름을 바꾸면 사이드바·보드도 바뀐다).
 */
export function addCardSession(paseo: PaseoApi, input: { cardId: string; sessionId: string; project?: string | null }) {
  return mutate(paseo, (board) => {
    const card = find(board, input.cardId);
    card.sessionId = input.sessionId;
    card.autoTitle = true;
    card.scheduledStart = undefined;
    card.scheduleError = undefined;
    if (input.project !== undefined) {
      card.project = input.project;
      card.projectManual = true;
    }
    card.pinned = false;
    card.updatedAt = new Date().toISOString();
    board.cards.splice(board.cards.indexOf(card), 1);
    card.column = SESSION_COLUMN;
    insert(board, card);
  });
}

/** 자동 시작을 예약하거나(start) 취소한다(null). 세션이 있는 카드는 예약하지 않는다. */
export function setScheduledStart(paseo: PaseoApi, input: { cardId: string; start: ScheduledStart | null }) {
  return mutate(paseo, (board) => {
    const card = find(board, input.cardId);
    if (input.start && card.sessionId) throw new Error("이미 세션에 연결된 카드입니다.");
    card.scheduledStart = input.start ?? undefined;
    card.scheduleError = undefined;
    card.updatedAt = new Date().toISOString();
  });
}

/** 세션 없는 카드의 예약 시작 시각(밀리초) 중 가장 이른 것. 없으면 null. */
export async function nextCardStartAt(): Promise<number | null> {
  // load() 는 persisted 를 바꾸므로 serial 밖에서는 파일만 읽는다(쓰는 중의 save 와 겹치면 이동 이력이 중복된다).
  const board = await view();
  const times = (board?.cards ?? []).flatMap((c) => (c.scheduledStart && !c.sessionId ? [Date.parse(c.scheduledStart.at)] : []));
  return times.length ? Math.min(...times) : null;
}

/**
 * 예약 시각이 지난 카드를 꺼내고 예약을 지운다(한 번만 시작하게). 세션이 생긴 카드에 남은 예약은 시작하지 않고 지운다.
 * 꺼낸 카드는 지우기 전 예약을 담아 돌려준다.
 */
export function takeDueStarts(now: number) {
  return serial(async () => {
    if (!(await view())?.cards.some((c) => c.scheduledStart)) return [];
    const board = await load();
    if (!board) return [];
    const due: (BoardCard & { scheduledStart: ScheduledStart })[] = [];
    let changed = false;
    for (const card of board.cards) {
      const start = card.scheduledStart;
      if (!start) continue;
      if (card.sessionId) {
        card.scheduledStart = undefined;
        changed = true;
      } else if (Date.parse(start.at) <= now) {
        due.push({ ...card, scheduledStart: start });
        card.scheduledStart = undefined;
        changed = true;
      }
    }
    if (changed) await save(board);
    return due;
  });
}

/** 예약 시작이 실패한 이유를 카드에 남긴다. */
export function setScheduleError(paseo: PaseoApi, cardId: string, message: string) {
  return mutate(paseo, (board) => {
    find(board, cardId).scheduleError = message;
  });
}

export interface SessionFacts {
  repo: string;
  /** 워크스페이스 제목(한국어로 바뀐 것). */
  title: string | null;
  archived: boolean;
  /** 세션이 삭제됐다(보관 포함 목록에 없다). 직접 옮긴 카드여도 「삭제됨」으로 보낸다. */
  deleted?: boolean;
  /** 세션 `pr` 라벨의 PR 들. 없으면(삭제된 세션) 카드의 기록을 그대로 둔다. */
  prUrls?: string[];
  /** 지금 실제로 보관됐는지(유예 없이). 없으면 카드 기록을 그대로 둔다. */
  isArchived?: boolean;
  /** 일정(Paseo 예약 작업)이 만든 세션. */
  scheduled?: boolean;
  /** 자동 판정한 사용자 프로젝트 id(null 은 「기타」). 없으면 카드 기록을 그대로 둔다. 직접 정한 카드는 덮지 않는다. */
  project?: string | null;
  pr: "open" | "merged" | null;
}

const AUTO_TARGET = { review: "review", done: "done" } as const;

/**
 * 세션 사실로 카드를 맞춘다. 제목·프로젝트는 늘 갱신하고, 직접 옮기지 않은 카드만 칸을 옮긴다.
 * PR 이 열리면 「검토」, 머지되거나 세션이 보관되면 「완료」. 바뀐 것이 없으면 쓰지 않는다.
 */
export function syncSessionCards(paseo: PaseoApi, facts: Map<string, SessionFacts>) {
  return serial(async () => {
    const board = (await load()) ?? (await create(paseo));
    let changed = false;
    for (const card of [...board.cards]) {
      const fact = card.sessionId ? facts.get(card.sessionId) : undefined;
      if (!fact) continue;
      if (fact.isArchived !== undefined && card.archived !== fact.isArchived) {
        card.archived = fact.isArchived;
        changed = true;
      }
      if (fact.scheduled !== undefined && Boolean(card.scheduled) !== fact.scheduled) {
        card.scheduled = fact.scheduled;
        changed = true;
      }
      if (fact.prUrls && fact.prUrls.join(" ") !== (card.prUrls ?? []).join(" ")) {
        card.prUrls = fact.prUrls;
        changed = true;
      }
      if (fact.project !== undefined && !card.projectManual && (card.project ?? null) !== fact.project) {
        card.project = fact.project;
        changed = true;
      }
      if (fact.repo && card.repo !== fact.repo) {
        card.repo = fact.repo;
        changed = true;
      }
      if (card.autoTitle && fact.title && card.title !== fact.title) {
        card.title = fact.title;
        changed = true;
      }
      if (fact.deleted) {
        if (card.column === DELETED_COLUMN) continue;
        console.log(`[dispatch-board] 삭제된 세션 카드 정리: ${card.sessionId} ${card.column} → ${DELETED_COLUMN} ${card.title}`);
        board.cards.splice(board.cards.indexOf(card), 1);
        card.column = DELETED_COLUMN;
        card.updatedAt = new Date().toISOString();
        insert(board, card);
        changed = true;
        continue;
      }
      if (card.pinned) continue;
      // PR 라벨이 빠지면(잘못 붙은 PR 을 뗀 경우) 자동으로 「검토」에 온 카드를 「진행 중」으로 되돌린다.
      const target =
        fact.archived || fact.pr === "merged"
          ? AUTO_TARGET.done
          : fact.pr === "open"
            ? AUTO_TARGET.review
            : card.column === AUTO_TARGET.review && !fact.prUrls?.length && fact.prUrls !== undefined
              ? SESSION_COLUMN
              : null;
      if (!target || card.column === target) continue;
      // 이미 「완료」인 카드를 「검토」로 되돌리지 않는다.
      if (card.column === "done" && target === "review") continue;
      board.cards.splice(board.cards.indexOf(card), 1);
      // 자동 이동은 로그로 남겨, 잘못 옮겨진 카드가 있을 때 어떤 사실로 옮겼는지 되짚을 수 있게 한다.
      console.log(
        `[dispatch-board] 카드 자동 이동: ${card.sessionId} ${card.column} → ${target} (보관 ${fact.archived ? "예" : "아니오"}, PR ${fact.pr ?? "없음"}) ${card.title}`,
      );
      card.column = target;
      if (target === DONE_COLUMN) card.archivePending = true;
      card.updatedAt = new Date().toISOString();
      insert(board, card);
      changed = true;
    }
    if (changed) await save(board);
    return changed;
  });
}

/** 작업 완료: 카드를 「완료」 맨 위로 옮기고 고정한다(자동 이동이 다시 옮기지 않게). */
export function completeCard(paseo: PaseoApi, cardId: string) {
  return mutate(paseo, (board) => {
    const card = find(board, cardId);
    board.cards.splice(board.cards.indexOf(card), 1);
    card.column = "done";
    card.pinned = true;
    card.updatedAt = new Date().toISOString();
    insert(board, card);
  });
}

/** 보관 예약을 지운다(보관했거나, 세션이 이미 보관·삭제됐거나, 카드가 「완료」를 떠났을 때). */
export function clearArchivePending(paseo: PaseoApi, cardIds: string[]) {
  if (!cardIds.length) return Promise.resolve(null);
  return mutate(paseo, (board) => {
    for (const card of board.cards) if (cardIds.includes(card.id)) card.archivePending = false;
  });
}

/** 루틴 세션에 붙은 카드를 지운다(루틴 세션은 작업 보드에 두지 않는다). 지울 게 없으면 쓰지 않는다. */
export function removeRoutineCards(paseo: PaseoApi, routineIds: Set<string>) {
  return serial(async () => {
    const board = (await load()) ?? (await create(paseo));
    const kept = board.cards.filter((c) => !c.sessionId || !routineIds.has(c.sessionId));
    if (kept.length === board.cards.length) return 0;
    const removed = board.cards.length - kept.length;
    board.cards = kept;
    await save(board);
    return removed;
  });
}
