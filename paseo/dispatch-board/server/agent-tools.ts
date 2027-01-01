import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import { join } from "node:path";
import { z } from "zod";
import { BOARD_COLUMNS, DELETED_COLUMN, OTHER_PROJECT_ID, PROGRESS_KEY, type Board, type BoardCard, type UserProject } from "../shared/contracts";
import type { LiveVersion, StageRun } from "../shared/deploy-status";
import { REVIEW_DECISIONS } from "../shared/review";
import { listAutomations } from "./automations";
import { riskOf } from "./core/assistant";
import { WINDOWS } from "./core/system";
import { addCard, attachmentsDir, boardPath, getBoard, moveCard, resumeAutoMove, setCardProject, setScheduledStart, updateCard } from "./board";
import { usageReview, type ReviewStore } from "./review";
import { usageLogFile } from "./paths";
import { settings } from "./settings";
import { listRepoCandidates, loadProjects, otherProject, putProject, removeProject } from "./projects";
import { listSchedules, readTranscript } from "./schedules";
import { setScheduledResume } from "./scheduled-resume";
import { setKeepGoing } from "./keep-going";
import { getDeployStatus } from "./deploy-status";
import { listPlans } from "./plans";
import { designPick } from "./design-pick";
import { listAsks, listLeftAsks } from "./asks";
import { isLeft, type AskItem } from "../shared/asks";
import { askForm } from "./ask-form";
import { componentPlayground } from "./playground";
import { archiveSession, startCardSession, unarchiveSession } from "./sessions";

/*
 * 세션 에이전트가 작업 보드·Paseo 사용 리뷰를 화면과 같은 규칙으로 읽고 쓰는 도구. 확장의 도구와 안내문도 여기에 끼운다.
 * 데이터 파일을 직접 고치면 루틴·화면과 쓰기가 겹치거나 규칙(덧붙이기만, 「진행」이면 카드 생성)을 빠뜨린다.
 */

/** 세션 시스템 프롬프트에 붙이는 안내. added: 확장이 자기 도구를 언제 쓰는지 적은 줄, guide: 설치된 AGENT-GUIDE.md. */
export const agentPrompt = (added: readonly string[], guide: string | null) =>
  [
    "Paseo 채팅은 Markdown 의 표·링크·이미지와 mermaid 코드 블록을 그림으로 보여 준다. 흐름·구조·관계는 글보다 mermaid 가 나을 때 쓴다.",
    // MCP 도구는 deferred 라 에이전트에게 이름만 보인다. 언제 쓰는지를 상황 단위로 적어야 제때 불러 쓴다.
    '이 세션에는 Paseo 플러그인 도구(mcp__paseo__*)가 있다. 목록에 이름만 보이면 ToolSearch "select:mcp__paseo__<이름>" 으로 불러 쓴다. 아래 상황이 오면 셸·파일 대신 이 도구를 쓴다.',
    "- 할 일·카드·작업 보드 이야기: board_list(보기)·board_add·board_update·board_start",
    "- 작업 보드의 프로젝트(메인 레포와 서브 레포 묶음) 만들기·고치기, 「이 레포를 프로젝트로 만들어 줘」: projects_list·projects_save·projects_delete",
    "- 사용자가 「남은 거 있어?」「다 했어?」「아까 말한 건?」처럼 앞에서 부탁한 일을 물을 때: asks_list(여러 세션이면 scope left)로 목록을 보고 실제 상태를 확인해 답한다.",
    ...added,
    "- Paseo 사용 리뷰 항목: usage_review_list·usage_review_decide·usage_review_comment",
    `- 루틴(예약 작업) 실행 결과·실패: routine_runs. ${WINDOWS ? "작업 스케줄러" : "launchd"} 자동 작업 상태: automations_list`,
    "- 시안 HTML 2~6개 중 사용자가 골라야 할 때: AskUserQuestion 대신 design_pick 으로 나란히 보여 주고 턴을 마친다.",
    "- 색·슬라이더 값·날짜·순서·표처럼 선택지로 담기 어려운 입력, 항목 5개 이상을 같은 선택지로 하나씩 정하기, 아이콘·색을 보면서 고르기: AskUserQuestion 대신 ask_form 으로 HTML 폼을 띄우고 턴을 마친다.",
    // 2026-12-14~27 기록: 부른 세션이 없었고, variant·크기·색은 AskUserQuestion 글 선택지로 물었다.
    "- 버튼·뱃지 같은 레포 React 컴포넌트의 variant·크기·색·문구를 사용자에게 정해 달라고 할 때(「solid 로 할까요, soft 로 할까요?」), props 를 바꿔 가며 보여 달라고 할 때: AskUserQuestion 글 선택지 대신 component_playground 로 진짜 컴포넌트를 띄우고(두세 안 비교는 compare 로 나란히) 턴을 마친다.",
    "- 세션 보관: session_archive(paseo archive 는 플러그인이 되살린다). 보관 풀기: session_unarchive. 지난 세션 찾기: list_agents 에 includeArchived 를 주고, 대화는 get_agent_activity 로 읽는다(보관을 풀지 않아도 된다).",
    "- 배포가 어디까지 나갔는지: deploy_status. 분배 계획의 PR 과 상태: plans_list",
    "- 나중에(정한 시각·내일) 이어 하기: 상위 세션만 session_schedule_resume(cron·예약 작업을 따로 만들지 않는다).",
    "- 사용자가 「3시까지 계속해」「나 잘 거니까 계속 진행해」처럼 자리를 비운 동안 쉬지 말고 일하라고 할 때: 상위 세션만 session_keep_going.",
    `이 화면의 데이터 파일(${boardPath()}, board-projects.json, 리뷰 ledger, comments.jsonl)은 직접 고치지 않고 도구로만 쓴다.`,
    "카드·프로젝트를 만들거나 고치고 옮기고, 세션을 열거나 보관·예약하고, 결정·코멘트를 남기는 것은 사용자가 요청했을 때만 한다.",
    ...(guide ? [`분배 계획·프로젝트·메모장·시크릿 등 그 밖의 Paseo 화면과 기능은 ${guide} 를 읽고 다룬다.`] : []),
    // 진행 상태 한 줄(PROGRESS_KEY)과 한국어 제목은 플러그인이 턴 끝에 쓴다(server/progress.ts). 세션이 부르면 턴마다 모델 단계가 하나 는다.
    `진행 상태 한 줄(metadata.${PROGRESS_KEY})과 워크스페이스 한국어 제목은 플러그인이 턴 끝에 마지막 답변으로 쓰므로 update_workspace 로 따로 적지 않는다.`,
  ].join("\n");

