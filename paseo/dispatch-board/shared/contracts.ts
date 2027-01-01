import { defineAttachmentSource, defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

const planRow = z.object({
  id: z.string(),
  title: z.string(),
  files: z.string(),
  deps: z.string(),
  model: z.string(),
  session: z.string(),
  pr: z.string(),
  head: z.string(),
  status: z.string(),
  /** 표의 PR 칸이 `#번호` 이고 계획 레포가 하나일 때 만든 PR URL. */
  prUrl: z.string().nullable(),
});
export type PlanRow = z.infer<typeof planRow>;

const plan = z.object({
  /** 파일 이름에서 `.md` 를 뺀 계획 이름. */
  name: z.string(),
  goal: z.string(),
  repo: z.string(),
  dispatchSession: z.string(),
  updatedAt: z.string(),
  rows: z.array(planRow),
});
export type Plan = z.infer<typeof plan>;

export const listPlans = defineRpc({
  name: "plans.list",
  input: z.object({}),
  output: z.object({ plans: z.array(plan) }),
});

const prInfo = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  state: z.string(),
  draft: z.boolean(),
  /** 필수 여부와 무관하게 전체 체크를 묶은 결과. */
  checks: z.enum(["pass", "fail", "pending", "none"]),
  checkCounts: z.object({ total: z.number(), passed: z.number(), failed: z.number(), pending: z.number() }),
  /** GitHub reviewDecision. 리뷰 규칙이 없는 레포는 none. */
  review: z.enum(["approved", "changes", "required", "none"]),
  /** MERGEABLE·CONFLICTING·UNKNOWN. */
  mergeable: z.string(),
  /** 들어갈 브랜치와 PR 브랜치. */
  base: z.string(),
  head: z.string(),
});
export type PrInfo = z.infer<typeof prInfo>;

/**
 * 루틴 세션: 일정(Paseo 예약 작업, `paseo.schedule-id`)이 만든 세션.
 * 작업 보드·사이드바 카드에 넣지 않고 루틴 보드와 사이드바 「루틴」(안 읽은 것만)에서 본다. 플러그인이 보관·삭제하지 않는다.
 * 사용자가 직접 말을 건 것(ROUTINE_ADOPTED_LABEL)은 일반 작업 세션이라 여기에 들지 않는다.
 */
export const ROUTINE_ADOPTED_LABEL = "routine-adopted";
export function isRoutineLabels(labels: Readonly<Record<string, string>> | null | undefined): boolean {
  return Boolean(labels?.["paseo.schedule-id"]) && !labels?.[ROUTINE_ADOPTED_LABEL];
}

/** 세션 `pr` 라벨의 PR URL 목록. 한 세션이 PR 을 여럿 열면 공백으로 잇는다(pr-open 스킬 9절). 쉼표도 받는다. */
export function prUrlsOf(label: string | null | undefined): string[] {
  return [...new Set((label ?? "").split(/[\s,]+/).filter(Boolean))];
}

export const getPrStatus = defineRpc({
  name: "prs.status",
  input: z.object({ urls: z.array(z.string()) }),
  output: z.object({ items: z.record(z.string(), prInfo) }),
});

/** 워크스페이스마다 그 안 세션(`pr` 라벨)에 연결된 PR 과, 확장이 세션에 이은 것(client/extension.ts 의 linked). 세션 상단바 PR 버튼이 쓴다. */
export const listWorkspacePrs = defineRpc({
  name: "prs.workspaces",
  input: z.object({}),
  output: z.object({ items: z.array(z.object({ workspaceId: z.string(), agentId: z.string(), pr: prInfo })), linked: z.array(z.object({ workspaceId: z.string(), agentId: z.string(), key: z.string(), data: z.unknown() })) }),
});

/** 이 PR 을 그 세션(같은 워크스페이스의 세션 포함) 목록에서 뺀다. 뺀 것은 `pr-off` 라벨에 남아 하위 세션 것을 합칠 때도 다시 붙지 않는다. */
export const unlinkPr = defineRpc({
  name: "prs.unlink",
  input: z.object({ agentId: z.string(), url: z.string() }),
  output: z.object({ ok: z.boolean() }),
});

/** 작업 보드 기본 칸. id 는 바꾸지 않는다(카드가 id 로 칸을 가리킨다). */
export const BOARD_COLUMNS = [
  { id: "backlog", title: "백로그" },
  { id: "todo", title: "할 일" },
  { id: "doing", title: "진행 중" },
  { id: "review", title: "검토" },
  { id: "done", title: "완료" },
] as const;

/** 카드 첨부. 파일은 데이터 폴더의 `board-attachments/<카드 id>/<첨부 id>-<이름>` 에 있다. */
const cardAttachment = z.object({
  id: z.string(),
  name: z.string(),
  mimeType: z.string(),
  size: z.number(),
});
export type CardAttachment = z.infer<typeof cardAttachment>;

/**
 * 세션이 삭제된 카드가 가는 칸. 보드 칸 목록(BOARD_COLUMNS)에 없어 보드에는 안 보이고 사용자가 옮길 수도 없다.
 * 작업 사이드바 맨 아래 「삭제됨」 묶음에서만 본다. 「완료」를 진짜 끝낸 일로만 두기 위해 따로 둔다.
 */
export const DELETED_COLUMN = "deleted";

/**
 * 끌어 놓기가 아닌 이동·추가(자동 이동, 메뉴 「옮기기」, 에이전트 도구)로 카드가 칸에 들어올 때 맨 위로 넣는 칸.
 * 「완료」·「삭제됨」은 주로 자동으로 쌓여 최신을 위에서 보고, 나머지 칸은 오래된 것부터 처리하는 큐라 맨 아래로 넣는다.
 */
