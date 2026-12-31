import type { PluginCleanup, PluginTheme } from "@getpaseo/plugin";
import type { PluginClientContext, PluginSidebarItemContribution } from "@getpaseo/plugin/client";
import type { ComponentType } from "react";

/*
 * 폭이 좁은 화면(휴대폰)에서 작업 사이드바를 쓰는 동안 헤더 항목을 Paseo 의 「플러그인」 묶음에서 빼고,
 * 작업 사이드바가 타일 한 줄로 대신 그린다(nav-tiles.tsx). 묶음은 항목이 하나라도 남으면 보이므로 모든 플러그인이 함께 뺀다.
 * 플러그인끼리는 import 할 수 없어 상태를 globalThis 에 두고, dispatch-board·notes 와 프로필의 플러그인이 이 파일을 똑같이 둔다.
 */

export interface CompactNavItem {
  id: string;
  label: string;
  icon: string;
  onPress(): void;
  /** 타일 아이콘 옆에 붙는 숫자·상태. */
  Badge?: ComponentType<{ theme: PluginTheme }>;
  /** 헤더 항목이 없는 동안에도 떠 있어야 하는 것(알림 모달 등). */
  Mount?: ComponentType<{ theme: PluginTheme; layout: { compact: boolean } }>;
}

interface CompactNav {
  hidden: boolean;
  items: readonly CompactNavItem[];
  listeners: Set<() => void>;
}

const shared = globalThis as unknown as { __paseoCompactNav?: CompactNav };
export const compactNav: CompactNav = (shared.__paseoCompactNav ??= { hidden: false, items: [], listeners: new Set() });

const notify = () => [...compactNav.listeners].forEach((listener) => listener());

export function setCompactNavHidden(hidden: boolean) {
  if (compactNav.hidden === hidden) return;
  compactNav.hidden = hidden;
  notify();
}

/** 헤더 항목을 등록하되, 작업 사이드바가 대신 그리는 동안에는 뺀다. item 이 없으면 대신 그리지 않는다. */
export function addHeaderItem(client: PluginClientContext, contribution: PluginSidebarItemContribution, item?: Omit<CompactNavItem, "id">): PluginCleanup {
  let remove: PluginCleanup | null = null;
  const sync = () => {
    if (!compactNav.hidden) remove ??= client.addSidebarHeaderItem(contribution);
    else if (remove) {
      void remove();
      remove = null;
    }
  };
  sync();
  compactNav.listeners.add(sync);
  const entry = item && { ...item, id: contribution.id };
  if (entry) {
    // 리로드하면 새 등록이 먼저 올 수 있어 같은 id 는 그 자리에서 바꾼다.
    const known = compactNav.items.some((i) => i.id === entry.id);
    compactNav.items = known ? compactNav.items.map((i) => (i.id === entry.id ? entry : i)) : [...compactNav.items, entry];
    notify();
  }
  return () => {
    compactNav.listeners.delete(sync);
    if (!entry) return;
    compactNav.items = compactNav.items.filter((i) => i !== entry);
    notify();
  };
}