const COLUMN_IDS = BOARD_COLUMNS.map((c) => c.id) as [string, ...string[]];
const columnTitle = (id: string) => BOARD_COLUMNS.find((c) => c.id === id)?.title ?? id;
const LIST_LIMIT = 100;

function cardLine(card: BoardCard) {
  const facts = [
    `id: ${card.id}`,
    chosenProject(card) ? `프로젝트: ${chosenProject(card)}` : null,
    card.sessionId ? `세션: ${card.sessionId}` : null,
    card.prUrls?.length ? `PR: ${card.prUrls.join(" ")}` : null,
  ].filter(Boolean);
  return `- [${columnTitle(card.column)}] ${card.title} (${facts.join(", ")})`;
}

function cardDetail(card: BoardCard) {
  return [
    cardLine(card),
    card.attachments.length
      ? `첨부: ${card.attachments.map((a) => join(attachmentsDir(), card.id, `${a.id}-${a.name}`)).join(", ")}`
      : null,
    card.scheduledStart ? `자동 시작 예약: ${card.scheduledStart.at}` : null,
    "",
    card.body || "(메모 없음)",
  ]
    .filter((l) => l !== null)
    .join("\n");
}

function findCard(board: Board, id: string) {
  const card = board.cards.find((c) => c.id === id);
  if (!card) throw new Error(`카드 ${id} 가 없습니다. board_list 로 id 를 확인하세요.`);
  return card;
}

const boardList = defineAgentTool({
  name: "board_list",
  title: "작업 보드 카드 목록",
  description: [
    "작업 보드 카드를 칸 순서로 돌려준다. 칸 id: backlog(백로그)·todo(할 일)·doing(진행 중)·review(검토)·done(완료).",
    "기본은 「완료」를 뺀다. id 를 주면 그 카드의 메모 전문·첨부 경로를 돌려준다. 첫 줄에 board_add 에 쓸 프로젝트 id 목록이 있다.",
  ].join(" "),
  input: z.object({
    id: z.string().optional().describe("이 카드 하나의 상세"),
    column: z.enum(COLUMN_IDS).optional().describe("이 칸만"),
    project: z.string().optional().describe("이 프로젝트 id 만"),
    query: z.string().optional().describe("제목·메모에 이 글자가 든 카드만"),
  }),
  async execute(input, { paseo }) {
    const board = await getBoard(paseo);
    if (input.id) return { text: cardDetail(findCard(board, input.id)) };
    const q = input.query?.trim().toLowerCase();
    const order = new Map(COLUMN_IDS.map((id, i) => [id, i]));
    const projects = await loadProjects();
    const cards = board.cards
      .filter((c) => c.column !== DELETED_COLUMN)
      .filter((c) => (input.column ? c.column === input.column : c.column !== "done"))
      .filter((c) => !input.project || (input.project === OTHER_PROJECT_ID ? isOther(c, projects) : c.project === input.project))
      .filter((c) => !q || `${c.title}\n${c.body}`.toLowerCase().includes(q))
      .sort((a, b) => (order.get(a.column) ?? 99) - (order.get(b.column) ?? 99));
    const head = `프로젝트: ${[...projects, otherProject()].map((p) => `${p.id}(${p.name})`).join(", ")}`;
    if (cards.length === 0) return { text: `${head}\n맞는 카드가 없습니다.` };
    const shown = cards.slice(0, LIST_LIMIT).map(cardLine);
    const more = cards.length > LIST_LIMIT ? [`… 외 ${cards.length - LIST_LIMIT}개. column·project·query 로 좁히세요.`] : [];
    return { text: [head, ...shown, ...more].join("\n") };
  },
});

const boardAdd = defineAgentTool({
  name: "board_add",
  title: "작업 보드 카드 추가",
  description:
    "작업 보드에 세션 없는 카드를 칸에 추가한다(「완료」는 맨 위, 나머지 칸은 맨 아래). body 는 나중에 이 카드로 새 세션을 열 때 첫 메시지가 되므로 그대로 실행할 수 있는 작업 지시로 쓴다. project 는 board_list 첫 줄의 프로젝트 id.",
  input: z.object({
    title: z.string().min(1),
    body: z.string().default(""),
    column: z.enum(COLUMN_IDS).default("backlog"),
    project: z.string().optional(),
  }),
  async execute(input, { paseo }) {
    if (input.project && input.project !== OTHER_PROJECT_ID && !(await loadProjects()).some((p) => p.id === input.project)) {
      return { isError: true, text: `프로젝트 ${input.project} 가 없습니다. board_list 첫 줄에서 id 를 고르세요.` };
    }
    const before = new Set((await getBoard(paseo)).cards.map((c) => c.id));
    let board = await addCard(paseo, { title: input.title, column: input.column, body: input.body });
    const card = board.cards.find((c) => !before.has(c.id));
    if (!card) return { isError: true, text: "카드를 추가했지만 찾지 못했습니다. board_list 로 확인하세요." };
    if (input.project) board = await setCardProject(paseo, { cardId: card.id, projectId: cardValue(input.project) });
    return { text: `추가했습니다.\n${cardLine(findCard(board, card.id))}` };
  },
});

