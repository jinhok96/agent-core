import { isAnchor, type StoryItem, type StoryKind } from "../shared/story";
import { AUTOMATED } from "./child-relay";
import { PR_CREATE } from "./pr-link";

/*
 * 대화 기록(jsonl) 한 줄에서 지나온 일을 골라낸다. 파일 읽기는 story.ts 가 한다.
 */

export interface Entry extends StoryItem {
  body?: string;
}
export interface Story {
  entries: Entry[];
  nextId: number;
  /** 결과를 기다리는 도구 호출: 커밋 제목들, PR 만들기(제목)·머지(번호), 질문, 확장이 읽는 도구. */
  pending: Map<string, { commits: string[]; pr?: string; merge?: string; question?: boolean; tool?: { name: string; read: StoryTool["read"] } }>;
  /** 확장이 도구 결과에서 알아 둔 것. 이름은 `<확장 이름>/…` 로 적는다. */
  facts: Map<string, unknown>;
}
export const newStory = (): Story => ({ entries: [], nextId: 1, pending: new Map(), facts: new Map() });

/** 확장이 결과를 읽는 도구. */
export interface StoryTool {
  /** 도구 이름. */
  name: RegExp;
  /** 알아 둘 것은 facts 에 적고, 지나온 일에 보일 것이 있으면 돌려준다(종류는 「이슈」). */
  read(call: { name: string; out: string; at: number }, facts: Map<string, unknown>): { text: string; from?: string } | null;
}
let storyTools: readonly StoryTool[] = [];
export function setStoryTools(tools: readonly StoryTool[]) {
  storyTools = tools;
}

const LINE_LIMIT = 200;
const BODY_LIMIT = 12_000;
/** compact 는 앞 글을 다시 적고, 커밋은 다시 하기도 한다. 이만큼 앞에 같은 글이 있으면 같은 일로 본다. */
const SAME_BACK = 40;

interface Block {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
}
interface Line {
  type?: string;
  timestamp?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  isCompactSummary?: boolean;
  message?: { content?: string | Block[]; stop_reason?: string | null };
  attachment?: { type?: string; prompt?: string | Block[]; commandMode?: string };
}

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? (content as Block[]).filter((b) => b?.type === "text").map((b) => b.text ?? "").join("\n")
      : "";