export const NEWEST_FIRST_COLUMNS: readonly string[] = ["done", DELETED_COLUMN];

/** 새 워크트리의 기준. 없으면 기본 브랜치에서 새 브랜치를 딴다. PR 이면 그 PR 브랜치를 그대로 체크아웃한다. */
const startBase = z.discriminatedUnion("kind", [z.object({ kind: z.literal("default") }), z.object({ kind: z.literal("pr"), number: z.number() })]);

/** 자동 시작 예약. at(ISO)이 지나면 서버가 이 설정과 그때의 카드 제목·메모·첨부로 새 세션을 연다(「새 세션 시작」과 같다). */
const scheduledStart = z.object({
  at: z.string(),
  cwd: z.string(),
  isolation: z.enum(["worktree", "directory"]),
  base: startBase.optional(),
  /** 사용자 프로젝트 id. null 은 「기타」. */
  project: z.string().nullable().optional(),
});
export type ScheduledStart = z.infer<typeof scheduledStart>;

const boardCard = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  column: z.string(),
  /** 연결한 Paseo 에이전트 id. */
  sessionId: z.string().nullable(),
  /** 세션 없는 카드가 고른 상위 세션. 시작하면 그 세션의 하위 세션으로 열고 카드는 지운다(상위 카드 아래 줄로 보인다). */
  parentId: z.string().nullable().optional(),
  /** 세션이 만든 카드는 사용자가 제목을 고치기 전까지 워크스페이스 제목을 그대로 보여 준다. */
  autoTitle: z.boolean().default(false),
  /** 사용자가 직접 칸을 옮긴 카드. 세션 상태에 따른 자동 이동을 하지 않는다. */
  pinned: z.boolean().default(false),
  /** 연결한 세션의 프로젝트 이름(검색·필터용, 서버가 채운다). */
  repo: z.string().nullable().default(null),
  /** 연결한 세션이 속한 사용자 프로젝트 id(board-projects.json). null 이면 「기타」. 서버 동기화가 채운다. */
  project: z.string().nullable().default(null),
  /** 사용자가 직접 정한 프로젝트. 동기화가 자동 판정으로 덮지 않는다. */
  projectManual: z.boolean().optional(),
  /** 연결한 세션의 `pr` 라벨 PR 들(서버 동기화가 적는다). 세션이 보관·삭제된 뒤에도 어떤 PR 이었는지 보여 준다. */
  prUrls: z.array(z.string()).optional(),
  /**
   * 연결한 세션이 실제로 보관됐는지(서버 동기화가 적는다). 일정 실행 세션처럼 숨은 워크스페이스의 세션은 화면 세션 목록에
   * 없어 보관된 것처럼 보이므로 이것으로 가른다. 없으면(예전 카드) 보관으로 본다.
   */
  archived: z.boolean().optional(),
  /** 일정(Paseo 예약 작업)이 만든 세션의 카드. 세션이 화면 목록에 없어도 「일정」 배지를 붙인다. */
  scheduled: z.boolean().optional(),
  /** 「완료」로 들어와 세션 보관을 기다린다. 서버 동기화가 세션이 쉴 때 한 번 보관하고 지운다. */
  archivePending: z.boolean().optional(),
  /** 「새 세션 시작」 때 첫 메시지와 함께 보낸다. 이미지는 이미지로, 그 밖의 파일은 경로로. */
  attachments: z.array(cardAttachment).default([]),
  /** 세션 없는 카드의 자동 시작 예약. 시작하면(또는 세션을 연결하면) 지운다. */
  scheduledStart: scheduledStart.optional(),
  /** 예약 시작이 실패한 이유. 다시 예약하거나 취소하면 지운다. */
  scheduleError: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BoardCard = z.infer<typeof boardCard>;

export const board = z.object({
  columns: z.array(z.object({ id: z.string(), title: z.string() })),
  cards: z.array(boardCard),
});
export type Board = z.infer<typeof board>;

/** 「완료」 카드가 이만큼 지나면 작업 보드에서 접어 두고, 가벼운 보드 응답에서는 뺀다. */
export const DONE_RECENT_DAYS = 7;

