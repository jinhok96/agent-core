import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import type { PaseoApi } from "./paseo-api";
import { WINDOWS } from "./core/system";
import type { EditApprovalAction, EditApprovalItem } from "../shared/edit-approval";

/*
 * 대기 중인 도구 권한 요청을 읽는다. Edit·MultiEdit·Write 는 파일의 변경 전(지금 디스크)·후(요청대로 바꾼 것)를 만들고,
 * 사용자가 고른 응답을 Paseo 승인 카드와 같은 형태로 보낸다(packages/app agent-stream/view.tsx PermissionRequestCard).
 */

/** 이보다 큰 파일은 전체를 싣지 않고 old_string·new_string 만 비교한다. */
const MAX_FILE = 1024 * 1024;
/** 명령·입력 JSON 은 앞부분만 싣는다. */
const MAX_TEXT = 8000;

const ALWAYS = "accept-always";
const DEFAULT_ACTIONS: EditApprovalAction[] = [
  { id: "reject", label: "거부", behavior: "deny" },
  { id: "accept", label: "허용", behavior: "allow" },
];

interface PendingRequest {
  id: string;
  kind?: string;
  name?: string;
  input?: Record<string, unknown>;
  detail?: { type?: string; filePath?: string; oldString?: string; newString?: string; content?: string; command?: string };
  /** 「계속 허용」을 고르면 적용할 권한 규칙(Claude 가 요청마다 제안한다). */
  suggestions?: Record<string, unknown>[];
  actions?: { id: string; label: string; behavior: "allow" | "deny" }[];
}

interface Replacement {
  oldString: string;
  newString: string;
  replaceAll: boolean;
}

const str = (value: unknown) => (typeof value === "string" ? value : undefined);

/** 요청에서 파일 경로와 바꿀 내용(교체 목록 또는 새 전체 내용)을 읽는다. Claude 는 input, 그 밖에는 detail 을 본다. */
function readChange(request: PendingRequest): { filePath: string; edits: Replacement[] } | { filePath: string; content: string } | null {
  const input = request.input ?? {};
  const detail = request.detail;
  const filePath = str(input.file_path) ?? detail?.filePath;
  if (!filePath) return null;
  const content = str(input.content) ?? (detail?.type === "write" ? detail.content : undefined);
  if (content !== undefined) return { filePath, content };
  if (Array.isArray(input.edits)) {
    const edits = (input.edits as Record<string, unknown>[]).map((e) => ({
      oldString: str(e.old_string) ?? "",
      newString: str(e.new_string) ?? "",
      replaceAll: e.replace_all === true,
    }));
    return { filePath, edits };
  }
  const oldString = str(input.old_string) ?? (detail?.type === "edit" ? detail.oldString : undefined);
  const newString = str(input.new_string) ?? (detail?.type === "edit" ? detail.newString : undefined);
  if (oldString === undefined || newString === undefined) return null;
  return { filePath, edits: [{ oldString, newString, replaceAll: input.replace_all === true }] };
}

/** Edit 도구처럼 바꾼다. 못 찾으면 그 이유를 던진다. `$&` 같은 치환 패턴이 해석되지 않게 split·slice 로 바꾼다. */
function applyEdits(text: string, edits: Replacement[]) {
  let out = text;
  for (const [i, edit] of edits.entries()) {
    const label = edits.length > 1 ? `${i + 1}번째 교체의 ` : "";
    if (edit.oldString === "") {
      // 빈 old_string 은 새 파일 만들기다.
      if (out !== "") throw new Error(`${label}old_string 이 비었는데 파일이 이미 있습니다.`);
      out = edit.newString;
      continue;
    }
    const at = out.indexOf(edit.oldString);
    if (at < 0) throw new Error(`${label}old_string 을 지금 파일에서 찾지 못했습니다.`);
    // Edit 도구는 replace_all 없이 여러 곳에서 찾으면 실패하므로 같은 결과로 보인다.
    if (!edit.replaceAll && out.indexOf(edit.oldString, at + edit.oldString.length) >= 0) throw new Error(`${label}old_string 이 파일 여러 곳에 있습니다.`);
    out = edit.replaceAll ? out.split(edit.oldString).join(edit.newString) : out.slice(0, at) + edit.newString + out.slice(at + edit.oldString.length);
  }
  return out;
}