const projectLine = (p: UserProject) => `- ${p.name} (id: ${p.id}, 메인: ${p.main}${p.subs.length ? `, 서브: ${p.subs.join(", ")}` : ""})`;

const projectsList = defineAgentTool({
  name: "projects_list",
  title: "프로젝트 목록",
  description:
    "작업 보드의 프로젝트(메인 레포 하나와 서브 레포 여럿)를 화면 순서로 돌려준다. 아직 어느 프로젝트에도 들지 않은 레포도 함께 알려 준다. Paseo 가 폴더마다 두는 프로젝트(paseo project)와 다르다.",
  input: z.object({}),
  async execute(_input, { paseo }) {
    const projects = await loadProjects();
    const used = new Set(projects.flatMap((p) => [p.main, ...p.subs]));
    const free = (await listRepoCandidates(paseo)).filter((path) => !used.has(path));
    return { text: [projects.map(projectLine).join("\n") || "프로젝트가 없습니다.", `프로젝트에 없는 레포: ${free.join(", ") || "없음"}`].join("\n") };
  },
});

const projectsSave = defineAgentTool({
  name: "projects_save",
  title: "프로젝트 만들기·고치기",
  description: [
    "작업 보드의 프로젝트를 만들거나(id 없이 name·main) 고친다(id 와 바꿀 값만). 사용자가 요청했을 때만 쓴다.",
    "저장하면 그 레포의 세션 카드가 이 프로젝트로 묶이고, 다음에 여는 세션부터 레포 목록이 지침에 붙는다.",
  ].join(" "),
  input: z.object({
    id: z.string().optional().describe("고칠 프로젝트 id(projects_list). 비우면 새로 만든다"),
    name: z.string().optional().describe("화면에 보일 이름"),
    main: z.string().optional().describe("메인 레포의 절대 경로(주로 작업하고 커밋하는 레포)"),
    subs: z.array(z.string()).optional().describe("서브 레포의 절대 경로 전부. 준 목록으로 바꾼다"),
    index: z.number().int().min(0).optional().describe("화면에서의 자리(0 이 맨 위). 비우면 새 프로젝트는 맨 아래, 있던 것은 그대로"),
  }),
  async execute(input) {
    return { text: `저장했습니다.\n${projectLine(await putProject(input))}` };
  },
});

const projectsDelete = defineAgentTool({
  name: "projects_delete",
  title: "프로젝트 삭제",
  description: "작업 보드의 프로젝트 정의를 지운다. 레포와 세션은 그대로고 그 세션 카드는 다른 프로젝트나 「미분류」로 간다. 사용자가 지우라고 했을 때만 쓴다.",
  input: z.object({ id: z.string().describe("projects_list 의 id") }),
  async execute(input) {
    return { text: `지웠습니다.\n${projectLine(await removeProject(input.id))}` };
  },
});

/** 화면이 「기타」로 묶는 카드: 「기타」로 정했거나, 맞는 프로젝트가 없거나 지워진 카드. 아직 정하지 않은 메모 카드는 뺀다. */
const isOther = (card: BoardCard, projects: readonly UserProject[]) =>
  Boolean(card.sessionId || card.projectManual || card.project) && !projects.some((p) => p.id === card.project);
/** 카드에 적는 프로젝트 값. 「기타」는 null 이다. */
const cardValue = (projectId: string) => (projectId === OTHER_PROJECT_ID ? null : projectId);
/** 카드에 정해 둔 프로젝트 id. 「기타」로 정한 카드도 id 로 돌려준다. */
const chosenProject = (card: BoardCard) => card.project ?? (card.projectManual ? OTHER_PROJECT_ID : null);

/** 카드 프로젝트의 메인 레포. 「새 세션 시작」이 고르는 폴더와 같다. */
async function projectRepo(projectId: string | null | undefined) {
  if (!projectId) throw new Error("카드에 프로젝트가 없습니다. project 를 주세요(board_list 첫 줄의 id).");
  const project = projectId === OTHER_PROJECT_ID ? otherProject() : (await loadProjects()).find((p) => p.id === projectId);
  if (!project) throw new Error(`프로젝트 ${projectId} 가 없습니다. board_list 첫 줄에서 id 를 고르세요.`);
  return project;
}

const ISOLATION = z
  .enum(["worktree", "directory"])
  .default("worktree")
  .describe("worktree: 기본 브랜치에서 새 워크트리, directory: 프로젝트 폴더 그대로");