/** 지난 카드: 마지막으로 바뀐 지 DONE_RECENT_DAYS 일이 지난 「완료」·「삭제됨」 카드. */
export function isOldCard(card: { column: string; updatedAt: string }, now = Date.now()) {
  return (card.column === "done" || card.column === "deleted") && now - new Date(card.updatedAt).getTime() >= DONE_RECENT_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * full 이 아니면 가벼운 보드를 준다: 지난 「완료」 카드는 빼고, 지난 「삭제됨」 카드는 본문·첨부를 비운다.
 * 늘 떠 있는 화면(작업 사이드바·채팅 하단 카드 칩·컴포저 메뉴)이 보드가 바뀔 때마다 받는 양을 줄인다.
 * 카드를 고치는 작업 보드 화면과 지난 카드를 찾는 리뷰 화면은 full 로 받는다.
 */
export const getBoard = defineRpc({ name: "board.get", input: z.object({ full: z.boolean().optional() }), output: board });

/** 확장이 더한 종류는 `<확장 이름>/<종류>` 로 적는다. */
export type FileChangeKind =
  | "board" | "plans" | "sessions" | "prs" | "usage-review" | "projects" | "routines" | "automations" | "deploy" | "attention" | "turn-end" | "asks" | "activity"
  | `${string}/${string}`;

/**
 * 작업 보드 파일(board)·분배 계획 파일(plans)·세션 대기 요청과 보관(sessions)·PR 상태(prs)가 바뀌면 알린다. 화면은 받으면 그 데이터를 다시 읽는다.
 * 구독이 (다시) 시작되면 all 을 한 번 보내, 연결이 끊긴 사이 놓친 변경을 화면이 모두 다시 읽게 한다.
 */
export const fileChanges = defineSubscription({
  name: "files.changes",
  input: z.object({}),
  event: z.object({
    /** FileChangeKind 또는 all. */
    kind: z.string(),
    /** 바뀐 대상(예: PR url). 없으면 그 종류 전체를 다시 읽는다. */
    keys: z.array(z.string()).optional(),
  }),
});

/**
 * 셸 스크립트가 알림 수신함 파일에 `openBrowser` 를 적으면 서버가 이 구독으로 앱에 보낸다.
 * 맥 앱은 그 워크스페이스 오른쪽 칸에 브라우저 탭으로 연다(preview-sync 훅이 미리보기 서버를 띄울 때).
 */
export const browserOpenRequests = defineSubscription({
  name: "browser.open-requests",
  input: z.object({}),
  event: z.object({ url: z.string(), workspaceId: z.string() }),
});

export const addCard = defineRpc({
  name: "board.add",
  input: z.object({
    title: z.string().min(1),
    column: z.string(),
    body: z.string().optional(),
    sessionId: z.string().nullable().optional(),
    index: z.number().optional(),
  }),
  output: board,
});

export const updateCard = defineRpc({
  name: "board.update",
  input: z.object({
    id: z.string(),
    title: z.string().optional(),
    body: z.string().optional(),
    sessionId: z.string().nullable().optional(),
    parentId: z.string().nullable().optional(),
  }),
  output: board,
});

export const moveCard = defineRpc({
  name: "board.move",
    /** 칸 안 자리. 없으면 NEWEST_FIRST_COLUMNS 규칙대로 맨 위나 맨 아래. */
  input: z.object({ id: z.string(), column: z.string(), index: z.number().optional() }),
  output: board,
});

/** 「카드 추가」로 만든 빈 카드의 제목. 이 제목 그대로 비어 있으면 떠날 때 지운다. */
export const NEW_CARD_TITLE = "새 카드";

export const removeCard = defineRpc({
  name: "board.remove",
  /** ifEmpty 면 아무것도 쓰지 않은 새 카드일 때만 지운다(그새 글·첨부·예약·세션이 붙었거나 이미 없으면 그대로 둔다). */
  input: z.object({ id: z.string(), ifEmpty: z.boolean().optional() }),
  output: board,
});

/** 카드에 파일을 붙인다. data 는 base64. 편집 창의 「저장」과 무관하게 곧바로 저장한다. */
export const attachFile = defineRpc({
  name: "board.attach",
  input: z.object({ cardId: z.string(), name: z.string().min(1), mimeType: z.string(), data: z.string() }),
  output: board,
});

export const detachFile = defineRpc({
  name: "board.detach",
  input: z.object({ cardId: z.string(), attachmentId: z.string() }),
  output: board,
});

/** 첨부 이미지 미리보기용 내용(base64). 편집 창과 카드로 시작한 세션의 첫 메시지가 쓴다. */
export const readAttachment = defineRpc({
  name: "board.attachment",
  input: z.object({ cardId: z.string(), attachmentId: z.string() }),
  output: z.object({ data: z.string() }),
});

const devServer = z.object({
  port: z.number(),
  pid: z.number(),
  command: z.string(),
  cwd: z.string(),
});
export type DevServer = z.infer<typeof devServer>;

/** 이 머신에서 LISTEN 중인 TCP 포트와 그 프로세스의 작업 폴더. */
export const listDevServers = defineRpc({
  name: "dev-servers.list",
  input: z.object({}),
  output: z.object({ servers: z.array(devServer) }),
});

const tailscaleServe = z.object({
  httpsPort: z.number(),
  url: z.string(),
  /** 연결 대상(예: http://127.0.0.1:3105). 경로별 설정이라 「/」 대상이 없으면 null. */
  target: z.string().nullable(),
});
export type TailscaleServe = z.infer<typeof tailscaleServe>;

/** 이 머신의 Tailscale https 이름과 serve 연결 목록. https 를 쓸 수 없으면 host 가 null 이고 error 에 이유. */
export const getTailscaleStatus = defineRpc({
  name: "tailscale.status",
  input: z.object({}),
  output: z.object({ host: z.string().nullable(), error: z.string().nullable(), serves: z.array(tailscaleServe) }),
});

/** dev 포트를 Tailscale https 로 연결(있으면 재사용)하고 열 주소를 돌려준다. */
export const serveTailscale = defineRpc({
  name: "tailscale.serve",
  input: z.object({ port: z.number().int().min(1).max(65_535) }),
  output: z.object({ url: z.string() }),
});

export const unserveTailscale = defineRpc({
  name: "tailscale.unserve",
  input: z.object({ httpsPort: z.number().int().min(1).max(65_535) }),
  output: z.object({ ok: z.literal(true) }),
});

/** 이 데몬의 id 와, 다른 기기에서 이 컴퓨터로 닿는 주소(설정 remoteHost). */
export const getRemoteHost = defineRpc({
  name: "remote-host.get",
  input: z.object({}),
  output: z.object({ serverId: z.string(), address: z.string().nullable() }),
});

const automationJob = z.object({
  label: z.string(),
  name: z.string(),
  plistPath: z.string(),
  command: z.string(),
  script: z.string().nullable(),
  description: z.string().nullable(),
  schedule: z.string(),
  loaded: z.boolean(),
  running: z.boolean(),
  lastExit: z.number().nullable(),
  logPath: z.string().nullable(),
  logTail: z.array(z.string()),
});
export type AutomationJob = z.infer<typeof automationJob>;

/** 사용자가 등록한 macOS launchd 작업(Windows 는 작업 스케줄러, 설정 launchdPrefix 로 시작하는 것) 목록. 읽기 전용. */
export const listAutomations = defineRpc({
  name: "automations.list",
  input: z.object({}),
  output: z.object({ jobs: z.array(automationJob) }),
});

/** 루틴 실행의 결과 판정(server/routine-result.ts 가 세션 metadata 에 적는다). stuck: 하려던 일을 못 함. read: 읽거나 정할 것이 있음. quiet: 볼 것 없음. */
export const ROUTINE_RESULT_KEY = "dispatch-board.routine-result";
const routineResult = z.object({ kind: z.enum(["stuck", "read", "quiet"]), line: z.string() });
export type RoutineResult = z.infer<typeof routineResult>;
export function routineResultOf(metadata: Readonly<Record<string, unknown>> | null | undefined): RoutineResult | null {
  return routineResult.safeParse(metadata?.[ROUTINE_RESULT_KEY]).data ?? null;
}

const scheduleRun = z.object({
  id: z.string(),
  status: z.string(),
  requiresAttention: z.boolean(),
  archived: z.boolean(),
  createdAt: z.string(),
  /** 판정하기 전이거나 판정이 없던 때의 실행이면 null. */
  result: routineResult.nullable(),
});
export type ScheduleRun = z.infer<typeof scheduleRun>;

const schedule = z.object({
  id: z.string(),
  name: z.string(),
  cadence: z.string(),
  status: z.string(),
  nextRunAt: z.string().nullable(),
  lastRunAt: z.string().nullable(),
  /** 이 예약 작업이 만든 세션(보관 포함, 최근 순). */
  runs: z.array(scheduleRun),
});
export type Schedule = z.infer<typeof schedule>;

/**
 * Paseo 예약 작업(`paseo schedule`)과 최근 실행 세션. runs 는 루틴마다 돌려줄 실행 수(기본 8).
 * liveOnly 면 보관되지 않은 실행만 본다(보관 기록 전체를 읽지 않아 세션 이벤트마다 부르는 사이드바가 가볍다).
 */
export const listSchedules = defineRpc({
  name: "schedules.list",
  input: z.object({ runs: z.number().int().min(1).max(100).optional(), liveOnly: z.boolean().optional() }),
  output: z.object({ schedules: z.array(schedule) }),
});

/** 예약 작업 편집 창에 채울 내용. cron 이 아닌 주기면 cron 은 빈 문자열. */
export const inspectSchedule = defineRpc({
  name: "schedules.inspect",
  input: z.object({ id: z.string() }),
  output: z.object({ name: z.string(), prompt: z.string(), cron: z.string(), timezone: z.string() }),
});

/** 예약 작업의 이름·cron·시간대·프롬프트를 바꾼다. */
export const updateSchedule = defineRpc({
  name: "schedules.update",
  input: z.object({ id: z.string(), name: z.string(), cron: z.string().min(1), timezone: z.string().min(1), prompt: z.string().min(1) }),
  output: z.object({ ok: z.boolean() }),
});

/** 예약 작업 멈춤·재개·지금 한 번 실행·삭제. */
export const controlSchedule = defineRpc({
  name: "schedules.control",
  input: z.object({ id: z.string(), action: z.enum(["pause", "resume", "run-once", "delete"]) }),
  output: z.object({ ok: z.boolean() }),
});

const calendarLane = z.object({
  id: z.string(),
  name: z.string(),
  /** schedule: Paseo 예약 작업. heartbeat: 세션 하트비트. launchd: launchd 작업. task-scheduler: Windows 작업 스케줄러의 작업. */
  source: z.enum(["schedule", "heartbeat", "launchd", "task-scheduler"]),
  cadence: z.string(),
  /** 멈춤·꺼짐 같은 상태 한 마디. 정상이면 null. */
  note: z.string().nullable(),
  /** 간격으로 도는 작업의 간격(ms). 다음 실행은 하나만 주고 그 뒤는 달력이 점선으로 잇는다. */
  intervalMs: z.number().nullable(),
});

const calendarEvent = z.object({
  id: z.string(),
  lane: z.string(),
  at: z.string(),
  end: z.string().nullable(),
  /** ok·failed·running 은 지난(진행 중) 실행, held 는 루틴 게이트가 미룬 실행, next 는 다음 실행, approx 는 launchd·작업 스케줄러 간격 작업의 예상 실행. */
  state: z.enum(["ok", "failed", "running", "held", "next", "approx"]),
  /** 결과·에러 한 줄. */
  detail: z.string().nullable(),
  agentId: z.string().nullable(),
  archived: z.boolean(),
  /** launchd 실행이 남긴 로그 줄. */
  log: z.object({ path: z.string(), lines: z.array(z.string()) }).nullable(),
});
export type CalendarLane = z.infer<typeof calendarLane>;
export type CalendarEvent = z.infer<typeof calendarEvent>;

/** 자동 작업·루틴 달력. from~to(ISO) 사이의 예약 작업·하트비트·launchd 작업의 지난 실행과 다음 실행. */
export const listRunCalendar = defineRpc({
  name: "calendar.list",
  input: z.object({ from: z.string(), to: z.string() }),
  output: z.object({ lanes: z.array(calendarLane), events: z.array(calendarEvent), now: z.string() }),
});

/** 세션 대화 읽기(보관된 세션도). 예약 작업 실행 세션을 보관 해제 없이 본다. */
export const readTranscript = defineRpc({
  name: "sessions.transcript",
  input: z.object({ agentId: z.string() }),
  output: z.object({
    messages: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string(), at: z.string().nullable() })),
  }),
});

