import { existsSync } from "node:fs";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DELETED_COLUMN, type Board } from "../shared/contracts";
import { dataFile } from "./paths";

/** 작업 보드 칸 이동 이력. 한 줄에 이동 하나를 덧붙이기만 한다(board.json 은 지금 상태만 담는다). */
export const movesPath = () => dataFile("board-moves.jsonl");

/** manual: 사용자·에이전트 도구가 옮김(만들기·지우기 포함). auto: 세션·PR 상태에 따른 자동 이동과 세션 카드 생성. */
export type MoveBy = "manual" | "auto";

export interface BoardMove {
  at: string;
  cardId: string;
  /** null 이면 카드가 새로 생겼다. */
  from: string | null;
  /** null 이면 카드가 지워졌다. */
  to: string | null;
  /** 소급 추정 줄에는 없다. */
  by?: MoveBy;
  /** 이력을 남기기 전 카드를 createdAt·updatedAt 으로 소급한 줄. */
  estimated?: true;
}

export function columnsOf(board: Board) {
  return new Map(board.cards.map((c) => [c.id, c.column]));
}

/** 직전에 디스크에 있던 칸(before)과 이제 쓸 보드를 견주어 칸이 바뀐 카드마다 이동 하나를 만든다. */
export function diffMoves(before: Map<string, string>, board: Board, by: MoveBy): BoardMove[] {
  const at = new Date().toISOString();
  const moves: BoardMove[] = [];
  const kept = new Set<string>();
  for (const card of board.cards) {
    kept.add(card.id);
    const from = before.get(card.id) ?? null;
    if (from !== card.column) moves.push({ at, cardId: card.id, from, to: card.column, by });
  }
  for (const [cardId, from] of before) if (!kept.has(cardId)) moves.push({ at, cardId, from, to: null, by });
  return moves;
}

export async function appendMoves(moves: BoardMove[]) {
  if (!moves.length) return;
  try {
    await mkdir(dirname(movesPath()), { recursive: true });
    await appendFile(movesPath(), moves.map((m) => `${JSON.stringify(m)}\n`).join(""));
  } catch (error) {
    console.error("[dispatch-board] 칸 이동 이력을 못 남겼습니다", error);
  }
}

/**
 * 이력 파일이 없으면 지금 보드로 소급한다. createdAt 에 처음 칸으로 들어왔고, 「완료」·「삭제됨」 카드는 updatedAt 에 그 칸으로 옮겼다고 본다.
 * 처음 칸은 알 수 없어 「완료」·「삭제됨」 카드는 「진행 중」, 나머지는 지금 칸으로 둔다.
 */
export async function backfillMoves(board: Board) {
  if (existsSync(movesPath())) return;
  const moves: BoardMove[] = [];
  for (const card of board.cards) {
    const finished = card.column === "done" || card.column === DELETED_COLUMN;
    const first = finished ? "doing" : card.column;
    moves.push({ at: card.createdAt, cardId: card.id, from: null, to: first, estimated: true });
    if (first !== card.column) {
      const at = card.updatedAt > card.createdAt ? card.updatedAt : card.createdAt;
      moves.push({ at, cardId: card.id, from: first, to: card.column, estimated: true });
    }
  }
  moves.sort((a, b) => a.at.localeCompare(b.at));
  try {
    await mkdir(dirname(movesPath()), { recursive: true });
    await writeFile(movesPath(), moves.map((m) => `${JSON.stringify(m)}\n`).join(""), { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") console.error("[dispatch-board] 칸 이동 이력을 소급하지 못했습니다", error);
  }
}
