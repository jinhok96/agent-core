/*
 * 봇이 부르는 도구를 바로 하게 둘지, 사용자에게 먼저 물을지 정한다.
 * 되돌릴 수 있는 일은 바로 하고, 되돌리기 어렵거나 밖으로 나가는 일은 묻는다. 아는 도구만 바로 하게 하고 처음 보는 도구는 묻는다.
 */

import { RISKY } from "./core/assistant";

export type Verdict = { type: "allow" } | { type: "ask" } | { type: "deny"; message: string };

const PASEO = /^mcp__paseo__/;
const READS = /^(list|get|inspect)_|_(list|read|search|runs|logs)$/;
const READS_TOO = new Set(["capture_terminal", "bot_recall", "deploy_status", "usage_stats"]);
/** 하고 나서 되돌릴 수 있는 것: 보관은 풀 수 있고, 메모는 휴지통에 남고, 세션은 다시 말을 걸면 이어진다. */
const UNDOABLE = new Set([
  "archive_agent", "archive_workspace", "session_archive", "session_unarchive", "create_agent", "create_workspace", "rename_workspace", "update_workspace", "update_agent",
  "send_agent_prompt", "cancel_agent", "subscribe_agent", "unsubscribe_agent", "session_schedule_resume",
  "create_schedule", "update_schedule", "pause_schedule", "resume_schedule", "run_schedule_once", "create_heartbeat",
  "board_add", "board_update", "board_start", "projects_save", "notes_write", "notes_move", "notes_delete", "usage_review_comment", "review_comment",
  "bot_remember", "bot_forget",
]);
/** 묻는 세션에 보내는 승낙은 무엇을 허락하는지 글에 없다. 봇이 넘겨짚어 대신 허락하지 않게 묻는다. */
const APPROVAL = /^\s*(응|네|예|넵|ㅇㅇ|ㅇㅋ|좋아|그래|오케이|ok\b|yes\b|승인|허락|허용|진행|그대로)/i;
/** 묻지 않고 도는 모드로 바꾸는 것은 허락 절차를 없애는 일이다. */
const UNSAFE_MODE = /bypass|dontask|full-?access|yolo/i;

const strings = (value: unknown): string[] =>
  typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];

export function judge(name: string, input: Record<string, unknown> = {}): Verdict {
  if (name === "ToolSearch") return { type: "allow" };
  // 화면 다루는 법을 적은 안내 문서만 바로 읽는다.
  if (name === "Read") return /[\\/]AGENT-GUIDE\.md$/.test(String(input.file_path ?? "")) ? { type: "allow" } : { type: "ask" };
  if (!PASEO.test(name)) return { type: "ask" };
  const tool = name.replace(PASEO, "");
  if (READS.test(tool) || READS_TOO.has(tool)) return { type: "allow" };
  // 숨은 세션이 만든 것은 따로 말하지 않으면 함께 숨어, 사용자가 찾지 못한다.
  if (tool === "create_agent" && (input.detached !== true || input.background !== false))
    return { type: "deny", message: "사용자에게 보이는 세션이 되도록 detached: true, background: false 를 넣어 다시 부르세요." };
  if (tool === "create_workspace" && input.background !== false) return { type: "deny", message: "사용자에게 보이도록 background: false 를 넣어 다시 부르세요." };
  if (!UNDOABLE.has(tool) || input.force === true) return { type: "ask" };
  const texts = strings(input);
  // 카드에 적힌 지시는 여기서 보이지 않아 보드 도구가 확인하고, 위험하면 그 글을 risk 에 넣어 다시 부르게 한다.
  if (typeof input.risk === "string" && input.risk) return { type: "ask" };
  if (tool === "send_agent_prompt" && APPROVAL.test(String(input.prompt ?? ""))) return { type: "ask" };
  // 메모·기억·카드는 글로 남을 뿐 아직 시키는 말이 아니다.
  const orders = !/^(notes|bot|board_add|usage_review|review)/.test(tool);
  if (texts.some((text) => UNSAFE_MODE.test(text)) && /agent|schedule|heartbeat/.test(tool)) return { type: "ask" };
  return orders && texts.some((text) => RISKY.test(text)) ? { type: "ask" } : { type: "allow" };
}

/** 도구 이름을 봇이 하는 말로. 앞말이 맞는 첫 줄을 쓴다. */
const DOING: readonly (readonly [RegExp, string])[] = [
  [/^bot_(remember|forget)/, "기억해 두고 있어요"],
  [/^bot_recall/, "기억을 뒤적이고 있어요"],
  [/^(delete|kill)_/, "정리할 것을 찾았어요"],
  [/unarchive/, "보관한 세션을 꺼내고 있어요"],
  [/archive/, "차곡차곡 보관하고 있어요"],
  [/^send_agent_prompt/, "세션에 말을 전하고 있어요"],
  [/^cancel_agent/, "세션을 잠깐 멈추고 있어요"],
  [/^(create_agent|create_workspace|board_start)/, "새 세션을 열고 있어요"],
  [/^(session_schedule_resume|create_schedule|create_heartbeat)/, "예약해 두고 있어요"],
  [/^run_schedule_once/, "루틴을 다시 돌리고 있어요"],
  [/schedule|^routine_runs|^automations/, "루틴을 살펴보고 있어요"],
  [/^board/, "작업 보드를 만지고 있어요"],
  [/^notes_(list|read|search)/, "메모장을 읽고 있어요"],
  [/^notes/, "메모장에 쓰고 있어요"],
  [/^asks/, "부탁하신 일을 살펴보고 있어요"],
  [/agent|workspace/, "세션을 살펴보고 있어요"],
];
export const doing = (name: string) => DOING.find(([match]) => match.test(name.replace(PASEO, "")))?.[1] ?? "살펴보고 있어요";

const ASKING: readonly (readonly [RegExp, string])[] = [
  [/^send_agent_prompt/, "세션에 이렇게 전해도 될까요?"],
  [/^(create_agent|board_start|create_workspace)/, "이 일로 새 세션을 열어도 될까요?"],
  [/^archive_workspace/, "남은 변경이 있어도 보관할까요?"],
  [/^kill_agent/, "이 세션을 강제로 끝내도 될까요?"],
  [/^delete_/, "이걸 지워도 될까요? 되돌릴 수 없어요."],
  [/^respond_to_permission/, "그 세션의 물음에 제가 대신 답해도 될까요?"],
  [/schedule|heartbeat/, "이렇게 예약해도 될까요?"],
];

/** 허락을 구하는 말. 무엇을 허락하는지 보이게 넘기는 값을 그대로 붙인다. */
export function askFor(name: string, input: Record<string, unknown> = {}): string {
  const tool = name.replace(PASEO, "");
  const head = ASKING.find(([match]) => match.test(tool))?.[1] ?? `이걸 해도 될까요? (${tool})`;
  const body = Object.entries(input)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([key, value]) => (key === "prompt" || key === "initialPrompt" || key === "risk" ? `「${String(value)}」` : `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`))
    .join("\n");
  return body ? `${head}\n${body}` : head;
}