export const browserSettings = defineSettings({
  id: "browser",
  scope: "host",
  version: 1,
  schema: z.object({ recent: z.array(z.string()).default([]) }),
});

const archivedSession = z.object({
  id: z.string(),
  title: z.string(),
  cwd: z.string(),
  /** 워크스페이스의 프로젝트 이름. 워크스페이스가 사라졌으면 null. */
  project: z.string().nullable(),
  archivedAt: z.string(),
});
export type ArchivedSession = z.infer<typeof archivedSession>;

/** 보관된 최상위 세션(최근 보관 순, 최대 30개). */
export const listArchivedSessions = defineRpc({
  name: "sessions.archived",
  input: z.object({}),
  output: z.object({ sessions: z.array(archivedSession) }),
});

/**
 * 카드 내용으로 새 워크스페이스·세션을 만들고 첫 메시지를 보낸다. 카드는 그 세션에 연결해 「진행 중」으로 옮긴다.
 * 카드에 상위 세션(parentId)이 있으면 그 하위 세션으로 열고 카드는 지운다. agentId 는 그 하위 세션이다.
 */
export const startCardSession = defineRpc({
  name: "board.start-session",
  input: z.object({
    cardId: z.string(),
    cwd: z.string(),
    projectId: z.string().optional(),
    isolation: z.enum(["worktree", "directory"]),
    base: startBase.optional(),
    prompt: z.string().min(1),
    /** 고른 사용자 프로젝트 id. 세션 카드에 직접 정한 프로젝트로 적는다. null 은 「기타」이고, cwd·격리 방식과 상관없이 기타 폴더에서 연다. */
    project: z.string().nullable().optional(),
  }),
  output: z.object({ agentId: z.string(), board }),
});

