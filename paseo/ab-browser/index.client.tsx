import type { PluginClientContext } from "@getpaseo/plugin/client";
import { z } from "zod";
import { BrowserPanel } from "./client/browser-panel";
import { isRemoteHost, loadRemoteHost } from "./client/host-route";
import { applyLook, applyView, ELECTRON, ensureResident, followAgent, reloadResident, removeResident, useServer } from "./client/native-view";
import { PhonePanel } from "./client/phone-panel";
import { registerPhonePill } from "./client/phone-pill";
import { WEB } from "./client/web";
import { componentOptions, elementSource, getRemoteHost, nativeAttached, nativeDevice, nativeMedia, pageIcons, pickLook, recordMotion, reportRoute, screenEdited, setTabView, showRequests, waitPort } from "./shared/contracts";

declare const document: {
  getElementById(id: string): { remove(): void } | null;
  createElement(tag: string): { id: string; textContent: string };
  head: { appendChild(node: unknown): void };
} | undefined;
declare const window: { dispatchEvent(event: unknown): boolean } | undefined;
declare const CustomEvent: new (type: string, init: { detail: unknown }) => unknown;
declare const localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void } | undefined;

/*
 * 브라우저는 이 탭만 쓴다. Paseo 내장 브라우저를 새 탭 메뉴·새 탭 화면에서 숨기고, 내장 브라우저 단축키(⌘⇧B)를 이 탭에 준다.
 * 플러그인 API 로는 내장 항목을 뺄 수 없어 새 탭 행(testID workspace-new-tab-browser·workspace-new-tab-menu-browser)을 CSS 로 감춘다.
 * 단축키는 사용자 설정(설정 > 단축키)과 같은 저장소에 내장 바인딩을 「지정 안 함」으로 적어 둔다. 앱은 이 값을 시작할 때 읽어
 * 다음 실행부터 ⌘⇧B 가 이 탭을 연다. 사용자가 설정에서 내장 바인딩을 다시 지정하면 그 값을 덮지 않는다.
 */
const HIDE_STYLE_ID = "ab-browser-hide-builtin";
const HIDE_CSS = '[data-testid="workspace-new-tab-browser"],[data-testid="workspace-new-tab-menu-browser"]{display:none!important}';
const OVERRIDES_KEY = "@paseo:keyboard-shortcut-overrides";
const BUILTIN_BINDINGS = ["workspace-tab-target-browser-cmd-shift-b-mac", "workspace-tab-target-browser-ctrl-shift-b-non-mac"];
const OVERRIDE_DONE_KEY = "ab-browser:builtin-browser-shortcut-unassigned";

function hideBuiltinBrowser() {
  if (!WEB || !document) return () => {};
  document.getElementById(HIDE_STYLE_ID)?.remove();
  const style = document.createElement("style");
  style.id = HIDE_STYLE_ID;
  style.textContent = HIDE_CSS;
  document.head.appendChild(style);
  return () => document?.getElementById(HIDE_STYLE_ID)?.remove();
}

function unassignBuiltinShortcut() {
  if (!WEB || !localStorage || localStorage.getItem(OVERRIDE_DONE_KEY)) return;
  let overrides: Record<string, string | null> = {};
  try {
    overrides = JSON.parse(localStorage.getItem(OVERRIDES_KEY) ?? "{}") ?? {};
  } catch {
    return; // 사용자 설정을 읽지 못하면 건드리지 않는다.
  }
  for (const id of BUILTIN_BINDINGS) if (!(id in overrides)) overrides[id] = null;
  localStorage.setItem(OVERRIDES_KEY, JSON.stringify(overrides));
  localStorage.setItem(OVERRIDE_DONE_KEY, "1");
}