const boardUpdate = defineAgentTool({
  name: "board_update",
  title: "작업 보드 카드 수정",
  description: [
    "카드 제목·메모·프로젝트를 바꾸거나, 다른 칸으로 옮기거나(「완료」는 맨 위, 나머지 칸은 맨 아래), 자동 시작을 예약·취소한다. 주지 않은 값은 그대로 둔다.",
    "칸을 옮긴 카드는 세션 상태에 따른 자동 이동을 멈춘다(autoMove 를 on 으로 주면 다시 켠다). 「완료」로 옮기면 연결된 세션(하위 포함)을 보관하므로 사용자가 끝냈다고 할 때만 옮긴다.",
    "startAt(시간대를 붙인 ISO, 예: 2026-12-02T09:00:00+09:00)이 지나면 서버가 그때의 카드 제목·메모·첨부로 카드 프로젝트에서 새 세션을 연다(03~08시는 08시 뒤로 미룸). null 이면 예약을 취소한다. 세션이 있는 카드는 예약할 수 없다.",
  ].join(" "),
  input: z.object({
    id: z.string(),
    title: z.string().optional(),
    body: z.string().optional(),
    column: z.enum(COLUMN_IDS).optional(),
    project: z.string().optional().describe("board_list 첫 줄의 프로젝트 id"),
    startAt: z.string().nullable().optional(),
    autoMove: z.enum(["on"]).optional().describe("직접 옮겨 멈춘 자동 이동을 다시 켠다"),
    isolation: ISOLATION,
    risk: z.string().optional().describe("비워 둔다. 허락이 필요하다는 답을 받았을 때만 그 답이 준 글을 그대로 넣는다"),
  }),
  async execute(input, { agent, paseo }) {
    let board = await getBoard(paseo);
    const card = findCard(board, input.id);
    // 예약 시각은 다른 변경(완료 이동은 세션 보관까지 부른다)을 쓰기 전에 검증한다.
    const at = typeof input.startAt === "string" ? Date.parse(input.startAt) : null;
    if (at !== null && (Number.isNaN(at) || at <= Date.now())) return { isError: true, text: `startAt ${input.startAt} 을 읽지 못했거나 지난 시각입니다.` };
    if (at !== null && card.sessionId) return { isError: true, text: "이미 세션에 연결된 카드라 자동 시작을 예약할 수 없습니다." };
    // 예약해 둔 카드의 글을 바꾸는 것도 그 글로 세션을 여는 일이다.
    const risk = at !== null || (card.scheduledStart && input.startAt !== null) ? riskOf(agent, cardPrompt({ ...card, title: input.title ?? card.title, body: input.body ?? card.body }), input.risk) : null;
    if (risk) return { isError: true, text: risk };
    if (input.project !== undefined && input.project !== chosenProject(card)) {
      await projectRepo(input.project);
      board = await setCardProject(paseo, { cardId: card.id, projectId: cardValue(input.project) });
    }
    if (input.title !== undefined || input.body !== undefined) board = await updateCard(paseo, { id: card.id, title: input.title, body: input.body });
    if (input.column && input.column !== card.column) {
      board = await moveCard(paseo, { id: card.id, column: input.column });
    }
    if (input.autoMove) board = await resumeAutoMove(paseo, card.id);
    if (input.startAt === null) board = await setScheduledStart(paseo, { cardId: card.id, start: null });
    else if (at !== null) {
      const project = await projectRepo(chosenProject(findCard(board, card.id)));
      board = await setScheduledStart(paseo, {
        cardId: card.id,
        start: { at: new Date(at).toISOString(), cwd: project.main, isolation: project.id === OTHER_PROJECT_ID ? "directory" : input.isolation, project: cardValue(project.id) },
      });
    }
    const after = findCard(board, card.id);
    const scheduled = after.scheduledStart ? `\n자동 시작: ${localTime(after.scheduledStart.at)} (${after.scheduledStart.isolation})` : "";
    return { text: `바꿨습니다.\n${cardLine(after)}${scheduled}` };
  },
});

const localTime = (iso: string) => new Date(iso).toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }).slice(0, 16);

/** 카드로 여는 세션의 첫 메시지. */
const cardPrompt = (card: Pick<BoardCard, "title" | "body">) => [card.title.trim(), card.body.trim()].filter(Boolean).join("\n\n");

const boardStart = defineAgentTool({
  name: "board_start",
  title: "카드로 새 세션 열기",
  description: [
    "세션 없는 카드로 새 최상위 세션을 연다(화면의 「새 세션 시작」과 같다). 첫 메시지는 카드 제목·메모, 첨부는 함께 보낸다.",
    "project(없으면 카드 프로젝트)의 메인 레포에서 열고(other 는 레포 없는 일을 여는 기타 폴더, 늘 directory), 세션이 카드에 연결돼 카드는 「진행 중」으로 간다. 하위 세션이 필요하면 이 도구 대신 create_agent 를 쓴다.",
  ].join(" "),
  input: z.object({ id: z.string(), project: z.string().optional().describe("board_list 첫 줄의 프로젝트 id"), isolation: ISOLATION, risk: z.string().optional().describe("비워 둔다. 허락이 필요하다는 답을 받았을 때만 그 답이 준 글을 그대로 넣는다") }),
  async execute(input, { agent, paseo }) {
    const card = findCard(await getBoard(paseo), input.id);
    if (card.sessionId) return { isError: true, text: `이미 세션 ${card.sessionId} 에 연결된 카드입니다.` };
    const project = await projectRepo(input.project ?? chosenProject(card));
    const isolation = project.id === OTHER_PROJECT_ID ? "directory" : input.isolation;
    const prompt = cardPrompt(card);
    const risk = riskOf(agent, prompt, input.risk);
    if (risk) return { isError: true, text: risk };
    const { agentId } = await startCardSession(paseo, { cardId: card.id, cwd: project.main, isolation, prompt, project: cardValue(project.id) });
    return { text: `세션 ${agentId} 를 열었습니다(${project.name}, ${isolation}).` };
  },
});

