import type { PaseoApi } from "./paseo-api";

/**
 * 데몬 목록 API 는 한 번에 200개까지만 주고(더 크게 달라고 하면 요청 검증에서 거부한다) 나머지는 커서로 넘긴다.
 * 보관 포함 세션·워크스페이스는 200개를 넘으므로, 판정에 쓰는 목록은 커서를 따라 끝까지 모은다.
 */
const PAGE_LIMIT = 200;
/** 커서가 되풀이되거나 끝나지 않는 이상 응답에 무한히 돌지 않게 하는 상한(200 × 100 = 2만 개). */
const MAX_PAGES = 100;

function nextCursor(pageInfo: { hasMore?: boolean; nextCursor?: string | null } | undefined, seen: Set<string>) {
  const cursor = pageInfo?.hasMore ? (pageInfo.nextCursor ?? undefined) : undefined;
  if (!cursor) return undefined;
  if (seen.has(cursor) || seen.size >= MAX_PAGES) throw new Error("목록 커서가 끝나지 않습니다");
  seen.add(cursor);
  return cursor;
}

type AgentListOptions = Omit<NonNullable<Parameters<PaseoApi["agents"]["list"]>[0]>, "page" | "subscribe">;
type WorkspaceListOptions = Omit<NonNullable<Parameters<PaseoApi["workspaces"]["list"]>[0]>, "page" | "subscribe">;
type AgentEntry = Awaited<ReturnType<PaseoApi["agents"]["list"]>>["entries"][number];
type WorkspaceEntry = Awaited<ReturnType<PaseoApi["workspaces"]["list"]>>["entries"][number];

export async function listAllAgents(paseo: PaseoApi, options: AgentListOptions = {}) {
  const entries: AgentEntry[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ ...options, page: { limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}) } });
    entries.push(...page.entries);
    cursor = nextCursor(page.pageInfo, seen);
  } while (cursor);
  return { entries };
}

export async function listAllWorkspaces(paseo: PaseoApi, options: WorkspaceListOptions = {}) {
  const entries: WorkspaceEntry[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await paseo.workspaces.list({ ...options, page: { limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}) } });
    entries.push(...page.entries);
    cursor = nextCursor(page.pageInfo, seen);
  } while (cursor);
  return { entries };
}
