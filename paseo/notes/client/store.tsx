import type { PluginRpcContract } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import type { z } from "zod";
import { quickHash } from "../shared/hash";
import { createContext, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { deleteNote, getLayout, moveNote, placeNote, readNote, renameNote, saveLayout, writeNote, type LayoutState, type Pane } from "../shared/contracts";
import { errorText } from "./ui";

/*
 * 메모장 화면의 상태. 페이지 본문(자동 저장)과 배치(탭·분할·사이드바)를 들고 있다.
 * 같은 페이지를 두 칸에 열어도 본문은 하나를 나눠 쓴다. 배치는 바뀔 때마다 서버에 저장해 껐다 켜도 이어 본다.
 */

const SAVE_DELAY_MS = 500;
const LAYOUT_DELAY_MS = 300;
const RETRY_DELAY_MS = 3000;
export const MAX_PANES = 4;

export type DocState =
  | { status: "loading" }
  | { status: "missing" }
  | {
      status: "ready";
      text: string;
      dirty: boolean;
      saving: boolean;
      error: string | null;
      /** 바깥 내용으로 본문을 갈아 끼울 때마다 는다. 편집기는 이것이 바뀌면 고치던 블록을 닫는다(줄 범위가 어긋나지 않게). */
      reloads?: number;
    };

const LOADING: DocState = { status: "loading" };

type DocEntry = {
  state: DocState;
  timer: ReturnType<typeof setTimeout> | null;
  saving: Promise<void> | null;
  /** 이 페이지를 고치는 중인 편집기 수. 고치는 동안에는 바깥 변경으로 본문을 갈아 끼우지 않는다. */
  editing: number;
  /** 고치는 동안 바깥에서 바뀌었다. 편집이 끝나면 다시 읽는다. */
  stale: boolean;
  /** 서버에서 마지막으로 읽었거나 쓴 원문. 저장할 때 이것과 서버 파일이 다르면 덮지 않는다. */
  serverText: string | null;
};

type Call<C extends PluginRpcContract> = (input: z.input<C["input"]>) => Promise<z.output<C["output"]>>;

type Api = {
  read: Call<typeof readNote>;
  write: Call<typeof writeNote>;
  rename: Call<typeof renameNote>;
  move: Call<typeof moveNote>;
  place: Call<typeof placeNote>;
  remove: Call<typeof deleteNote>;
  getLayout: Call<typeof getLayout>;
  saveLayout: Call<typeof saveLayout>;
};

const DEFAULT_LAYOUT: LayoutState = {
  panes: [{ id: "p1", tabs: [], active: null, weight: 1 }],
  activePane: "p1",
  sidebarOpen: true,
  sidebarWidth: 260,
  expanded: [],
};

function under(path: string, prefix: string) {
  return path === prefix || path.startsWith(`${prefix}/`);
}

function ancestors(path: string) {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

export class NotesStore {
  api: Api;
  private docs = new Map<string, DocEntry>();
  private listeners = new Set<() => void>();
  layout: LayoutState | null = null;
  private layoutTimer: ReturnType<typeof setTimeout> | null = null;
  /** 이름을 바꾸거나 옮긴 페이지의 옛 경로 → 새 경로. 열린 편집기가 경로가 바뀐 것을 알아보는 데 쓴다. */
  private renamed = new Map<string, string>();
  /** 이름 바꾸기·옮기기가 진행 중인 경로. 그 아래 저장은 끝날 때까지 미룬다. */
  private paused = new Set<string>();
  /** 새로 만든 페이지는 제목 칸에 바로 커서를 둔다. */
  focusTitle: string | null = null;

  constructor(api: Api) {
    this.api = api;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private emit() {
    for (const listener of this.listeners) listener();
  }

  // ── 본문 ──

  getDoc = (path: string): DocState => this.docs.get(path)?.state ?? LOADING;

  private entry(path: string) {
    let entry = this.docs.get(path);
    if (!entry) {
      entry = { state: LOADING, timer: null, saving: null, editing: 0, stale: false, serverText: null };
      this.docs.set(path, entry);
      // 같은 이름으로 새로 연 페이지는 예전 이름 바꾸기 기록과 무관하다.
      this.renamed.delete(path);
      void this.load(path);
    }
    return entry;
  }

  ensure(path: string) {
    this.entry(path);
  }

  private set(path: string, state: DocState) {
    const entry = this.docs.get(path);
    if (!entry) return;
    entry.state = state;
    this.emit();
  }

  private async load(path: string) {
    try {
      // 다른 도구가 CRLF 로 쓴 파일도 줄 단위 편집이 맞도록 LF 로 맞춘다.
      const raw = (await this.api.read({ path })).text;
      const text = raw.replace(/\r\n?/g, "\n");
      const entry = this.docs.get(path);
      if (!entry) return;
      const current = entry.state;
      // 읽는 사이에 사용자가 고쳤으면 그쪽을 둔다. 원문 기준도 옛것으로 두어, 다음 저장이 바깥 변경과 충돌로 잡혀 사본을 남기게 한다.
      if (current.status === "ready" && current.dirty) return;
      entry.serverText = raw;
      if (current.status === "ready" && current.text === text) return;
      this.set(path, { status: "ready", text, dirty: false, saving: false, error: null, reloads: (current.status === "ready" ? (current.reloads ?? 0) : 0) + 1 });
    } catch {
      const current = this.docs.get(path)?.state;
      // 고치던 본문은 지우지 않는다(다음 저장이 파일을 다시 만든다).
      if (current?.status === "ready" && current.dirty) return;
      this.set(path, { status: "missing" });
    }
  }

  /** 화면을 떠난 뒤에는 실패한 저장을 다시 걸지 않는다(타이머·RPC 가 끝없이 남지 않게). */
  disposed = false;

  private schedule(path: string, delay = SAVE_DELAY_MS) {
    const entry = this.docs.get(path);
    if (!entry || this.disposed) return;
    if (entry.timer) clearTimeout(entry.timer);
    // 타이머가 도는 사이 이름이 바뀌어도 지금 경로로 저장한다.
    entry.timer = setTimeout(() => void this.save(path), delay);
  }

  edit(path: string, text: string) {
    const entry = this.entry(path);
    if (entry.state.status !== "ready" || entry.state.text === text) return;
    entry.state = { ...entry.state, text, dirty: true };
    this.schedule(path);
    this.emit();
  }

  private isPaused(path: string) {
    for (const p of this.paused) if (under(path, p)) return true;
    return false;
  }

  /** force 는 이름 바꾸기 직전 flush 처럼 멈춤 중에도 저장해야 할 때 쓴다. */
  private async save(oldPath: string, force = false) {
    const path = this.resolve(oldPath);
    const entry = this.docs.get(path);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    // 이름 바꾸기·옮기기 중에는 옛 경로에 파일을 다시 만들지 않게 미룬다. 끝나면 다시 건다.
    if (!force && this.isPaused(path)) return;
    // 겹친 저장(타이머·flush)이 같은 base 로 두 번 쓰면 뒤쪽이 가짜 충돌 사본을 만든다. 앞 저장이 모두 끝난 뒤 한 번만 쓴다.
    while (entry.saving) await entry.saving;
    const state = entry.state;
    if (state.status !== "ready" || !state.dirty) return;
    const text = state.text;
    this.set(path, { ...state, saving: true });
    let failed = false;
    const saving = (entry.saving = this.api
      .write({ path, text, baseHash: quickHash(entry.serverText) })
      .then(({ conflict }) => {
        const now = entry.state;
        if (conflict) {
          // 세션·다른 칸이 그사이 고쳤다. 내 내용은 사본으로 남았으니 바뀐 내용을 보여 준다.
          // 저장하는 사이 더 친 글이 있으면 그것도 사본으로 남긴다(일부러 맞지 않는 base 로 보내 사본만 만들게 한다).
          if (now.status === "ready" && now.text !== text) void this.api.write({ path, text: now.text, base: "\u0000" }).catch(() => {});
          entry.serverText = conflict.current;
          const copy = conflict.copyPath.split("/").pop()?.replace(/\.md$/, "") ?? conflict.copyPath;
          this.set(path, {
            status: "ready",
            text: (conflict.current ?? "").replace(/\r\n?/g, "\n"),
            dirty: false,
            saving: false,
            error: `다른 곳에서 바뀌어 내 내용은 「${copy}」 사본으로 남겼습니다`,
            reloads: (now.status === "ready" ? (now.reloads ?? 0) : 0) + 1,
          });
          return;
        }
        entry.serverText = text;
        if (now.status === "ready") this.set(path, { ...now, dirty: now.text !== text, saving: false, error: null });
      })
      .catch((error: unknown) => {
        failed = true;
        const now = entry.state;
        if (now.status === "ready") this.set(path, { ...now, saving: false, error: `저장 실패: ${errorText(error)}` });
      }));
    await saving;
    if (entry.saving === saving) entry.saving = null;
    if (failed) this.schedule(path, RETRY_DELAY_MS);
    // 저장하는 동안 바깥에서 바뀐 것은 편집기가 없을 때 다시 읽는다.
    else if (entry.stale && entry.editing === 0 && entry.state.status === "ready" && !entry.state.dirty) {
      entry.stale = false;
      void this.load(path);
    }
  }

  /** 미뤄 둔 저장을 바로 한다. 이름 바꾸기·옮기기·지우기 전과 화면을 떠날 때 부른다. */
  async flush(prefix?: string) {
    const paths = [...this.docs.keys()].filter((p) => prefix === undefined || under(p, prefix));
    await Promise.all(paths.map((p) => this.save(p, true)));
  }

  beginEdit(path: string) {
    this.entry(this.resolve(path)).editing++;
  }

  /** 옛 경로를 지금 경로로 바꾼다. */
  resolve(path: string) {
    let p = path;
    for (let i = 0; i < 100 && this.renamed.has(p); i++) p = this.renamed.get(p)!;
    return p;
  }

  endEdit(oldPath: string) {
    const path = this.resolve(oldPath);
    const entry = this.docs.get(path);
    if (!entry) return;
    entry.editing = Math.max(0, entry.editing - 1);
    if (entry.editing === 0 && entry.stale) {
      entry.stale = false;
      void this.save(path).then(() => this.load(path));
    }
  }

  /** 열린 페이지 경로들. 구독이 다시 이어졌을 때 놓친 변경을 확인하는 데 쓴다. */
  openPaths() {
    return [...this.docs.keys()];
  }

  /** 서버가 알려 온 파일 변경(에이전트가 쓴 것 포함)을 열린 페이지에 반영한다. */
  onExternalChange(paths: string[]) {
    for (const [path, entry] of this.docs) {
      if (!paths.some((p) => under(path, p) || under(p, path))) continue;
      const busy = entry.editing > 0 || (entry.state.status === "ready" && (entry.state.dirty || entry.state.saving));
      if (busy) entry.stale = true;
      else void this.load(path);
    }
  }

  // ── 배치 ──

  getLayout = () => this.layout;

  /** 배치를 서버에서 읽는 데 성공했는지. 읽기가 실패해 기본 배치로 연 화면이 저장된 배치를 덮지 않게 한다. */
  private layoutRead = false;

  async loadLayout() {
    const { layout } = await this.api.getLayout({}).then(
      (result) => {
        this.layoutRead = true;
        return result;
      },
      () => ({ layout: null }),
    );
    if (this.layout) return;
    this.layout = layout ?? DEFAULT_LAYOUT;
    this.emit();
  }

  private update(fn: (layout: LayoutState) => LayoutState) {
    if (!this.layout) return;
    this.layout = fn(this.layout);
    this.emit();
    if (this.layoutTimer) clearTimeout(this.layoutTimer);
    this.layoutTimer = setTimeout(() => this.persistLayout(), LAYOUT_DELAY_MS);
  }

  /**
   * 배치를 서버에 저장할지. 배치 파일은 기기 사이에 하나라 휴대폰(좁은 화면)이 쓰면 데스크톱 탭·분할을 덮는다.
   * 그래서 좁은 화면은 읽기만 하고 그 화면 안에서만 바꾼다.
   */
  persistEnabled = true;

  persistLayout() {
    if (this.layoutTimer) clearTimeout(this.layoutTimer);
    this.layoutTimer = null;
    if (this.layout && this.persistEnabled && this.layoutRead) void this.api.saveLayout({ layout: this.layout }).catch(() => {});
  }

  private updatePane(id: string, fn: (pane: Pane) => Pane) {
    this.update((l) => ({ ...l, panes: l.panes.map((p) => (p.id === id ? fn(p) : p)) }));
  }

  /** 페이지를 칸에 연다(이미 열려 있으면 그 탭으로 간다). 기본은 지금 칸. */
  open(path: string, paneId?: string) {
    this.update((l) => {
      const id = paneId ?? l.activePane;
      const expanded = [...new Set([...l.expanded, ...ancestors(path)])];
      return {
        ...l,
        activePane: id,
        expanded,
        panes: l.panes.map((p) => {
          if (p.id !== id) return p;
          if (p.tabs.includes(path)) return { ...p, active: path };
          const at = p.active ? p.tabs.indexOf(p.active) + 1 : p.tabs.length;
          return { ...p, tabs: [...p.tabs.slice(0, at), path, ...p.tabs.slice(at)], active: path };
        }),
      };
    });
  }

  /** 오른쪽에 새 칸을 열어 path(없으면 지금 탭)를 보여 준다. 칸이 가득하면 오른쪽 칸에 연다. */
  openToSide(fromPane: string, path?: string) {
    const layout = this.layout;
    if (!layout) return;
    const index = layout.panes.findIndex((p) => p.id === fromPane);
    const from = layout.panes[index];
    const target = path ?? from?.active;
    if (!from || !target) return;
    if (layout.panes.length >= MAX_PANES) {
      const right = layout.panes[Math.min(index + 1, layout.panes.length - 1)];
      this.open(target, right.id === from.id ? layout.panes[index - 1].id : right.id);
      return;
    }
    const id = `p${Date.now().toString(36)}`;
    this.update((l) => {
      const panes = [...l.panes];
      const half = from.weight / 2;
      panes[index] = { ...from, weight: half };
      panes.splice(index + 1, 0, { id, tabs: [target], active: target, weight: half });
      return { ...l, panes, activePane: id };
    });
  }

  /** 어느 칸에도 열려 있지 않고 고칠 것도 없는 문서는 메모리에서 뺀다(그림이 든 큰 문서가 쌓이지 않게). */
  private prune() {
    const open = new Set(this.layout?.panes.flatMap((p) => p.tabs) ?? []);
    for (const [path, entry] of this.docs) {
      const busy = entry.editing > 0 || entry.timer !== null || entry.saving !== null || (entry.state.status === "ready" && entry.state.dirty);
      if (!open.has(path) && !busy) this.docs.delete(path);
    }
  }

  close(paneId: string, path: string) {
    queueMicrotask(() => this.prune());
    this.update((l) => {
      const pane = l.panes.find((p) => p.id === paneId);
      if (!pane) return l;
      const index = pane.tabs.indexOf(path);
      const tabs = pane.tabs.filter((t) => t !== path);
      if (tabs.length === 0 && l.panes.length > 1) return this.withoutPane(l, paneId);
      const active = pane.active === path ? (tabs[Math.min(index, tabs.length - 1)] ?? null) : pane.active;
      return { ...l, panes: l.panes.map((p) => (p.id === paneId ? { ...p, tabs, active } : p)) };
    });
  }

  private withoutPane(l: LayoutState, paneId: string): LayoutState {
    const index = l.panes.findIndex((p) => p.id === paneId);
    if (index < 0 || l.panes.length === 1) return l;
    const removed = l.panes[index];
    const panes = l.panes.filter((p) => p.id !== paneId);
    // 닫은 칸의 너비는 이웃 칸이 가져간다.
    const neighbor = Math.max(0, index - 1);
    panes[neighbor] = { ...panes[neighbor], weight: panes[neighbor].weight + removed.weight };
    return { ...l, panes, activePane: l.activePane === paneId ? panes[neighbor].id : l.activePane };
  }

  closePane(paneId: string) {
    this.update((l) => this.withoutPane(l, paneId));
  }

  select(paneId: string, path: string) {
    this.update((l) => ({ ...l, activePane: paneId, panes: l.panes.map((p) => (p.id === paneId ? { ...p, active: path } : p)) }));
  }

  focusPane(paneId: string) {
    if (this.layout?.activePane !== paneId) this.update((l) => ({ ...l, activePane: paneId }));
  }

  setWeights(weights: number[]) {
    this.update((l) => ({ ...l, panes: l.panes.map((p, i) => ({ ...p, weight: weights[i] ?? p.weight })) }));
  }

  setSidebar(patch: Partial<Pick<LayoutState, "sidebarOpen" | "sidebarWidth">>) {
    this.update((l) => ({ ...l, ...patch }));
  }

  toggleFolder(path: string, open?: boolean) {
    this.update((l) => {
      const isOpen = l.expanded.includes(path);
      const next = open ?? !isOpen;
      return { ...l, expanded: next ? [...new Set([...l.expanded, path])] : l.expanded.filter((p) => p !== path) };
    });
  }

  // ── 파일 조작 뒤 정리 ──

  private repath(from: string, to: string) {
    const map = (p: string) => (under(p, from) ? to + p.slice(from.length) : p);
    for (const [path, entry] of [...this.docs]) {
      if (!under(path, from)) continue;
      this.docs.delete(path);
      this.docs.set(map(path), entry);
      this.renamed.delete(map(path));
      this.renamed.set(path, map(path));
    }
    if (this.focusTitle) this.focusTitle = map(this.focusTitle);
    this.update((l) => ({
      ...l,
      expanded: l.expanded.map(map),
      panes: l.panes.map((p) => ({ ...p, tabs: [...new Set(p.tabs.map(map))], active: p.active === null ? null : map(p.active) })),
    }));
  }

  /** 경로를 바꾸는 동안 그 아래 저장을 멈추고, 바뀐 뒤 새 경로로 마저 저장한다. */
  private async relocate(path: string, call: () => Promise<{ path: string }>) {
    this.paused.add(path);
    let next = path;
    try {
      await this.flush(path);
      next = (await call()).path;
      if (next !== path) this.repath(path, next);
    } finally {
      this.paused.delete(path);
      for (const [p, entry] of this.docs) if (under(p, next) && entry.state.status === "ready" && entry.state.dirty) this.schedule(p);
    }
    return next;
  }

  rename(path: string, name: string) {
    return this.relocate(path, () => this.api.rename({ path, name }));
  }

  move(path: string, parent: string) {
    return this.relocate(path, () => this.api.move({ path, parent }));
  }

  /** 사이드바 끌어 놓기: parent 의 index 자리로. 다른 폴더면 옮기면서 열린 탭 경로도 고친다. */
  place(path: string, parent: string, index: number) {
    return this.relocate(path, () => this.api.place({ path, parent, index }));
  }

  async remove(path: string) {
    this.paused.add(path);
    try {
      await this.flush(path);
      await this.api.remove({ path });
    } finally {
      this.paused.delete(path);
    }
    for (const [key, entry] of [...this.docs]) {
      if (!under(key, path)) continue;
      if (entry.timer) clearTimeout(entry.timer);
      this.docs.delete(key);
    }
    this.update((l) => {
      let next: LayoutState = { ...l, expanded: l.expanded.filter((p) => !under(p, path)) };
      for (const pane of l.panes) {
        const tabs = pane.tabs.filter((t) => !under(t, path));
        if (tabs.length === pane.tabs.length) continue;
        if (tabs.length === 0 && next.panes.length > 1) {
          next = this.withoutPane(next, pane.id);
          continue;
        }
        const active = pane.active && under(pane.active, path) ? (tabs[0] ?? null) : pane.active;
        next = { ...next, panes: next.panes.map((p) => (p.id === pane.id ? { ...p, tabs, active } : p)) };
      }
      return next;
    });
  }
}

const StoreContext = createContext<NotesStore | null>(null);

export function NotesProvider({ children }: { children: ReactNode }) {
  const api: Api = {
    read: useRpc(readNote),
    write: useRpc(writeNote),
    rename: useRpc(renameNote),
    move: useRpc(moveNote),
    place: useRpc(placeNote),
    remove: useRpc(deleteNote),
    getLayout: useRpc(getLayout),
    saveLayout: useRpc(saveLayout),
  };
  const ref = useRef<NotesStore | null>(null);
  ref.current ??= new NotesStore(api);
  ref.current.api = api;
  const store = ref.current;
  useEffect(() => {
    store.disposed = false;
    void store.loadLayout();
    // 화면을 떠날 때 미뤄 둔 저장을 마저 한다.
    return () => {
      store.disposed = true;
      void store.flush();
      store.persistLayout();
    };
  }, [store]);
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const store = useContext(StoreContext);
  if (!store) throw new Error("NotesProvider 밖에서 썼습니다");
  return store;
}

export function useLayout() {
  const store = useStore();
  return useSyncExternalStore(store.subscribe, store.getLayout);
}

export function useDoc(path: string) {
  const store = useStore();
  useEffect(() => store.ensure(path), [store, path]);
  return useSyncExternalStore(store.subscribe, () => store.getDoc(path));
}
