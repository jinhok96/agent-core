import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import type { PaseoApi } from "./paseo-api";
import type { Board, FileChangeKind } from "../shared/contracts";
import { commentLine, ledgerItem, type Review, type ReviewComment, type ReviewDecision, type ReviewItem } from "../shared/review";
import { addCard, getBoard, setCardProject } from "./board";
import { rename } from "./core/system";
import { cli } from "./exec";
import { watchPath } from "./file-changes";
import { usageLogFile } from "./paths";
import { settings } from "./settings";

/*
 * 리뷰 기록 저장소. 리뷰 루틴과 화면이 같은 ledger.json·comments.jsonl 을 쓴다.
 * comments.jsonl 은 덧붙이기만 한다. repo 가 있으면 바꿀 때마다 그 폴더만 로컬 커밋한다(푸시는 루틴이 한다).
 * Paseo 사용 리뷰와 확장이 만드는 리뷰가 설정만 달리해 같은 코드를 쓴다.
 */

export interface ReviewConfig {
  /** 로그·커밋 메시지 머리 */
  name: string;
  /** 기록 폴더. 데이터 자리는 플러그인이 뜬 뒤에야 알 수 있어 쓸 때마다 부른다. */
  dir: () => string;
  /** 있으면 dir 을 이 저장소에서 로컬 커밋한다 */
  repo: string | null;
  /** 「진행」 카드를 넣을 프로젝트 id. 없으면 정하지 않는다. */
  cardProject?: string;
  watchKind: FileChangeKind;
  /** 「진행」 카드 메모 맨 앞. 카드는 나중에 열리므로 그사이 필요 없어졌을 수 있다. */
  recheck: string;
  /** plan 이 없는 항목의 카드 본문 첫 두 줄 */
  fallbackIntro: (item: ReviewItem) => string[];
}

interface Ledger {
  weeks: Record<string, { triagedAt?: string }>;
  items: ReviewItem[];
  [key: string]: unknown;
}

function nowKst() {
  return `${new Date().toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }).replace(" ", "T")}+09:00`;
}

/** 화면: 보드 화면에서 누름. 대화: 세션 에이전트가 사용자 말을 받아 도구로 남김. */
export type ReviewSource = "화면" | "대화";

const where = (source: ReviewSource) => (source === "화면" ? "화면에서" : "세션에서");

function latestWeek(item: ReviewItem | undefined, ledger: Ledger) {
  return [...(item?.weeks ?? [])].sort().at(-1) ?? Object.keys(ledger.weeks).sort().at(-1) ?? null;
}