/** Claude 5시간 사용량 창의 다음 초기화 시각. 창이 열려 있지 않으면 null. 자동 시작 「사용량 초기화 이후」 후보가 쓴다. */
export const getUsageReset = defineRpc({
  name: "usage.reset",
  input: z.object({}),
  output: z.object({ resetsAt: z.string().nullable() }),
});

/** 세션 없는 카드의 자동 시작을 예약한다. start 가 null 이면 예약을 취소한다. */
export const scheduleCardStart = defineRpc({
  name: "board.schedule-start",
  input: z.object({ cardId: z.string(), start: scheduledStart.nullable() }),
  output: board,
});

/** 새 워크트리 기준 후보: 그 프로젝트의 기본 브랜치와 열린 PR(최근 수정 순 20개). */
export const listBaseOptions = defineRpc({
  name: "sessions.base-options",
  input: z.object({ cwd: z.string() }),
  output: z.object({
    defaultBranch: z.string(),
    prs: z.array(
      z.object({
        number: z.number(),
        title: z.string(),
        branch: z.string(),
        author: z.string(),
        /** 그 브랜치가 이미 체크아웃된 워크트리 폴더. 있으면 새 워크트리 대신 그 폴더에서 세션을 연다. */
        worktreePath: z.string().nullable(),
      }),
    ),
  }),
});

/** 새 세션 시작 칸의 마지막 선택. 기기마다 기억한다. */
export const startSettings = defineSettings({
  id: "start",
  scope: "device",
  version: 1,
  schema: z.object({
    projectPath: z.string().nullable().default(null),
    isolation: z.enum(["worktree", "directory"]).default("worktree"),
  }),
});

/** 「세션 보관」: 자동 되살리기에서 빼도록 표시한 뒤 보관한다(탭 닫기 보관은 되살린다). */
export const archiveSession = defineRpc({
  name: "sessions.archive",
  input: z.object({ agentId: z.string() }),
  output: z.object({ ok: z.literal(true) }),
});

/**
 * 보관된 세션 id 전부. 플러그인 화면의 세션 정보에는 보관 여부가 없어(보관돼도 idle 로 남는다) 이것으로 거른다.
 * 목록은 보관이 쌓일수록 커지는데, 다시 읽게 하는 푸시(sessions)는 대부분 권한 요청·답이라 목록이 그대로다.
 * 그래서 화면이 가진 목록의 hash 를 보내면, 같을 때는 ids 를 비우고 unchanged 만 돌려준다.
 */
export const listArchivedIds = defineRpc({
  name: "sessions.archived-ids",
  input: z.object({ hash: z.string().optional() }),
  output: z.object({ ids: z.array(z.string()), hash: z.string(), unchanged: z.boolean().optional() }),
});

/** 세션을 데스크톱 앱에서 연다(`paseo agent open`). 화면 세션 목록에 없어 앱 안 이동을 못 하는 세션(숨은 워크스페이스)용. */
export const openSession = defineRpc({
  name: "sessions.open",
  input: z.object({ agentId: z.string() }),
  output: z.object({ ok: z.literal(true) }),
});

