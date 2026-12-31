import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useSyncExternalStore } from "react";
import { setNavTiles } from "./web";

/*
 * 사이드바 헤더 타일 줄의 「새 세션」·「더보기」. 헤더 항목은 Paseo 가 작업 사이드바와 따로 그리므로 상태를 모듈에 둔다.
 * 작업 사이드바가 넓은 웹 화면에 떠 있는 동안에만 보이고, 그 밖에는 헤더가 원래 줄 목록 그대로다.
 */

interface LaunchState {
  /** 작업 사이드바의 「새 세션」 프로젝트 메뉴를 연다. 사이드바가 없으면 null. */
  openNewSession: (() => void) | null;
  moreOpen: boolean;
}

let state: LaunchState = { openNewSession: null, moreOpen: false };
const listeners = new Set<() => void>();

function update(next: Partial<LaunchState>) {
  state = { ...state, ...next };
  setNavTiles(state.openNewSession ? (state.moreOpen ? "open" : "tiles") : null);
  listeners.forEach((listener) => listener());
}

const useLaunch = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => state,
  );

/** 헤더 항목이 타일로 보이는 중인지. 타일은 칸이 좁아 짧은 이름을 쓴다. */
export const useNavTiles = () => useLaunch().openNewSession !== null;

/** 작업 사이드바가 떠 있는 동안 타일 줄을 켠다. 돌려준 함수로 끈다. */
export function mountNavTiles(openNewSession: () => void): () => void {
  update({ openNewSession });
  return () => {
    if (state.openNewSession === openNewSession) update({ openNewSession: null });
  };
}

export function NewSessionItem(_props: PluginSidebarItemProps) {
  const { openNewSession } = useLaunch();
  if (!openNewSession) return null;
  return <SidebarRow icon="Plus" label="새 세션" active={false} onPress={openNewSession} />;
}

export function NavMoreItem(_props: PluginSidebarItemProps) {
  const { openNewSession, moreOpen } = useLaunch();
  if (!openNewSession) return null;
  return <SidebarRow icon={moreOpen ? "ChevronUp" : "Ellipsis"} label={moreOpen ? "접기" : "더보기"} active={false} onPress={() => update({ moreOpen: !moreOpen })} />;
}