export default function contribute(client: PluginClientContext) {
  loadRemoteHost(() => client.rpc(getRemoteHost, {}));
  const removePanel = client.addWorkspacePanel({
    id: "browser",
    title: "브라우저(ab)",
    icon: "Globe",
    locations: ["workspace", "explorer"],
    params: z.object({ url: z.string().optional(), app: z.string().optional(), agent: z.string().optional() }),
    // 워크스페이스마다 탭 하나. url 은 그 탭을 그 주소로 옮기는 힌트다. app 은 그 주소가 어느 앱인지로, 앱마다 쓰던 프로필을 고른다. agent 는 휴대폰에서 이 탭을 연 세션으로, 요청을 거기로 보낸다.
    identity: () => "main",
    Component: WEB ? BrowserPanel : PhonePanel,
  });
  const removePill = WEB ? () => {} : registerPhonePill(client);
  const browserTabs = (workspaceId: string) => client.workspaceLayout(workspaceId).get().tabs.filter((tab) => tab.panelId === "ab-browser/browser");
  const agentTabs = new Map<string, string>(); // workspaceId -> 에이전트 때문에 띄운 탭
  // biome-ignore lint/correctness/useHookAtTopLevel: 이름만 use 로 시작하고 React 훅이 아니다.
  useServer({
    attached: (report) => client.rpc(nativeAttached, report),
    setMedia: (workspaceId, scheme, page) => client.rpc(nativeMedia, { workspaceId, scheme, page }),
    setDevice: (workspaceId, device, page) => client.rpc(nativeDevice, { workspaceId, device, page }),
    setView: (workspaceId, view) => client.rpc(setTabView, { workspaceId, view }),
    pickLook: (workspaceId, id, index, note) => client.rpc(pickLook, { workspaceId, id, index, note }),
    reportRoute: (report) => client.rpc(reportRoute, report),
    recordMotion: (workspaceId, run) => client.rpc(recordMotion, { workspaceId, run }).then((r) => r.frames),
    componentOptions: (workspaceId, names) => client.rpc(componentOptions, { workspaceId, names }),
    pageIcons: async (workspaceId) => (await client.rpc(pageIcons, { workspaceId })).icons,
    screenEdited: async (workspaceId, since, url) => (await client.rpc(screenEdited, { workspaceId, since, url })).edited,
    waitPort: (port) => client.rpc(waitPort, { port }).then((r) => r.open),
    openAppServers: (workspaceId) => void window?.dispatchEvent(new CustomEvent("paseo-app-servers", { detail: { workspaceId } })),
    tabClosed: (workspaceId) => {
      return client.workspaceLayout(workspaceId).get().panes.length > 0 && !browserTabs(workspaceId).length;
    },
    attachmentIds: (agentId) => client.composers({ agentId }).flatMap((c) => c.attachments.map((a) => a.item.id)),
    // 새 탭 메뉴는 identity 가 같은 탭이 있어도 늘 새로 만든다.
    closeExtraTab: (workspaceId) => {
      const extra = agentTabs.get(workspaceId);
      if (extra && browserTabs(workspaceId).length > 1) client.workspaceLayout(workspaceId).close(extra);
    },
  });
  // 에이전트가 브라우저 도구를 쓰면 그 워크스페이스 옆 칸에 탭을 띄운다(이미 있으면 그대로, 포커스는 뺏지 않는다).
  // 네이티브 탭 요청(blankUrl)이면 패널이 아직 없어도 webview 를 숨겨 띄우고 서버에 알린다.
  const stop = client.subscribe(showRequests, {}, ({ serverId, workspaceId, blankUrl, reload, page, view, look, archived }) => {
    const remote = isRemoteHost(serverId);
    if (archived) return removeResident(workspaceId);
    if (view) return void (ELECTRON && applyView(workspaceId, view));
    if (look) return void (ELECTRON && applyLook(workspaceId, look.now));
    if (page) return void (ELECTRON && remote && followAgent(workspaceId, page));
    if (reload) return void (ELECTRON && reloadResident(workspaceId, reload === "ignoreCache"));
    // 다른 기기의 webview 는 데몬 맥의 CDP 로 찾을 수 없어 알리지 않는다.
    if (blankUrl && ELECTRON && !remote) ensureResident(workspaceId, blankUrl, serverId).announce();
    try {
      const first = !browserTabs(workspaceId).length;
      const { tabId } = client.workspaceLayout(workspaceId).open({ panelId: "browser" }, { placement: { type: "beside" }, intent: "background" });
      if (first) agentTabs.set(workspaceId, tabId);
    } catch {
      // 이 앱이 모르는 워크스페이스(다른 호스트 등)면 띄우지 않는다.
    }
  });
  const showHidden = hideBuiltinBrowser();
  unassignBuiltinShortcut();
  const removeAction = client.addAction({
    id: "open",
    title: "브라우저(ab) 열기",
    icon: "Globe",
    context: "workspace",
    run: ({ workspaceLayout }) => void workspaceLayout.open({ panelId: "browser" }),
  });
  const removeKey = client.addKeybinding({ action: "open", combo: "Mod+Shift+B" });
  // 요소 선택(⌖)이 고른 요소를 작성창에 참조 칩으로 붙일 첨부 소스.
  const removeSource = client.addAttachmentSource(elementSource);
  return () => {
    void removeSource();
    void removePill();
    void removeKey();
    void removeAction();
    showHidden();
    stop();
    removePanel();
  };
}