/** 세션의 「확인 필요」 표시를 지운다(읽음으로 표시). Paseo 앱이 세션을 열 때 하는 것과 같다. */
export const clearAttention = defineRpc({
  name: "sessions.clear-attention",
  input: z.object({ agentId: z.string() }),
  output: z.object({ ok: z.literal(true) }),
});

/** 턴이 끝날 때 앱이 그 세션을 보고 있었다고 알린다. compact 가 끝나 붙는 「확인 필요」 표시를 지울지 정할 때 쓴다. */
export const markSeen = defineRpc({
  name: "sessions.seen",
  input: z.object({ agentId: z.string() }),
  output: z.object({ ok: z.literal(true) }),
});

/**
 * 사용량 한도 에러로 멈춘 세션의 자동 이어하기 예정. 서버가 에이전트 metadata 에 쓰고(error: 그때의 에러 글, at: 이어 할 시각 ISO),
 * 세션 메뉴와 작성창 토글이 읽는다. offline 이면 인터넷이 끊겨 멈춘 세션이라 at 은 멈춘 시각이고 연결이 돌아오면 이어 한다. 한도가 풀리기 전에는 다른 메시지로 깨어나 상태가 바뀌어도 지우지 않는다.
 */
export const AUTO_RESUME_KEY = "dispatch-board.auto-resume";

/**
 * 자동 이어하기 예정 시각(ISO). 돌고 있거나 예정이 없으면 null.
 * 한도로 멈춘 뒤 다른 메시지로 깨어났다가 다른 에러·종료로 멈춘 세션도 서버가 예정을 남겨 이어 하므로 돌려준다.
 */
export function autoResumeAt(status: string, metadata: Readonly<Record<string, unknown>> | null | undefined): string | null {
  const value = metadata?.[AUTO_RESUME_KEY] as { at?: unknown; delegated?: unknown } | null | undefined;
  if (status === "running" || value?.delegated) return null;
  return typeof value?.at === "string" ? value.at : null;
}

/** 자동 이어하기를 언제 하는지: 「13:00」, 다른 날이면 「12/28 08:00」, 인터넷을 기다리면 「연결되면」. 예정이 없으면 null. */
export function autoResumeWhen(status: string, metadata: Readonly<Record<string, unknown>> | null | undefined): string | null {
  const at = autoResumeAt(status, metadata);
  if (at === null) return null;
  return (metadata?.[AUTO_RESUME_KEY] as { offline?: unknown } | undefined)?.offline ? "연결되면" : formatResumeAt(at);
}

/** 상태·알약에 쓰는 말: 「13:00에 이어 감」·「연결되면 이어 감」. */
export function resumeLabel(when: string) {
  return when === "연결되면" ? "연결되면 이어 감" : `${when}에 이어 감`;
}

/** 이어 할 시각. 오늘이면 「15:20」, 다른 날이면 「12/1 09:00」. */
export function formatResumeAt(iso: string) {
  const at = new Date(iso);
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  return at.toDateString() === new Date().toDateString() ? time : `${at.getMonth() + 1}/${at.getDate()} ${time}`;
}

/** 자동 이어하기를 끈다. 세션을 다시 열어 에러 상태를 풀고 「확인 필요」 표시도 지운다. */
export const stopAutoResume = defineRpc({
  name: "sessions.auto-resume-off",
  input: z.object({ agentId: z.string() }),
  output: z.object({ ok: z.literal(true) }),
});

/**
 * 턴이 끝난 Claude 세션이 기다리는 백그라운드 서브에이전트(Agent 도구) 수. Paseo 가 backgroundWork 에서 빼고 플러그인에 주지 않아
 * 서버가 transcript 로 세어 에이전트 metadata 에 둔다(server/subagents.ts). 없으면 키가 없다.
 */
export const RUNNING_SUBAGENTS_KEY = "dispatch-board.running-subagents";

/** 세션이 기다리는 백그라운드 서브에이전트 수. */
export function runningSubagents(metadata: Readonly<Record<string, unknown>> | null | undefined): number {
  const value = metadata?.[RUNNING_SUBAGENTS_KEY];
  return typeof value === "number" ? value : 0;
}

/** 여는 중인가. 데몬이 이미 끝난 세션을 열다가 이 상태로 남겨 두는 일이 있어, 오래 바뀐 것이 없으면 여는 중으로 보지 않는다. */
export const isStarting = (agent: { status: string; updatedAt: string }) => agent.status === "initializing" && Date.now() - Date.parse(agent.updatedAt) < 10 * 60_000;
/** 여는 중에 멈춘 세션은 닫힌 세션으로 본 상태. */
export const statusOf = <S extends string>(agent: { status: S; updatedAt: string }): S | "closed" => (agent.status === "initializing" && !isStarting(agent) ? "closed" : agent.status);

/** 하위 세션이 아직 일하는 중인가: 턴이 돌고 있거나 백그라운드 서브에이전트를 기다린다. 상위 세션은 이 하위를 기다리는 것으로 센다. */
export function isWorking(agent: { status: string; metadata?: Readonly<Record<string, unknown>> | null }): boolean {
  return agent.status === "running" || runningSubagents(agent.metadata) > 0;
}

/**
 * 세션 작업 예약(다시 이어 할 시각). 에이전트 metadata 에 { at } 으로 둔다. 지금 하던 응답은 그대로 끝나고,
 * 서버가 그 시각이 지난 뒤 세션이 쉬고 있으면 이어 하기 메시지를 한 번 보내고 지운다.
 */
export const SCHEDULED_RESUME_KEY = "dispatch-board.scheduled-resume";