async function readCurrent(path: string): Promise<string | null> {
  try {
    const file = await readFile(path, "utf8");
    // Windows 의 git 은 줄 끝을 CRLF 로 받아 두는데 Edit 도구의 글은 LF 다.
    const text = WINDOWS ? file.replaceAll("\r\n", "\n") : file;
    return text.length > MAX_FILE ? null : text;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

async function toItem(request: PendingRequest, cwd: string | null): Promise<EditApprovalItem> {
  const change = readChange(request);
  // 허용이 여럿이면 가장 가벼운 「허용」이 맨 뒤에 온다(화면은 온 순서대로 그린다).
  const actions = request.actions?.length
    ? request.actions.map(({ id, label, behavior }) => ({ id, label, behavior }))
    : request.suggestions?.length
      ? [DEFAULT_ACTIONS[0], { id: ALWAYS, label: "계속 허용", behavior: "allow" as const }, DEFAULT_ACTIONS[1]]
      : DEFAULT_ACTIONS;
  if (!change) {
    const text = str(request.input?.command) ?? request.detail?.command ?? JSON.stringify(request.input ?? {}, null, 2);
    return { requestId: request.id, tool: request.name ?? "도구", filePath: "", text: text.slice(0, MAX_TEXT), before: "", after: "", error: null, actions };
  }
  const filePath = isAbsolute(change.filePath) || !cwd ? change.filePath : resolve(cwd, change.filePath);
  const base = { requestId: request.id, tool: request.name ?? "Edit", filePath, text: null, actions };
  // 파일을 못 읽거나 교체가 어긋나면 요청에 든 문자열끼리만 비교한다.
  const fallback = (error: string): EditApprovalItem => {
    const edits = "edits" in change ? change.edits : [{ oldString: "", newString: change.content, replaceAll: false }];
    return { ...base, before: edits.map((e) => e.oldString).join("\n"), after: edits.map((e) => e.newString).join("\n"), error };
  };
  let before: string | null;
  try {
    before = await readCurrent(filePath);
  } catch (error) {
    return fallback(`파일을 읽지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (before === null) return fallback("파일이 1MB 를 넘어 바뀌는 부분만 보여 줍니다.");
  if ("content" in change) return { ...base, before, after: change.content, error: null };
  try {
    return { ...base, before, after: applyEdits(before, change.edits), error: null };
  } catch (error) {
    return fallback(error instanceof Error ? error.message : String(error));
  }
}

export async function getEditApprovals(paseo: PaseoApi, { agentId }: { agentId: string }) {
  const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
  const items: EditApprovalItem[] = [];
  for (const request of (agent?.pendingPermissions ?? []) as PendingRequest[]) {
    if (request.kind !== "tool") continue;
    items.push(await toItem(request, agent?.cwd ?? null));
  }
  return { items };
}

export async function respondEditApproval(
  paseo: PaseoApi,
  { agentId, requestId, actionId, behavior, reason }: { agentId: string; requestId: string; actionId: string; behavior: "allow" | "deny"; reason?: string },
) {
  const handle = paseo.agents.ref(agentId);
  if (actionId === ALWAYS) {
    const pending = ((await handle.refresh())?.agent.pendingPermissions ?? []) as PendingRequest[];
    const suggestions = pending.find((request) => request.id === requestId)?.suggestions;
    if (!suggestions?.length) throw new Error("이미 답했거나 사라진 요청입니다.");
    await handle.respondToPermission({ requestId, response: { behavior: "allow", updatedPermissions: suggestions } });
  } else {
    await handle.respondToPermission({
      requestId,
      response: behavior === "allow" ? { behavior, selectedActionId: actionId } : { behavior, selectedActionId: actionId, message: reason?.trim() || "Denied by user" },
    });
  }
  // 허용 응답에는 글을 실을 수 없어, 돌고 있는 턴에 메시지로 이어 보낸다.
  if (behavior === "allow" && reason?.trim()) await handle.send(reason.trim(), { activeTurnBehavior: "steer" });
  return { ok: true };
}
