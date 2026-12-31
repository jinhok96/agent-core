import { existsSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import type { FileChangeKind } from "../shared/contracts";
import { boardPath } from "./board";
import { planDir } from "./plans";

/*
 * 작업 보드 파일과 분배 계획 파일의 변경, 세션 대기 요청·보관(sessions)과 PR 상태(prs) 변경, 화면별 데이터 파일
 * (projects·routines·automations 등) 변경을 화면에 푸시한다(화면은 받으면 다시 읽는다).
 * 서버 확장은 onFileChange 로 PR(prs)·배포(deploy) 같은 변경을 듣고, `<확장 이름>/<종류>` 로 자기 변경을 알린다.
 * attention 은 세션이 질문·권한 요청으로 답을 기다리기 시작했다는 알림이다(keys: 세션 id). 앱이 알림음을 낸다.
 * turn-end 는 세션의 턴이 끝났다는 알림이다(keys: 세션 id). 그 세션을 보고 있던 앱이 읽었다고 알린다(sessions.seen).
 * activity 는 도는 세션이 하는 일(server/activity.ts)이 바뀌었다는 알림이다.
 * 파일은 임시 파일에 쓰고 rename 하는 경우가 많아 파일이 아니라 폴더를 지켜보고 이름으로 거른다.
 */
/** keys: 바뀐 대상(예: PR url). 없으면 그 종류 전체가 바뀐 것으로 본다. */
type Listener = (kind: FileChangeKind, keys?: string[]) => void;

/** 임시 파일 쓰기와 rename 처럼 연달아 오는 변경을 한 번으로 묶는다. */
const DEBOUNCE_MS = 150;

const listeners = new Set<Listener>();
const timers = new Map<FileChangeKind, ReturnType<typeof setTimeout>>();
/** 묶는 동안 모은 바뀐 대상. null 이면 종류 전체. */
const pendingKeys = new Map<FileChangeKind, Set<string> | null>();

/** 변경을 알린다. 연달아 오는 같은 종류의 변경은 한 번으로 묶는다. key 를 주면 화면이 그 대상만 다시 읽는다. */
export function notifyChange(kind: FileChangeKind, key?: string) {
  const keys = pendingKeys.has(kind) ? pendingKeys.get(kind) : new Set<string>();
  pendingKeys.set(kind, key === undefined || keys === null ? null : (keys ?? new Set<string>()).add(key));
  clearTimeout(timers.get(kind));
  timers.set(
    kind,
    setTimeout(() => {
      timers.delete(kind);
      const collected = pendingKeys.get(kind);
      pendingKeys.delete(kind);
      for (const listener of listeners) listener(kind, collected ? [...collected] : undefined);
    }, DEBOUNCE_MS),
  );
}

export function onFileChange(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 감시 중인 폴더(종류·폴더·이름 거르기마다 하나). 같은 대상을 여러 번 청해도 한 번만 지켜본다. */
const watchers = new Map<string, FSWatcher>();

/**
 * 폴더(이름을 주면 그 파일만)가 바뀌면 kind 변경을 알린다. 화면 데이터를 처음 읽을 때 부르면 되고, 여러 번 불러도 된다.
 * 폴더가 아직 없으면 지켜보지 않는다(다음 호출 때 다시 본다).
 */
export function watchPath(kind: FileChangeKind, dir: string, name?: string) {
  const key = `${kind}\0${dir}\0${name ?? ""}`;
  if (watchers.has(key) || !existsSync(dir)) return;
  try {
    const watcher = watch(dir, (_event, file) => (!name || file === name) && notifyChange(kind));
    watcher.on("error", () => {
      watcher.close();
      watchers.delete(key);
    });
    watchers.set(key, watcher);
  } catch (error) {
    console.error(`[dispatch-board] ${dir} 감시 실패`, error instanceof Error ? error.message : error);
  }
}

/** 파일 하나의 변경을 알린다(파일이 든 폴더를 지켜보고 이름으로 거른다). */
export function watchFile(kind: FileChangeKind, path: string) {
  watchPath(kind, dirname(path), basename(path));
}

/** 보드·계획 폴더를 지켜본다. 감시가 죽었거나 폴더가 늦게 생겼을 수 있어 보드·계획을 읽을 때마다 불러 다시 건다(이미 있으면 그대로). */
export function ensureBoardWatch() {
  watchFile("board", boardPath());
  watchPath("plans", planDir());
}

export function watchBoardFiles() {
  ensureBoardWatch();
  return () => {
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
    timers.forEach(clearTimeout);
    listeners.clear();
  };
}