export function createReviewStore(config: ReviewConfig) {
  const ledgerPath = () => join(config.dir(), "ledger.json");
  const commentsPath = () => join(config.dir(), "comments.jsonl");

  /** 두 번 연달아 눌러도 ledger 쓰기·커밋이 겹치지 않게 한 줄로 세운다. */
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  }

  async function loadLedger(): Promise<Ledger> {
    if (!existsSync(ledgerPath())) return { weeks: {}, items: [] };
    const raw = JSON.parse(await readFile(ledgerPath(), "utf8")) as Partial<Ledger>;
    return { ...raw, weeks: raw.weeks ?? {}, items: (raw.items ?? []).map((i) => ({ ...i, ...ledgerItem.parse(i) })) };
  }

  /** 루틴이 같은 파일을 쓰므로 임시 파일에 쓰고 rename 한다. 읽은 그대로의 다른 필드는 남긴다. */
  async function saveLedger(ledger: Ledger) {
    const tmp = `${ledgerPath()}.plugin.tmp`;
    await writeFile(tmp, `${JSON.stringify(ledger, null, 2)}\n`);
    await rename(tmp, ledgerPath());
  }

  async function loadComments(): Promise<ReviewComment[]> {
    if (!existsSync(commentsPath())) return [];
    const lines = (await readFile(commentsPath(), "utf8")).split("\n").filter((l) => l.trim());
    // 깨진 줄은 건너뛰되 파일은 고치지 않는다(기존 줄은 손대지 않는 규칙).
    return lines.flatMap((l) => {
      try {
        return [commentLine.parse(JSON.parse(l))];
      } catch {
        return [];
      }
    });
  }

  async function append(line: Omit<ReviewComment, "at" | "source">, source: ReviewSource) {
    const full: ReviewComment = { at: nowKst(), ...line, source };
    await mkdir(config.dir(), { recursive: true });
    await appendFile(commentsPath(), `${JSON.stringify(full)}\n`);
  }

  /** dir 만 로컬 커밋한다. 실패해도 기록 파일은 남았으니 다음 루틴 커밋에 함께 올라간다. */
  async function commit(message: string) {
    if (!config.repo) return;
    const rel = relative(config.repo, config.dir());
    try {
      await cli("git", ["-C", config.repo, "add", "--", rel]);
      await cli("git", ["-C", config.repo, "commit", "-q", "-m", message, "--", rel]);
    } catch (error) {
      console.warn(`[${config.name}] 커밋 실패`, error);
    }
  }

  async function getReview(): Promise<Review> {
    // 리뷰 루틴이 ledger·코멘트를 쓰면 화면이 바로 다시 읽는다. 폴더가 아직 없으면 감시가 안 걸리므로 먼저 만든다.
    await mkdir(config.dir(), { recursive: true });
    watchPath(config.watchKind, config.dir());
    const ledger = await loadLedger();
    return {
      weeks: Object.keys(ledger.weeks).sort().reverse(),
      items: ledger.items,
      comments: await loadComments(),
    };
  }

  /** plan 이 없는 항목은 제목과 코멘트로 최소 본문을 만든다. */
  function fallbackBody(item: ReviewItem, comments: ReviewComment[]) {
    const memos = comments.filter((c) => c.itemId === item.id && c.text).map((c) => `- ${c.at.slice(5, 10)} ${c.text.replace(/\n/g, " / ")}`);
    return [...config.fallbackIntro(item), ...(memos.length ? ["", "## 사용자 코멘트", ...memos] : [])].join("\n");
  }

  function setReviewDecision(paseo: PaseoApi, input: { itemId: string; decision: ReviewDecision; source?: ReviewSource }) {
    return serial(async () => {
      const ledger = await loadLedger();
      const item = ledger.items.find((i) => i.id === input.itemId);
      if (!item) throw new Error(`ledger 에 ${input.itemId} 가 없습니다. 리뷰 루틴이 다시 썼을 수 있습니다.`);
      item.decision = input.decision;
      item.decidedAt = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });

      let board: Board | null = null;
      const current = await getBoard(paseo);
      const hasCard = Boolean(item.cardId && current.cards.some((c) => c.id === item.cardId));
      if (input.decision === "진행" && !hasCard) {
        const body = item.plan.trim() || fallbackBody(item, await loadComments());
        const before = new Set(current.cards.map((c) => c.id));
        const added = await addCard(paseo, { title: item.title, column: "todo", body: `${config.recheck}\n\n${body}` });
        const card = added.cards.find((c) => !before.has(c.id));
        if (card) {
          item.cardId = card.id;
          // 프로젝트 지정이 실패해도 카드는 이미 생겼으므로 cardId 는 저장한다(다시 눌러 카드가 두 장 생기지 않게).
          board = config.cardProject
            ? await setCardProject(paseo, { cardId: card.id, projectId: config.cardProject }).catch((error: unknown) => {
                console.warn("[dispatch-board] 리뷰 카드 프로젝트 지정 실패:", error);
                return added;
              })
            : added;
        } else board = added;
      }
      await saveLedger(ledger);
      const source = input.source ?? "화면";
      await append({ week: latestWeek(item, ledger), itemId: item.id, decision: input.decision, text: "" }, source);
      await commit(`리뷰: ${where(source)} ${item.id} 결정 ${input.decision}`);
      return { review: await getReview(), board };
    });
  }

  function addReviewComment(input: { itemId: string | null; text: string; source?: ReviewSource }) {
    return serial(async () => {
      const text = input.text.trim();
      if (!text) throw new Error("코멘트가 비어 있습니다.");
      const ledger = await loadLedger();
      const item = input.itemId ? ledger.items.find((i) => i.id === input.itemId) : undefined;
      if (input.itemId && !item) throw new Error(`ledger 에 ${input.itemId} 가 없습니다.`);
      const source = input.source ?? "화면";
      await append({ week: latestWeek(item, ledger), itemId: input.itemId, decision: null, text }, source);
      await commit(`리뷰: ${where(source)} ${input.itemId ?? "전체"} 코멘트`);
      return getReview();
    });
  }

  return { getReview, setReviewDecision, addReviewComment };
}
export type ReviewStore = ReturnType<typeof createReviewStore>;

/** Paseo 사용 리뷰. 기록은 usage-log 플러그인의 데이터 폴더에 있고 리뷰 루틴이 함께 쓴다. */
export const usageReview = createReviewStore({
  name: "usage-review",
  dir: () => usageLogFile("review"),
  repo: null,
  cardProject: settings.usageReviewProject,
  watchKind: "usage-review",
  recheck:
    "구현 전에 이 작업이 지금도 정말 필요한지 다시 검토하세요. 사용 기록에서 나온 문제가 이미 해결됐거나, 원인이 다르거나, 고쳐도 효과가 작다면 구현하지 말고 근거와 함께 사용자에게 보고하세요.",
  fallbackIntro: (item) => [
    `Paseo 사용 기록 리뷰(${item.id}, 주차 ${item.weeks.join(", ")})에서 나온 개선 작업입니다.`,
    `리뷰 루틴이 계획을 세우지 않은 항목입니다. 먼저 \`${join(usageLogFile("review"), "weeks")}\` 의 해당 주차 보고서와 Paseo 플러그인 코드를 보고 계획을 세워 사용자에게 확인받은 뒤 구현하세요.`,
  ],
});
