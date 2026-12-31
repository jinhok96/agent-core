import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import { getSidebarLayout, setSidebarLayout, type SidebarLayout } from "../shared/sidebar-layout";
import { onLocalStorageWrite } from "./web";

/*
 * 사이드바 배치(헤더·푸터 항목 순서와 보임, 프로젝트·워크스페이스·고정 순서)를 이 호스트에 붙는 웹·데스크톱 앱끼리 맞춘다.
 * Paseo 는 이것을 기기마다 로컬 저장소(@paseo:app-settings 의 sidebarNavItems·sidebarFooterItems,
 * sidebar-project-workspace-order)에 두고 플러그인 API 로는 열지 않는다. 그래서 그 키를 직접 읽고 쓴다.
 * - 켤 때 호스트의 배치를 받아 로컬과 다르면 로컬에 쓰고 한 번 새로고침한다(앱은 켤 때만 읽는다).
 * - 그 뒤 로컬에서 바뀌면 호스트에 올린다(마지막으로 바꾼 기기의 것이 남는다).
 * 네이티브 앱은 플러그인이 그 저장소에 닿을 수 없어 맞추지 않는다.
 */
declare const window: {
  localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  sessionStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
  location: { reload(): void };
};

const SETTINGS_KEY = "@paseo:app-settings";
const ORDER_KEY = "sidebar-project-workspace-order";
/** Paseo sidebar-order-store 의 persist version. 로컬에 값이 없을 때만 쓴다. */
const ORDER_VERSION = 3;
/** 새로고침 뒤에도 다르면 다시 새로고침하지 않고 로컬 것을 올린다(되풀이 방지). */
const RELOADED_FLAG = "dispatch-board.sidebar-sync.reloaded";

function parseObject(raw: string | null): Record<string, unknown> {
  try {
    const value: unknown = raw ? JSON.parse(raw) : null;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function readLocal(): SidebarLayout {
  const settings = parseObject(window.localStorage.getItem(SETTINGS_KEY));
  const order = parseObject(window.localStorage.getItem(ORDER_KEY)).state as Partial<SidebarLayout["order"]> | undefined;
  return {
    navItems: Array.isArray(settings.sidebarNavItems) ? settings.sidebarNavItems : [],
    footerItems: Array.isArray(settings.sidebarFooterItems) ? settings.sidebarFooterItems : [],
    order: {
      projectOrder: order?.projectOrder ?? [],
      pinnedWorkspaceOrder: order?.pinnedWorkspaceOrder ?? [],
      workspaceOrderByProject: order?.workspaceOrderByProject ?? {},
    },
  };
}

function writeLocal(layout: SidebarLayout) {
  const settings = parseObject(window.localStorage.getItem(SETTINGS_KEY));
  window.localStorage.setItem(
    SETTINGS_KEY,
    JSON.stringify({ ...settings, sidebarNavItems: layout.navItems, sidebarFooterItems: layout.footerItems }),
  );
  const order = parseObject(window.localStorage.getItem(ORDER_KEY));
  window.localStorage.setItem(ORDER_KEY, JSON.stringify({ version: ORDER_VERSION, ...order, state: layout.order }));
}

/** 같은 배치인지 본다. 키 순서는 readLocal·스키마가 늘 같게 만든다. */
function same(a: SidebarLayout, b: SidebarLayout) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function startSidebarSync(client: PluginClientContext): () => void {
  if (Platform.OS !== "web") return () => {};
  let stopped = false;
  /** 켤 때 맞추기가 끝나기 전의 로컬 쓰기는 올리지 않는다(호스트 배치를 기본값으로 덮지 않게). */
  let ready = false;
  let uploaded = "";
  let timer: ReturnType<typeof setTimeout> | undefined;

  const upload = () => {
    timer = undefined;
    if (stopped) return;
    const local = readLocal();
    const raw = JSON.stringify(local);
    if (raw === uploaded) return;
    uploaded = raw;
    client.rpc(setSidebarLayout, local).catch((error: unknown) => {
      uploaded = "";
      console.error("[dispatch-board] 사이드바 배치 올리기 실패", error);
    });
  };
  // 드래그 한 번에 여러 번 쓰므로 잠잠해진 뒤 한 번 올린다.
  const schedule = () => {
    if (!ready) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(upload, 1000);
  };
  const offSettings = onLocalStorageWrite(SETTINGS_KEY, schedule);
  const offOrder = onLocalStorageWrite(ORDER_KEY, schedule);

  client
    .rpc(getSidebarLayout, {})
    .then(({ layout }) => {
      if (stopped) return;
      const local = readLocal();
      if (layout && !same(layout, local)) {
        if (!window.sessionStorage.getItem(RELOADED_FLAG)) {
          writeLocal(layout);
          window.sessionStorage.setItem(RELOADED_FLAG, "1");
          window.location.reload();
          return;
        }
        console.warn("[dispatch-board] 새로고침 뒤에도 사이드바 배치가 달라 이 기기 배치를 올림");
      }
      window.sessionStorage.removeItem(RELOADED_FLAG);
      uploaded = layout && same(layout, local) ? JSON.stringify(local) : "";
      ready = true;
      upload();
    })
    .catch((error: unknown) => console.error("[dispatch-board] 사이드바 배치 받기 실패", error));

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    offSettings();
    offOrder();
  };
}