const sessionArchive = defineAgentTool({
  name: "session_archive",
  title: "세션 보관",
  description: [
    "세션을 「세션 보관」으로 보관한다(paseo archive 로 보관하면 플러그인이 되살린다). agentId 를 비우면 지금 세션이다.",
    "돌고 있는 세션(지금 세션 포함)은 바로 보관하지 않고 그 카드를 「완료」로 옮겨, 턴이 끝나 쉴 때 서버가 하위 세션까지 보관하게 한다. 하위 세션의 워크트리는 보관 약 1분 뒤 지워진다(커밋·푸시 안 한 작업이 있으면 남고, gitignore 된 파일은 함께 지워짐). 남겨야 할 결과물은 보관 전에 워크트리 밖으로 옮긴다. 최상위 세션의 워크트리는 바로 지우지 않는다. 사용자가 보관하라고 했을 때만 쓴다.",
  ].join(" "),
  input: z.object({ agentId: z.string().optional() }),
  async execute(input, { agent, paseo }) {
    const id = input.agentId ?? agent.id;
    const target = (await paseo.agents.ref(id).refresh().catch(() => null))?.agent;
    if (!target) return { isError: true, text: `세션 ${id} 를 찾지 못했습니다.` };
    if (target.archivedAt) return { text: `세션 ${id} 는 이미 보관돼 있습니다.` };
    const busy = id === agent.id || target.status === "running" || target.status === "initializing";
    if (!busy) {
      await archiveSession(paseo, { agentId: id });
      return { text: `세션 ${id} 를 보관했습니다.` };
    }
    const card = (await getBoard(paseo)).cards.find((c) => c.sessionId === id && c.column !== DELETED_COLUMN);
    if (!card || card.column === "done") {
      return { isError: true, text: `세션 ${id} 는 돌고 있고 「완료」로 옮길 카드가 없습니다. 턴이 끝난 뒤 다시 요청하세요.` };
    }
    await moveCard(paseo, { id: card.id, column: "done" });
    return { text: `카드 「${card.title}」를 「완료」로 옮겼습니다. 턴이 끝나 쉬면 세션(하위 포함)이 보관됩니다.` };
  },
});