/** 첫 문장 줄. 제목 표시와 굵게 표시를 걷어 낸다. */
export function headline(text: string): string {
  const lines = text.split("\n").map((l) => l.trim());
  const first = lines.find((l) => l && !/^(```|---|\|)/.test(l)) ?? "";
  const plain = first.replace(/^(#+|[-*>]|\d+\.)\s+/, "").replace(/\*\*|__/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  return plain.length > LINE_LIMIT ? `${plain.slice(0, LINE_LIMIT - 1)}…` : plain;
}

/** 명령에 든 커밋 제목들. */
export function commitTitles(command: string): string[] {
  const found: string[] = [];
  const pattern = /\bgit\b(?:\s+-[cC]\s+\S+)*\s+commit\b[^\n]*?\s-[a-z]*m\s*(?:"\$\(cat <<-?\s*['"]?(\w+)['"]?\n([\s\S]*?)\n\s*\1\b|"((?:[^"\\]|\\.)*)"|'([^']*)')/g;
  for (const m of command.matchAll(pattern)) {
    const title = headline((m[2] ?? m[3] ?? m[4] ?? "").replace(/\\(["$`\\])/g, "$1"));
    if (title) found.push(title);
  }
  for (const m of command.matchAll(/\bgit\b(?:\s+-[cC]\s+\S+)*\s+commit\b[^\n]*?\s(?:-F|--file[= ])\s*-[^\n]*?<<-?\s*['"]?\w+['"]?[^\n]*\n([^\n]+)/g)) {
    const title = headline(m[1]);
    if (title) found.push(title);
  }
  return found;
}

/** 명령 자리에서 부른 `gh pr merge` 의 PR 번호. 번호를 안 적었으면 빈 글, 머지가 아니면 undefined. */
function mergeOf(command: string): string | undefined {
  const args = /(?:^|[;&|(]|\b(?:then|else|do)\b)\s*gh\s+pr\s+merge\b([^\n;&|]*)/m.exec(command)?.[1];
  return args === undefined || /--(auto|disable-auto)\b/.test(args) ? undefined : (/(?:^|\s)(?:\S*\/pull\/)?(\d+)\b/.exec(args)?.[1] ?? "");
}
/** 파이프로 이어 실패로 표시되지 않은 머지 실패. */
const MERGE_FAILED = /GraphQL|not mergeable|is not possible|failed|no pull requests found/i;

function add(story: Story, at: number, kind: StoryKind, text: string, extra: { from?: string; body?: string } = {}) {
  if (!text) return;
  if (kind !== "me" && kind !== "told" && story.entries.slice(-SAME_BACK).some((e) => e.kind === kind && e.text === text && e.from === extra.from)) return;
  const body = extra.body && extra.body.trim() !== text ? extra.body.trim().slice(0, BODY_LIMIT) : undefined;
  story.entries.push({ id: story.nextId++, at, kind, text, from: extra.from, body, more: body ? true : undefined });
}

/** 읽는 세션과 그 상위 세션. */
export interface Who {
  id: string;
  parentId: string | null;
  /** 예약 실행(루틴) 세션. 사용자 자리의 글이 모두 루틴 프롬프트다. */
  routine?: boolean;
}

/** 사용자도 다른 세션도 아닌, 도구가 사용자 자리에 넣은 글. */
const MACHINE = /^(\[(?:Subagent hand-back|secrets_run 끝|usage-window-anchor)\]|Resume working\.$|Another Claude session sent a message:|<paseo-system\b|<agent-message from=)/;
/** 인용 코멘트는 첫 줄이 정해진 안내라, 내가 단 말부터 보인다. */
const quoted = (text: string) => (/^사용자가 아래 부분을 인용하고/.test(text) ? (/^코멘트: ?([\s\S]*)/m.exec(text)?.[1] ?? text) : text);

/** 사용자 자리에 들어온 글. 하위 세션 보고·상위 세션의 지시·내 말을 가르고 자동 글은 버린다. */
function said(story: Story, at: number, raw: string, who: Who) {
  const text = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  if (!text || text === "Tool loaded.") return;
  const report = /<agent-response>\s*([\s\S]*?)\s*<\/agent-response>/.exec(text);
  if (report) {
    const title = /^Agent \S+ \((.*?)\) /m.exec(text)?.[1] ?? /source-agent-title="([^"]*)"/.exec(text)?.[1];
    return add(story, at, "report", headline(report[1]), { from: title, body: report[1] });
  }
  if (/<paseo-message kind="(?!agent-message")/.test(text) || MACHINE.test(text)) return;
  if (/^(This session is being continued|Caveat:|\[Request interrupted)/.test(text) || /^<(command-|local-command|task-notification|bash-)/.test(text)) return;
  if (AUTOMATED.test(text) || /^\[(compact|scheduled-resume|계속\])/.test(text)) return;
  const source = /<paseo-message kind="agent-message"[^>]*source-agent-id="([^"]*)"(?:[^>]*source-agent-title="([^"]*)")?/.exec(text);
  const plain = text.replace(/<paseo-message[^>]*\/>/g, "").replace(/<\/?[a-z_-]+(?: [^>]*)?>/g, "").trim();
  if (source?.[1] === who.id) return;
  const kind = !source ? (who.routine ? "told" : "me") : source[1] === who.parentId ? "told" : "report";
  add(story, at, kind, headline(quoted(plain)), { from: kind === "report" ? source?.[2] : undefined, body: plain });
}

