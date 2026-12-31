import { watch } from "node:fs";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { notify } from "./notify";
import { dataFile } from "./paths";

/*
 * 셸 스크립트(launchd 감시 등)가 Paseo 알림을 보내는 통로. 이 폴더에 `<이름>.json` 을 넣으면 알림으로 보내고 지운다.
 * 내용: {"title": "...", "body": "...", "key"?: "...", "workspaceId"?: "...", "agentId"?: "..."}
 * workspaceId·agentId 가 있으면 알림을 누를 때 그리로 간다. 반쯤 쓴 파일을 읽지 않게 다른 이름(.tmp)으로 쓰고 mv 한다.
 * "openBrowser": {"url": "...", "workspaceId": "..."} 가 있으면 떠 있는 맥 앱이 그 워크스페이스 오른쪽 칸에 브라우저 탭으로 연다.
 * 앱이 떠 있지 않으면 열지 않는다(알림만 남는다).
 */
export const notifyInbox = () => dataFile("notify-inbox");

type BrowserOpen = { url: string; workspaceId: string };
const browserListeners = new Set<(request: BrowserOpen) => void>();

/** 수신함의 브라우저 열기 요청을 받는다. 돌려주는 함수로 푼다. */
export function onBrowserOpen(listener: (request: BrowserOpen) => void) {
  browserListeners.add(listener);
  return () => void browserListeners.delete(listener);
}

interface InboxItem {
  title?: unknown;
  body?: unknown;
  key?: unknown;
  workspaceId?: unknown;
  agentId?: unknown;
  openBrowser?: { url?: unknown; workspaceId?: unknown };
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);

async function deliver(name: string) {
  const path = join(notifyInbox(), name);
  let item: InboxItem;
  try {
    item = JSON.parse(await readFile(path, "utf8")) as InboxItem;
  } catch {
    // 이미 다른 이벤트가 처리해 지웠거나 JSON 이 아니다. 잘못된 파일은 지운다.
    await rm(path, { force: true });
    return;
  }
  await rm(path, { force: true });
  const url = text(item.openBrowser?.url);
  const browserWorkspace = text(item.openBrowser?.workspaceId);
  if (url && browserWorkspace) for (const listener of browserListeners) listener({ url, workspaceId: browserWorkspace });
  const title = text(item.title);
  if (!title) return;
  const agentId = text(item.agentId);
  const workspaceId = text(item.workspaceId);
  notify({
    title: title.slice(0, 160),
    body: (text(item.body) ?? "").slice(0, 500),
    key: text(item.key),
    open: agentId ? { type: "agent", agentId } : workspaceId ? { type: "workspace", workspaceId } : undefined,
  });
}

export async function watchNotifyInbox() {
  await mkdir(notifyInbox(), { recursive: true });
  const pending = new Set<string>();
  const handle = (name: string | null) => {
    if (!name?.endsWith(".json") || pending.has(name)) return;
    pending.add(name);
    void deliver(name)
      .catch((error) => console.error("[dispatch-board] 알림 파일 처리 실패", error instanceof Error ? error.message : error))
      .finally(() => pending.delete(name));
  };
  const watcher = watch(notifyInbox(), (_event, name) => handle(name));
  // 처리하지 않은 error 이벤트는 데몬 전체의 uncaught exception 이 된다.
  watcher.on("error", (error) => {
    console.error("[dispatch-board] 알림 폴더 감시 실패", error.message);
    watcher.close();
  });
  // 플러그인이 꺼져 있던 사이에 쌓인 파일.
  for (const name of await readdir(notifyInbox())) handle(name);
  return () => watcher.close();
}
