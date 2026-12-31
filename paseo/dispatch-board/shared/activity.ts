import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/*
 * 도는 세션이 지금 하는 일 한 줄. 서버(server/activity.ts)가 세션의 대화 기록 끝에서 읽고, 세션 목록이 보인다.
 * metadata 의 progress 는 지난 턴이 끝날 때 쓴 것이라 도는 동안에는 지금 상황이 아니다.
 */

const activity = z.object({
  /** 지금 하는 일. 이번 턴에 아직 읽은 것이 없으면 null. */
  text: z.string().nullable(),
  /** 이번 턴이 시작된 때(ISO). */
  since: z.string(),
});
export type Activity = z.infer<typeof activity>;

/** 세션이 Agent 도구로 띄워 지금 도는 서브에이전트. Paseo 세션이 아니라 세션 목록에는 없다. */
const subagent = activity.extend({
  id: z.string(),
  title: z.string(),
  /** 띄운 도구 호출 id. Paseo 가 이 값으로 서브에이전트를 구분한다. */
  toolUseId: z.string().nullable(),
});
export type Subagent = z.infer<typeof subagent>;

/** 도는 세션 전부(세션 id → 하는 일)와 도는 서브에이전트(상위 세션 id → 목록). 끝난 것은 빠진다. */
export const listActivity = defineRpc({
  name: "activity.list",
  input: z.object({}),
  output: z.object({ items: z.record(z.string(), activity), subagents: z.record(z.string(), z.array(subagent)) }),
});

const MAX_TEXT = 120;

const fileName = (path: unknown) => (typeof path === "string" ? (path.split("/").pop() ?? "") : "");

/** 도구 호출을 한 줄로. 설명 없는 명령처럼 알려 줄 것이 없으면 null(앞에 보이던 줄을 둔다). 명령 원문은 쓰지 않는다. */
function toolLine(name: string, input: Record<string, unknown>): string | null {
  if (typeof input.description === "string" && input.description.trim()) return input.description.trim();
  const file = fileName(input.file_path ?? input.notebook_path);
  if (name === "Read" && file) return `${file} 읽는 중`;
  if ((name === "Edit" || name === "Write" || name === "NotebookEdit") && file) return `${file} 고치는 중`;
  if (name === "WebSearch" || name === "WebFetch") return "웹에서 찾아보는 중";
  if (name === "Skill" && typeof input.skill === "string") return `${input.skill} 스킬 실행 중`;
  if (name === "mcp__paseo__browser") return "브라우저로 확인하는 중";
  return null;
}

/** 답변 글의 첫 줄. 마크다운 표시는 뗀다. */
function firstLine(text: string): string | null {
  const line = text.split("\n").find((l) => /[\p{L}\p{N}]/u.test(l) && !l.startsWith("```"));
  return line?.replace(/^\s*(?:#+|[-*>]|\d+\.)\s+/, "").replace(/\*\*|`/g, "").trim() || null;
}

/** 대화 기록 한 줄(JSON)에서 지금 하는 일을 뽑는다. 다른 종류의 기록이거나 알려 줄 것이 없으면 null. sidechain 은 서브에이전트의 기록 파일을 읽을 때 켠다. */
export function activityOf(raw: string, sidechain = false): { text: string; at: number } | null {
  // 도구 결과처럼 큰 줄은 해석하지 않고 거른다.
  if (!raw.includes('"type":"assistant"')) return null;
  let record: { type?: string; isSidechain?: boolean; timestamp?: string; message?: { content?: unknown } };
  try {
    record = JSON.parse(raw) as typeof record;
  } catch {
    return null;
  }
  if (record.type !== "assistant" || Boolean(record.isSidechain) !== sidechain || !Array.isArray(record.message?.content)) return null;
  let text: string | null = null;
  for (const block of record.message.content as { type?: string; text?: string; name?: string; input?: Record<string, unknown> }[]) {
    if (block.type === "text" && block.text) text = firstLine(block.text) ?? text;
    else if (block.type === "tool_use" && block.name) text = toolLine(block.name, block.input ?? {}) ?? text;
  }
  return text ? { text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text, at: Date.parse(record.timestamp ?? "") || Date.now() } : null;
}