const sessionUnarchive = defineAgentTool({
  name: "session_unarchive",
  title: "세션 보관 풀기",
  description: "보관된 세션을 되살린다. id 는 list_agents 에 includeArchived 를 주고 찾는다. 대화를 읽기만 할 때는 풀지 않고 get_agent_activity 를 쓴다. 사용자가 되살리라고 했을 때만 쓴다.",
  input: z.object({ agentId: z.string() }),
  async execute({ agentId }, { paseo }) {
    const target = (await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent;
    if (!target) return { isError: true, text: `세션 ${agentId} 를 찾지 못했습니다.` };
    if (!target.archivedAt) return { text: `세션 ${agentId} 는 보관돼 있지 않습니다.` };
    await unarchiveSession(paseo, { agentId });
    return { text: `세션 ${agentId} 의 보관을 풀었습니다.` };
  },
});

const RUN_STATUS: Record<StageRun["status"], string> = { queued: "대기", running: "진행 중", success: "성공", failure: "실패", cancelled: "취소" };
const runText = (run: StageRun | null) => (run ? `${RUN_STATUS[run.status]} ${run.tag ?? run.sha} 「${run.title}」 ${run.at} ${run.url}` : "기록 없음");
function liveText(live: LiveVersion | null) {
  if (!live) return "읽지 않음";
  if (live.error) return `읽지 못함(${live.error})`;
  return `${live.tag ?? live.sha ?? "모름"}${live.title ? ` 「${live.title}」` : ""}${live.mixed.length > 1 ? ` (바뀌는 중: ${live.mixed.join(", ")})` : ""}`;
}

const deployStatusTool = defineAgentTool({
  name: "deploy_status",
  title: "배포 상태",
  description:
    "「배포」 화면의 상태를 돌려준다: 앱·배포 대상마다 마지막 빌드·배포 실행, 실제 사이트의 버전, main 에 들어왔지만 아직 나가지 않은 커밋. 읽기만 하고 배포하지 않는다.",
  input: z.object({ refresh: z.boolean().default(false).describe("GitHub 와 사이트를 지금 다시 읽는다") }),
  async execute(input) {
    const { deploy } = settings;
    if (!deploy.apps && deploy.targets.length === 0) return { text: "볼 배포 대상이 설정에 없습니다(프로필의 dispatch-board 설정 deploy)." };
    const status = await getDeployStatus(input);
    const apps = status.apps.flatMap((app) => [
      `- ${app.id}`,
      `  - dev 배포: ${runText(app.dev.deploy)} / 실제: ${liveText(app.dev.live)}`,
      `  - 운영 빌드: ${runText(app.prod.build)}`,
      `  - 운영 배포: ${runText(app.prod.deploy)} / 실제: ${liveText(app.prod.live)}`,
    ]);
    const targets = status.targets.flatMap((target) => [
      `- ${target.project} ${target.label} (${target.siteUrl})`,
      `  - 배포: ${target.run ? runText(target.deploy) : "직접 릴리스"} / 실제: ${liveText(target.live)}`,
      ...(target.pending?.commits.length ? [`  - 아직 안 나간 커밋 ${target.pending.commits.length}개: ${target.pending.commits.slice(0, 10).map((c) => `${c.sha.slice(0, 7)} ${c.title}`).join(" / ")}`] : []),
    ]);
    return {
      text: [
        `실행 확인 ${status.runsCheckedAt ?? "아직"}, 사이트 확인 ${status.liveCheckedAt ?? "아직"}`,
        ...(apps.length ? [`${status.project ?? "앱"} (${status.repo ?? ""})`, ...apps] : []),
        ...targets,
        ...status.errors.map((error) => `읽기 오류: ${error}`),
      ].join("\n"),
    };
  },
});

const plansList = defineAgentTool({
  name: "plans_list",
  title: "분배 계획 목록",
  description: "분배 계획(dispatch 스킬의 계획 파일)을 최근에 고친 순서로 돌려준다. name 을 주면 그 계획의 작업마다 상태·PR·세션·의존을 보여 준다. 계획을 고치는 것은 dispatch 스킬 절차를 따른다.",
  input: z.object({ name: z.string().optional().describe("계획 이름") }),
  async execute({ name }) {
    const { plans } = await listPlans();
    if (name === undefined) {
      const line = (plan: (typeof plans)[number]) => {
        const counts = new Map<string, number>();
        for (const row of plan.rows) counts.set(row.status || "상태 없음", (counts.get(row.status || "상태 없음") ?? 0) + 1);
        return `- ${plan.name}: ${plan.goal || "목표 없음"} (작업 ${plan.rows.length}개: ${[...counts].map(([status, n]) => `${status} ${n}`).join(", ") || "없음"}, 고친 시각 ${plan.updatedAt})`;
      };
      return { text: plans.map(line).join("\n") || "분배 계획이 없습니다." };
    }
    const plan = plans.find((p) => p.name === name);
    if (!plan) return { isError: true, text: `계획 ${name} 이 없습니다. name 없이 불러 이름을 확인하세요.` };
    return {
      text: [
        `${plan.name}: ${plan.goal || "목표 없음"}`,
        `레포: ${plan.repo || "없음"} / 분배 세션: ${plan.dispatchSession || "없음"}`,
        ...plan.rows.map((row) => `- ${row.id} ${row.title} [${row.status || "상태 없음"}] PR: ${row.prUrl ?? (row.pr || "없음")}, 세션: ${row.session || "없음"}, 의존: ${row.deps || "없음"}`),
      ].join("\n"),
    };
  },
});

const sessionScheduleResume = defineAgentTool({
  name: "session_schedule_resume",
  title: "작업 예약",
  description: [
    "세션을 나중에 이어 할 시각을 정한다(화면의 「작업 예약」과 같다). agentId 를 비우면 지금 세션이다.",
    "at(시간대를 붙인 ISO, 예: 2026-12-02T09:00:00+09:00)이 지나고 세션이 쉬고 있으면 「[scheduled-resume] …이어서 진행하세요」를 한 번 보낸다(03~08시는 08시 뒤). null 이면 취소한다.",
    "하위 세션에는 걸 수 없다. 이어 하기는 상위 세션이 맡으므로 하위 세션은 예약하지 않고 턴을 마친다(상위 세션이 이어 할 하위 세션을 골라 다시 시킨다).",
    "예약해도 지금 턴은 끝나지 않으므로 예약한 뒤 할 일을 멈추고 턴을 마친다.",
  ].join(" "),
  input: z.object({ at: z.string().nullable(), agentId: z.string().optional() }),
  async execute(input, { agent, paseo }) {
    const id = input.agentId ?? agent.id;
    if (input.at === null) {
      await setScheduledResume(paseo, { agentId: id, at: null });
      return { text: `세션 ${id} 작업 예약을 취소했습니다.` };
    }
    const at = Date.parse(input.at);
    if (Number.isNaN(at) || at <= Date.now()) return { isError: true, text: `at ${input.at} 을 읽지 못했거나 지난 시각입니다.` };
    const error = await setScheduledResume(paseo, { agentId: id, at: new Date(at).toISOString() }).then(
      () => null,
      (err: unknown) => (err instanceof Error ? err.message : String(err)),
    );
    if (error) return { isError: true, text: error };
    return { text: `세션 ${id} 를 ${localTime(new Date(at).toISOString())} 에 이어 하도록 예약했습니다.` };
  },
});

const sessionKeepGoing = defineAgentTool({
  name: "session_keep_going",
  title: "정한 시각까지 계속",
  description: [
    "사용자가 정한 시각까지 이 세션이 멈추지 않고 일하게 한다. 사용자가 그러라고 했을 때만 건다. 시각 없이 자리만 비운다고 했으면(「나 잘 거니까」) 다음에 오는 아침 08:00(자정을 넘겼으면 그날)으로 한다.",
    "until(시간대를 붙인 ISO, 사흘 안)까지 턴이 끝날 때마다 「[계속] …」 메시지가 와서 이어서 일하게 한다. 물은 질문은 5분 안에 답이 없으면 사용자가 돌아와 답할 수 있게 남기고 돌려준다.",
    "goal 에는 그동안 할 일을 사용자 말에 가깝게 한두 문장으로 적는다. 건 뒤에는 멈추지 말고 바로 일을 이어 간다.",
    "until 을 null 로 주면 끈다. 사용자가 그만하라고 했거나 정말 더 할 일이 없을 때만 끈다. 하위 세션에는 걸 수 없다.",
  ].join(" "),
  input: z.object({ until: z.string().nullable(), goal: z.string().max(500).optional() }),
  async execute({ until, goal }, { agent, paseo }) {
    const error = await setKeepGoing(paseo, { agentId: agent.id, until, goal }).then(
      () => null,
      (err: unknown) => (err instanceof Error ? err.message : String(err)),
    );
    if (error) return { isError: true, text: error };
    return { text: until === null ? "정한 시각까지 계속을 껐습니다." : `${localTime(new Date(until).toISOString())} 까지 계속하도록 걸었습니다. 멈추지 말고 이어서 일하세요.` };
  },
});

const MESSAGE_LIMIT = 1500;

const routineRuns = defineAgentTool({
  name: "routine_runs",
  title: "루틴 보드",
  description: [
    "루틴(Paseo 반복 예약 작업)마다 주기·상태·다음 실행과 최근 실행 세션을 돌려준다. agentId 를 주면 그 실행 세션의 대화(사용자 메시지·답)를 보관을 풀지 않고 돌려준다.",
    "예약 작업을 실행·멈춤·수정·삭제하는 것은 mcp__paseo__*schedule* 도구로 한다.",
  ].join(" "),
  input: z.object({
    agentId: z.string().optional(),
    limit: z.number().int().min(1).max(120).default(40).describe("agentId 대화에서 최근 메시지 수"),
  }),
  async execute(input, { paseo }) {
    if (input.agentId) {
      const { messages } = await readTranscript(paseo, { agentId: input.agentId });
      if (messages.length === 0) return { text: "대화가 없습니다." };
      const lines = messages.slice(-input.limit).map((m) => {
        const text = m.text.length > MESSAGE_LIMIT ? `${m.text.slice(0, MESSAGE_LIMIT)}…` : m.text;
        return `### ${m.role === "user" ? "사용자" : "답"}${m.at ? ` ${localTime(m.at)}` : ""}\n${text}`;
      });
      return { text: lines.join("\n\n") };
    }
    const { schedules } = await listSchedules(paseo, { runs: 5 });
    const blocks = schedules.map((r) => {
      const head = `## ${r.name} (id: ${r.id}, ${r.cadence}, ${r.status}${r.nextRunAt ? `, 다음 ${localTime(r.nextRunAt)}` : ""})`;
      const runs = r.runs.map(
        (run) => `- ${localTime(run.createdAt)} ${run.id} ${run.status}${run.requiresAttention ? " 확인 필요" : ""}${run.archived ? " 보관됨" : ""}`,
      );
      return [head, ...(runs.length ? runs : ["- 실행 기록 없음"])].join("\n");
    });
    return { text: blocks.join("\n\n") || "루틴이 없습니다." };
  },
});

const automationsList = defineAgentTool({
  name: "automations_list",
  title: "자동 작업",
  description:
    `사용자가 등록한 ${WINDOWS ? "작업 스케줄러 작업" : "launchd 작업(~/Library/LaunchAgents)"}마다 일정·로드 여부·실행 중 여부·마지막 종료 코드·로그 경로와 끝 5줄을 돌려준다. 읽기만 한다.`,
  input: z.object({}),
  async execute() {
    const { jobs } = await listAutomations();
    if (jobs.length === 0) return { text: `등록된 ${WINDOWS ? "작업 스케줄러" : "launchd"} 작업이 없습니다.` };
    const blocks = jobs.map((j) =>
      [
        `## ${j.name} (${j.label})`,
        `일정: ${j.schedule}, ${j.loaded ? (j.running ? "실행 중" : "대기") : "로드 안 됨"}${j.lastExit !== null ? `, 마지막 종료 코드 ${j.lastExit}` : ""}`,
        j.logPath ? `로그: ${j.logPath}` : null,
        ...j.logTail,
      ]
        .filter((l) => l !== null)
        .join("\n"),
    );
    return { text: blocks.join("\n\n") };
  },
});

export function cardState(board: Board, cardId: string | null) {
  const card = cardId ? board.cards.find((c) => c.id === cardId) : undefined;
  return card ? `카드: ${columnTitle(card.column)} ${card.id}` : null;
}

/** 리뷰 화면 하나의 목록·결정·코멘트 도구. Paseo 사용 리뷰와 확장이 만드는 리뷰가 같은 모양을 쓴다. */
export function reviewTools(cfg: { prefix: string; title: string; store: ReviewStore; files: string; commits: boolean; idExample: string }) {
  const { store } = cfg;
  const committed = cfg.commits ? " 기록 폴더만 로컬 커밋한다" : "";
  const list = defineAgentTool({
    name: `${cfg.prefix}_list`,
    title: cfg.title,
    description: [
      `${cfg.title} 루틴의 항목(${cfg.files}ledger.json)과 코멘트 기록(comments.jsonl)을 돌려준다.`,
      "기본은 항목 목록(결정·주차·카드). itemId 를 주면 그 항목의 계획·추적 지표·코멘트 기록. comments 를 켜면 전체 코멘트 기록 최근 30줄.",
    ].join(" "),
    input: z.object({
      itemId: z.string().optional().describe(`「${cfg.idExample}」`),
      decision: z.enum(REVIEW_DECISIONS).optional().describe("이 결정의 항목만"),
      comments: z.boolean().default(false),
    }),
    async execute(input, { paseo }) {
      const review = await store.getReview();
      const board = await getBoard(paseo);
      const commentLine = (c: (typeof review.comments)[number]) =>
        `- ${c.at.slice(0, 16)} ${c.itemId ?? "전체"}${c.decision ? ` 결정 ${c.decision}` : ""}${c.text ? ` ${c.text}` : ""} (${c.source || "-"})`;
      if (input.itemId) {
        const item = review.items.find((i) => i.id === input.itemId);
        if (!item) return { isError: true, text: `항목 ${input.itemId} 가 없습니다.` };
        const m = item.metric;
        const metric = m
          ? [
              `## 추적 지표: ${m.label} (${m.section} > ${m.row} > ${m.column}, 좋아지는 방향: ${m.better || "-"})`,
              m.baseline ? `기준: ${m.baseline.week} ${m.baseline.value}` : null,
              ...m.history.map((p) => `- ${p.week} ${p.value}`),
            ]
          : [];
        const comments = review.comments.filter((c) => c.itemId === item.id).map(commentLine);
        return {
          text: [
            `${item.id} [${item.decision}${item.decidedAt ? ` ${item.decidedAt}` : ""}] ${item.title} (영역: ${item.area || "-"}, 주차 ${item.weeks.join(", ")})`,
            cardState(board, item.cardId),
            "",
            "## 계획",
            item.plan || "(없음)",
            "",
            ...metric,
            "",
            "## 코멘트 기록",
            ...(comments.length ? comments : ["(없음)"]),
          ]
            .filter((l) => l !== null)
            .join("\n"),
        };
      }
      if (input.comments) return { text: review.comments.slice(-30).reverse().map(commentLine).join("\n") || "코멘트가 없습니다." };
      const shown = review.items
        .filter((i) => !input.decision || i.decision === input.decision)
        .map((i) => `- ${i.id} [${i.decision}] ${i.title} (${i.weeks.length}주${cardState(board, i.cardId) ? `, ${cardState(board, i.cardId)}` : ""})`);
      return { text: [`분류한 주차(최근순): ${review.weeks.join(", ") || "없음"}`, ...(shown.length ? shown : ["맞는 항목이 없습니다."])].join("\n") };
    },
  });

  const decide = defineAgentTool({
    name: `${cfg.prefix}_decide`,
    title: `${cfg.title} 결정`,
    description: `${cfg.title} 항목의 결정을 바꾸고 comments.jsonl 에 한 줄 덧붙인다(화면의 결정 버튼과 같고 source 는 「대화」).${committed} 「진행」인데 카드가 없으면 항목 계획으로 「할 일」 카드를 만든다. 사용자가 결정을 말했을 때만 쓴다.`,
    input: z.object({ itemId: z.string(), decision: z.enum(REVIEW_DECISIONS) }),
    async execute(input, { paseo }) {
      const { review, board } = await store.setReviewDecision(paseo, { ...input, source: "대화" });
      const item = review.items.find((i) => i.id === input.itemId);
      const card = board && item ? cardState(board, item.cardId) : null;
      return { text: `${input.itemId} 결정을 ${input.decision}(으)로 바꿨습니다.${card ? ` 새 ${card}` : ""}` };
    },
  });

  const comment = defineAgentTool({
    name: `${cfg.prefix}_comment`,
    title: `${cfg.title} 코멘트`,
    description: `사용자가 ${cfg.title} 항목(또는 itemId 없이 전체)에 대해 한 말을 comments.jsonl 에 원문 그대로 한 줄 덧붙인다(source 「대화」).${committed} 다음 리뷰 루틴이 읽는다.`,
    input: z.object({ itemId: z.string().nullable().default(null), text: z.string().min(1) }),
    async execute(input) {
      await store.addReviewComment({ ...input, source: "대화" });
      return { text: `${input.itemId ?? "전체"} 코멘트를 남겼습니다.` };
    },
  });

  return [list, decide, comment];
}

const ASK_LABEL = { open: "남음", missing: "답에 없음", ask: "사용자 답 필요", done: "끝", drop: "안 함" };

const asksList = defineAgentTool({
  name: "asks_list",
  title: "부탁 목록",
  description:
    "사용자가 세션에 부탁한 일과 상태(남음·답에 없음·사용자 답 필요·끝·안 함)를 돌려준다. 턴이 도는 중과 끝날 때 플러그인이 적으므로 compact 로 잊은 부탁도 남아 있다. agentId 를 비우면 지금 세션, scope 가 left 면 모든 세션의 끝나지 않은 부탁이다. 읽기만 한다. 상태는 답변 글로 판정한 것이라 답하기 전에 실제 상태를 확인한다.",
  input: z.object({ agentId: z.string().optional(), scope: z.enum(["session", "left"]).optional() }),
  async execute(input, { paseo, agent }) {
    const line = (item: AskItem) => `- [${item.doing && isLeft(item) ? "이번 턴에 부탁" : ASK_LABEL[item.state]}] ${item.text}${item.note ? ` (${item.note})` : ""} · ${item.changedAt.slice(0, 16)}Z`;
    if (input.scope === "left") {
      const sessions = await listLeftAsks(paseo);
      if (sessions.length === 0) return { text: "끝나지 않은 부탁이 없습니다." };
      return { text: sessions.map((s) => [`## ${s.title ?? "제목 없음"} (${s.agentId})`, ...s.items.map(line)].join("\n")).join("\n\n") };
    }
    const id = input.agentId ?? agent.id;
    const { items } = await listAsks({ agentId: id });
    return { text: items.length > 0 ? items.map(line).join("\n") : "적힌 부탁이 없습니다(하위·루틴 세션은 적지 않습니다)." };
  },
});

/** 세션에 넣는 도구. added: 확장의 도구. */
export const agentTools = (added: readonly AgentToolDefinition[]): AgentToolDefinition[] => [
  asksList,
  boardList,
  boardAdd,
  boardUpdate,
  boardStart,
  projectsList,
  projectsSave,
  projectsDelete,
  sessionArchive,
  sessionUnarchive,
  sessionScheduleResume,
  sessionKeepGoing,
  designPick,
  askForm,
  componentPlayground,
  routineRuns,
  automationsList,
  deployStatusTool,
  plansList,
  ...added,
  ...reviewTools({ prefix: "usage_review", title: "Paseo 사용 리뷰", store: usageReview, files: `${usageLogFile("review")}/`, commits: false, idExample: "PU-003" }),
];