/** 작업 예약 시각(ISO). 없으면 null. */
export function scheduledResumeAt(metadata: Readonly<Record<string, unknown>> | null | undefined): string | null {
  const value = metadata?.[SCHEDULED_RESUME_KEY] as { at?: unknown } | null | undefined;
  return typeof value?.at === "string" ? value.at : null;
}

/** 플러그인이 대화형 최상위 세션의 턴 끝에 워크스페이스 metadata 에 적는 진행 상태 한 줄의 키(server/progress.ts). */
export const PROGRESS_KEY = "progress";

/** 워크스페이스 진행 상태 한 줄. 없으면 null. */
export function progressOf(metadata: Readonly<Record<string, unknown>> | null | undefined): string | null {
  const value = metadata?.[PROGRESS_KEY];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * 턴 끝 판정(server/progress.ts 의 haiku 호출): 세션이 알림·다른 세션·CI 같은 바깥 일을 기다렸다가 스스로 이어 하겠다고 했는가.
 * 에이전트 metadata 에 둔다. pending 은 판정을 기다리는 턴 id(턴 시작에 적고 턴 끝에 지운다), since 는 pending 을 적은 시각,
 * at 은 waiting 을 판정한 시각이다. stopped 는 내가 턴을 멈춘 세션이다(다음 턴이 끝까지 돌면 지워진다).
 */
export const TURN_WAIT_KEY = "dispatch-board.turn-wait";
export interface TurnWait {
  waiting: boolean;
  at: string | null;
  stopped?: boolean;
  pending?: string;
  since?: string;
}
/** 판정·대기를 이만큼만 믿는다. 판정이 안 오거나 기다리던 일이 오지 않은 세션이 「검토」에 계속 남지 않게 한다. */
const TURN_WAIT_MAX_MS = 24 * 3_600_000;

export function turnWaitOf(metadata: Readonly<Record<string, unknown>> | null | undefined): TurnWait {
  const value = metadata?.[TURN_WAIT_KEY] as Partial<TurnWait> | null | undefined;
  return {
    waiting: value?.waiting === true,
    at: typeof value?.at === "string" ? value.at : null,
    ...(value?.stopped === true ? { stopped: true } : {}),
    ...(typeof value?.pending === "string" ? { pending: value.pending } : {}),
    ...(typeof value?.since === "string" ? { since: value.since } : {}),
  };
}

const freshWait = (iso: string | null | undefined, now: number) => Boolean(iso) && now - new Date(iso as string).getTime() < TURN_WAIT_MAX_MS;

/** 마지막 턴이 바깥 일(CI·다른 세션·배포)을 기다렸다가 이어 하겠다고 끝난 세션. */
export function waitsOutside(metadata: Readonly<Record<string, unknown>> | null | undefined, now = Date.now()): boolean {
  const wait = turnWaitOf(metadata);
  return wait.waiting && freshWait(wait.at, now);
}

/** 턴 끝 판정을 기다리는 중이거나, 판정이 「바깥 일을 기다림」이거나, 내가 일하던 중에 멈춘 세션. 자동 「완료」를 미룬다. */
export function awaitingTurnEnd(metadata: Readonly<Record<string, unknown>> | null | undefined, now = Date.now()): boolean {
  const wait = turnWaitOf(metadata);
  return wait.stopped === true || (Boolean(wait.pending) && freshWait(wait.since, now)) || waitsOutside(metadata, now);
}

/** PR 없이 일을 끝낸 것으로 보이는 세션(server/suggest-done.ts). 화면이 「완료할까요?」를 띄운다. */
export const SUGGEST_DONE_KEY = "dispatch-board.suggest-done";
export const suggestsDone = (metadata: Readonly<Record<string, unknown>> | null | undefined) => metadata?.[SUGGEST_DONE_KEY] === true;

/** 세션 작업 예약을 정한다. at 이 null 이면 취소. */
export const scheduleResume = defineRpc({
  name: "sessions.schedule-resume",
  input: z.object({ agentId: z.string(), at: z.string().nullable() }),
  output: z.object({ ok: z.literal(true) }),
});

/** 세션에 메시지를 보낸다. 돌고 있는 턴이 있으면 끊지 않고 끝난 뒤 이어서 처리한다(activeTurnBehavior: queue). */
export const queueMessage = defineRpc({
  name: "sessions.queue-message",
  input: z.object({ agentId: z.string(), text: z.string().min(1) }),
  output: z.object({ ok: z.literal(true) }),
});

/** 보관된 세션을 다시 연다(Paseo 앱의 「보관 해제」와 같은 동작). */
export const unarchiveSession = defineRpc({
  name: "sessions.unarchive",
  input: z.object({ agentId: z.string() }),
  output: z.object({ ok: z.literal(true) }),
});

const attachmentItems = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      identifier: z.string(),
      title: z.string(),
      subtitle: z.string().optional(),
      url: z.string().url(),
      text: z.string(),
      resourceType: z.string(),
    }),
  ),
});

/** 인용 첨부의 출처. 검색 목록은 비워 두고, 화면에서 고른 글을 「인용」 버튼으로만 붙인다. */
export const searchQuotes = defineRpc({
  name: "quotes.search",
  input: z.object({ query: z.string() }),
  output: attachmentItems,
});

export const quoteSource = defineAttachmentSource({
  id: "quote",
  title: "인용",
  icon: "Quote",
  pickerTitle: "인용",
  searchPlaceholder: "화면에서 글을 드래그한 뒤 「인용」을 누르세요",
  search: searchQuotes,
});