/** 질문에 답한 글에서 고른 것만. */
const answered = (text: string) => [...text.matchAll(/"="((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join(" · ") || headline(text);

export function readLine(story: Story, raw: string, who: Who) {
  let line: Line;
  try {
    line = JSON.parse(raw) as Line;
  } catch {
    return;
  }
  if (line.isSidechain || line.isMeta || line.isCompactSummary) return;
  const at = Date.parse(line.timestamp ?? "");
  if (Number.isNaN(at)) return;
  if (line.type === "attachment") {
    // 도는 중에 끼어든 메시지.
    if (line.attachment?.type === "queued_command" && line.attachment.commandMode !== "task-notification") said(story, at, textOf(line.attachment.prompt), who);
    return;
  }
  const content = line.message?.content;
  if (line.type === "user") {
    for (const block of Array.isArray(content) ? content : []) {
      const call = block.type === "tool_result" && block.tool_use_id ? story.pending.get(block.tool_use_id) : undefined;
      if (!call) continue;
      story.pending.delete(block.tool_use_id as string);
      if (block.is_error) continue;
      const out = textOf(block.content);
      for (const title of call.commits) add(story, at, "commit", title);
      const url = call.pr !== undefined ? /https:\/\/github\.com\/[^\s/]+\/([^\s/]+)\/pull\/(\d+)/.exec(out) : null;
      if (url) add(story, at, "pr", `PR #${url[2]} 열기`, { from: url[0] });
      else if (call.pr) add(story, at, "pr", `PR 열기: ${call.pr}`);
      if (call.merge !== undefined && !MERGE_FAILED.test(out)) add(story, at, "pr", call.merge ? `PR #${call.merge} 머지` : "PR 머지");
      const seen = call.tool?.read({ name: call.tool.name, out, at }, story.facts);
      if (seen) add(story, at, "issue", seen.text, { from: seen.from });
      if (call.question) add(story, at, "me", `답: ${headline(answered(out))}`);
    }
    said(story, at, textOf(content), who);
    return;
  }
  if (line.type !== "assistant" || !Array.isArray(content)) return;
  for (const block of content) {
    if (block.type === "text" && block.text?.trim()) {
      const text = headline(block.text);
      if (text === PONG) continue;
      const final = line.message?.stop_reason === "end_turn" && !onlyWaits(block.text.trim());
      add(story, at, final ? "done" : "step", text, { body: block.text });
    }
    if (block.type !== "tool_use" || !block.id) continue;
    if (block.name === "mcp__paseo__create_agent") add(story, at, "child", String(block.input?.title ?? "하위 세션"));
    if (block.name === "AskUserQuestion") story.pending.set(block.id, { commits: [], question: true });
    const { name } = block;
    const tool = name ? storyTools.find((t) => t.name.test(name)) : undefined;
    if (name && tool) story.pending.set(block.id, { commits: [], tool: { name, read: tool.read } });
    if (block.name !== "Bash") continue;
    const command = String(block.input?.command ?? "");
    const commits = commitTitles(command);
    const pr = PR_CREATE.test(command) ? headline(/\s(?:--title|-t)[\s=]+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/.exec(command)?.slice(1).find(Boolean) ?? "") : undefined;
    const merge = mergeOf(command);
    if (commits.length > 0 || pr !== undefined || merge !== undefined) story.pending.set(block.id, { commits, pr, merge });
  }
}

/** 읽을 것 없이 기다린다고만 한 답. 한 문단의 문장이 모두 기다림이나 그 뒤에 할 일일 때만이다. */
const WAITING = /기다리|기다립|대기 중|새 소식은 없|[오나되]면 /;
const onlyWaits = (text: string) => !text.includes("\n") && /기다리|기다립|대기 중|새 소식은 없/.test(text) && text.split(/(?<=[.!?])\s+/).every((s) => WAITING.test(s));
/** 캐시를 살리는 핑에 한 답. */
const PONG = "확인";

/** 마지막 지시의 자리. 없으면 -1. */
export const anchorIndex = (entries: readonly Entry[]) => entries.findLastIndex((e) => isAnchor(e.kind));