/** 작성창에 붙일 다른 세션을 찾는다. id 를 주면 그 세션 하나(사이드바 메뉴에서 붙일 때). */
export const searchSessions = defineRpc({
  name: "sessions.search",
  input: z.object({ query: z.string(), id: z.string().optional() }),
  output: attachmentItems,
});

/** 「다른 세션 첨부」를 누른 작성창의 세션. 바로 뒤에 찾는 목록에서 뺀다. */
export const attachingFrom = defineRpc({ name: "sessions.attaching-from", input: z.object({ agentId: z.string() }), output: z.void() });

export const sessionSource = defineAttachmentSource({
  id: "session",
  title: "다른 세션",
  icon: "MessageSquare",
  pickerTitle: "다른 세션 첨부",
  searchPlaceholder: "세션 제목이나 레포로 찾기",
  search: searchSessions,
});

/** 작업 사이드바에서 접어 둔 묶음(turn·run·review·rest)과 펼친 칸 탭(`tab:<칸>`, 모두 닫으면 `tab:`). 기기마다 기억한다. */
export const sidebarSettings = defineSettings({
  id: "sidebar",
  scope: "device",
  version: 1,
  schema: z.object({ collapsed: z.array(z.string()).default(["backlog", "done"]) }),
});

/**
 * 작업 완료하기: 세션을 「세션 보관」으로 보관하고, 워크트리 워크스페이스에 다른 세션이 없으면 워크스페이스째 보관(워크트리 정리),
 * 카드를 「완료」로 옮긴다. 커밋 안 한 변경·푸시 안 한 커밋이 있으면 force 없이는 멈추고 needsConfirm 으로 이유를 돌려준다.
 */
export const completeWork = defineRpc({
  name: "board.complete",
  input: z.object({ cardId: z.string().optional(), agentId: z.string().optional(), force: z.boolean().optional() }),
  output: z.object({
    board,
    done: z.boolean(),
    workspaceArchived: z.boolean(),
    needsConfirm: z.string().nullable(),
  }),
});

/**
 * 사용자 프로젝트. 메인 레포 1개와 서브 레포 N개(절대 경로)로 이뤄진다. 목록 순서가 화면 순서다.
 * Paseo 프로젝트(레포 폴더)와 따로 둔다. 시험·내부용 레포는 여기 없으면 고르기 목록에 안 나온다.
 */
const userProject = z.object({
  id: z.string(),
  name: z.string().min(1),
  main: z.string().min(1),
  subs: z.array(z.string()).default([]),
});
export type UserProject = z.infer<typeof userProject>;

/** 프로젝트 목록과 고를 수 있는 레포 후보(~/repos 의 git 레포와 Paseo 에 등록된 git 프로젝트). */
export const listUserProjects = defineRpc({
  name: "projects.list",
  input: z.object({}),
  /** hidden: 목록에서 뺀 레포. other: 「기타」의 표시 이름(설정 otherProjectName). otherDir: 「기타」 세션을 여는 폴더(설정 otherDir). */
  output: z.object({ projects: z.array(userProject), repos: z.array(z.string()), hidden: z.array(z.string()), other: z.string(), otherDir: z.string() }),
});

/** 프로젝트 목록 전체를 이 순서로 저장한다. 저장 뒤 세션 카드의 자동 프로젝트를 다시 맞춘다. */
export const saveUserProjects = defineRpc({
  name: "projects.save",
  input: z.object({ projects: z.array(userProject) }),
  output: z.object({ projects: z.array(userProject) }),
});

/** 프로젝트에 고를 레포 목록에 폴더를 더하거나(add) 목록에서 뺀다(remove). 폴더와 Paseo 워크스페이스는 그대로다. 프로젝트가 쓰는 레포는 뺄 수 없다. */
export const editRepoList = defineRpc({
  name: "projects.edit-repos",
  input: z.object({ path: z.string().min(1), action: z.enum(["add", "remove"]) }),
  output: z.object({ repos: z.array(z.string()), hidden: z.array(z.string()) }),
});

/** 레포 폴더를 Paseo 프로젝트로 연다(없으면 등록). 「새 세션」 팝오버가 Paseo 에 아직 없는 프로젝트 메인 레포에 쓴다. */
export const openRepoProject = defineRpc({
  name: "projects.open-repo",
  input: z.object({ path: z.string() }),
  output: z.object({ workspaceId: z.string() }),
});

/** 「기타」 폴더를 만든다(있으면 그대로). Paseo 에 등록된 뒤 폴더가 지워져도 그 자리에서 세션을 열 수 있게 한다. */
export const prepareOtherDir = defineRpc({
  name: "projects.prepare-other",
  input: z.object({}),
  output: z.object({ path: z.string() }),
});

/** 카드(세션)의 프로젝트를 직접 정한다. auto 면 직접 정한 것을 지우고 자동 판정으로 되돌린다. projectId null 은 「기타」. */
export const setCardProject = defineRpc({
  name: "board.set-project",
  input: z.object({ cardId: z.string(), projectId: z.string().nullable(), auto: z.boolean().optional() }),
  output: board,
});

/** 프로젝트 없는 세션 카드의 기본 표시 이름. 사용자 프로젝트 「기타」(~/scratch)와 겹치지 않게 「미분류」로 둔다. 설정 otherProjectName 으로 바꾼다. */
export const OTHER_PROJECT_LABEL = "미분류";
/** 고르는 목록과 에이전트 도구에서 「기타」를 가리키는 id. 카드에는 project null(직접 정함)로 적는다. */
export const OTHER_PROJECT_ID = "other";
