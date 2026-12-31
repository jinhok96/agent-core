import { createHash } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { PAGE_EXT, parentOf, titleOf, type LayoutState, type NoteEntry } from "../shared/contracts";
import { quickHash } from "../shared/hash";
import { rename, WINDOWS } from "./core/system";

/** 메모장 폴더. 진입점이 맨 먼저 openRoot 로 정한다. */
export let ROOT = "";
let TRASH = "";
let LAYOUT = "";
let ORDER = "";
let TRASH_INDEX = "";
export function openRoot(dir: string) {
  ROOT = dir;
  TRASH = join(dir, ".trash");
  LAYOUT = join(dir, ".layout.json");
  ORDER = join(dir, ".order.json");
  TRASH_INDEX = join(TRASH, ".index.json");
}
const UNTITLED = "제목 없음";

/** Windows 가 다른 파일로 읽는 이름. `a:b.md` 는 a 파일의 숨은 스트림에, `nul.md` 는 장치에 쓰여 내용이 사라진다. */
const NOT_WINDOWS_NAME = /[<>:"|?*]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** 상대 경로를 검사해 정규화한다. 숨김(.)·상위(..) 경로는 받지 않는다. 루트는 빈 문자열. */
export function clean(path: string) {
  const parts = path.split(WINDOWS ? /[\\/]/ : "/").filter((p) => p !== "");
  for (const p of parts) if (p.startsWith(".") || (WINDOWS && NOT_WINDOWS_NAME.test(p))) throw new Error(`잘못된 경로입니다: ${path}`);
  return parts.join("/");
}

function abs(path: string) {
  return join(ROOT, clean(path));
}

/** 파일 이름으로 쓸 수 없는 글자를 뺀다. */
function cleanName(name: string) {
  const cleaned = name.replace(WINDOWS ? /[/\\:\n\r\t<>"|?*]/g : /[/\\:\n\r\t]/g, " ").replace(/^\.+/, "").trim().slice(0, 120);
  return (WINDOWS ? cleaned.replace(/[. ]+$/, "") : cleaned) || UNTITLED;
}

async function exists(path: string) {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/** 페이지 경로는 `.md` 로 끝나야 한다. 에이전트가 확장자를 빼고 줘도 받는다. */
export function pagePath(path: string) {
  const p = clean(path);
  if (!p) throw new Error("페이지 경로가 비었습니다");
  return p.endsWith(PAGE_EXT) ? p : p + PAGE_EXT;
}

// ── 순서 ──
// 사이드바에서 끌어 정한 순서. `.order.json` 에 폴더 경로(루트는 "")마다 이름 목록으로 둔다. 목록에 없는 항목은 그 뒤에 폴더 먼저, 이름 순.

type Order = Record<string, string[]>;

/** 없는 파일·깨진 JSON 만 빈 값으로 본다. 다른 읽기 오류(EMFILE·EACCES)까지 빈 값으로 보면 곧이은 쓰기가 파일 전체를 지운다. */
async function readJsonOr<T>(file: string, empty: T): Promise<T> {
  const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (text === null) return empty;
  try {
    return JSON.parse(text) as T;
  } catch {
    return empty;
  }
}

function readOrder(): Promise<Order> {
  return readJsonOr<Order>(ORDER, {});
}

/** 순서 파일을 고친다. 여러 조작이 겹쳐도 서로 덮지 않게 차례로 한다. */
function editOrder(fn: (order: Order) => void) {
  return serial(ORDER, async () => {
    const order = await readOrder();
    fn(order);
    await atomicWrite(ORDER, JSON.stringify(order, null, 2));
  });
}

/** dir 바로 아래 항목을 사이드바 순서로. */
async function children(dir: string, order: Order) {
  const items = (await readdir(abs(dir), { withFileTypes: true }).catch(() => []))
    .filter((item) => !item.name.startsWith(".") && !(WINDOWS && NOT_WINDOWS_NAME.test(item.name)) && (item.isDirectory() || (item.isFile() && item.name.endsWith(PAGE_EXT))))
    .map((item) => ({ name: item.name, folder: item.isDirectory() }));
  const rank = new Map((order[dir] ?? []).map((name, i) => [name, i]));
  return items.sort((a, b) => {
    const ra = rank.get(a.name) ?? Infinity;
    const rb = rank.get(b.name) ?? Infinity;
    if (ra !== rb) return ra - rb;
    if (a.folder !== b.folder) return a.folder ? -1 : 1;
    return a.name.localeCompare(b.name, "ko", { numeric: true });
  });
}

export async function listEntries(): Promise<NoteEntry[]> {
  await mkdir(ROOT, { recursive: true });
  const order = await readOrder();
  const out: NoteEntry[] = [];
  const walk = async (dir: string) => {
    for (const item of await children(dir, order)) {
      const path = posix.join(dir, item.name);
      out.push({ path, kind: item.folder ? "folder" : "page" });
      if (item.folder) await walk(path);
    }
  };
  await walk("");
  return out;
}

/** path 를 parent 폴더의 index 자리에 놓는다(다른 폴더면 옮긴 뒤). index 는 path 를 뺀 형제 목록 기준. 새 경로를 돌려준다. */
export async function placeEntry(path: string, parent: string, index: number) {
  const moved = await moveEntry(path, parent);
  const dir = clean(parent);
  const base = moved.split("/").pop()!;
  const siblings = (await children(dir, await readOrder())).map((c) => c.name).filter((name) => name !== base);
  siblings.splice(Math.max(0, Math.min(index, siblings.length)), 0, base);
  await editOrder((order) => {
    order[dir] = siblings;
  });
  return moved;
}

/** 이름 바꾸기·옮기기·지우기를 순서 파일에 반영한다. to 가 null 이면 지운 것. */
async function reorderAfter(from: string, to: string | null) {
  await editOrder((order) => {
    const fromBase = from.split("/").pop()!;
    const list = order[parentOf(from)];
    if (list) {
      const i = list.indexOf(fromBase);
      if (i >= 0) {
        // 같은 폴더 안 이름 바꾸기면 자리를 지키고, 다른 폴더로 갔거나 지웠으면 뺀다.
        if (to && parentOf(to) === parentOf(from)) list[i] = to.split("/").pop()!;
        else list.splice(i, 1);
      }
    }
    // 폴더였다면 그 안 폴더들의 순서 목록도 새 경로로 옮기거나 지운다.
    for (const key of Object.keys(order)) {
      if (key !== from && !key.startsWith(`${from}/`)) continue;
      const list2 = order[key];
      delete order[key];
      if (to) order[to + key.slice(from.length)] = list2;
    }
  });
}

export async function readPage(path: string) {
  return { text: await readFile(abs(pagePath(path)), "utf8") };
}

/** 임시 파일에 쓴 뒤 바꿔 끼워, 쓰는 도중에 꺼져도 반쯤 쓴 파일이 남지 않게 한다. */
async function atomicWrite(file: string, text: string) {
  const dir = join(file, "..");
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`);
  await writeFile(tmp, text, "utf8");
  await rename(tmp, file);
}

/** 같은 파일의 읽고-비교하고-쓰기가 서로 끼어들지 않게 경로마다 차례로 한다. */
const queues = new Map<string, Promise<unknown>>();
function serial<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(file) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const settled = next.catch(() => {});
  queues.set(file, settled);
  void settled.then(() => {
    if (queues.get(file) === settled) queues.delete(file);
  });
  return next;
}

export async function writePage(path: string, text: string) {
  const file = abs(pagePath(path));
  await serial(file, () => atomicWrite(file, text));
}

/** 원문의 해시. 편집기와 서버가 원문 전체 대신 이것으로 「그사이 바뀌었는지」 를 비교한다. 없는 파일은 빈 문자열. */
export function hashText(text: string | null) {
  return text === null ? "" : createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * base(쓰는 쪽이 마지막으로 읽은 원문, 또는 그 해시)가 지금 파일과 같을 때만 쓴다. 다르면 쓰지 않고 지금 원문을 돌려준다.
 * 파일이 없으면 지금 원문은 null 이다. 세션·다른 칸이 그사이 쓴 내용을 조용히 덮지 않기 위해 쓴다.
 */
export async function writePageIfUnchanged(path: string, text: string, base: { text: string | null } | { hash: string } | { quick: string }) {
  const file = abs(pagePath(path));
  return serial(file, async () => {
    const current = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    const same = "hash" in base ? hashText(current) === base.hash : "quick" in base ? quickHash(current) === base.quick : current === base.text;
    if (!same) return { ok: false as const, current };
    await atomicWrite(file, text);
    return { ok: true as const };
  });
}

/** 충돌한 쪽 내용을 같은 폴더의 `제목 (사본 2026-11-30 14.05).md` 로 남긴다. */
export async function saveCopy(path: string, text: string) {
  const page = pagePath(path);
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}`;
  const copy = await freePath(parentOf(page), cleanName(`${titleOf(page)} (사본 ${stamp})`), PAGE_EXT);
  await writePage(copy, text);
  return copy;
}

/** 같은 이름이 있으면 `이름 2`, `이름 3` … 으로 비켜 간다. */
async function freePath(parent: string, name: string, ext: string) {
  for (let n = 1; ; n++) {
    const candidate = posix.join(parent, `${n === 1 ? name : `${name} ${n}`}${ext}`);
    if (!(await exists(abs(candidate)))) return candidate;
  }
}

export async function createEntry(parent: string, kind: "folder" | "page", name: string) {
  const dir = clean(parent);
  const path = await freePath(dir, cleanName(name), kind === "page" ? PAGE_EXT : "");
  if (kind === "folder") await mkdir(abs(path), { recursive: true });
  else await atomicWrite(abs(path), "");
  return path;
}

export async function renameEntry(path: string, name: string) {
  const from = clean(path);
  if (!from) throw new Error("루트는 이름을 바꿀 수 없습니다");
  const ext = from.endsWith(PAGE_EXT) ? PAGE_EXT : "";
  const to = posix.join(parentOf(from), cleanName(name) + ext);
  if (to === from) return from;
  // 대소문자만 바꾸는 경우 macOS 에서는 같은 파일로 보이므로, 같은 파일(inode)일 때만 겹침 검사를 건너뛴다.
  // Windows 의 파일 번호는 number 로 읽으면 뒷자리가 잘려 다른 파일과 같아질 수 있다.
  const target = await stat(abs(to), { bigint: true }).catch(() => null);
  if (target && target.ino !== (await stat(abs(from), { bigint: true })).ino) throw new Error("같은 이름이 이미 있습니다");
  await rename(abs(from), abs(to));
  await reorderAfter(from, to);
  return to;
}

export async function moveEntry(path: string, parent: string) {
  const from = clean(path);
  const dir = clean(parent);
  if (!from) throw new Error("루트는 옮길 수 없습니다");
  if (dir === from || dir.startsWith(`${from}/`)) throw new Error("폴더를 자기 안으로 옮길 수 없습니다");
  if (parentOf(from) === dir) return from;
  const base = from.split("/").pop()!;
  const to = posix.join(dir, base);
  if (await exists(abs(to))) throw new Error(`「${titleOf(base)}」 이(가) 그 폴더에 이미 있습니다`);
  await mkdir(abs(dir), { recursive: true });
  await rename(abs(from), abs(to));
  await reorderAfter(from, to);
  return to;
}

// ── 휴지통 ──
// `.trash/<시각>-<이름>` 에 옮기고, 원래 경로는 `.trash/.index.json` 에 적어 되살릴 때 쓴다.

export type TrashItem = {
  name: string;
  original: string;
  kind: "page" | "folder";
  reason: "deleted" | "backup";
  at: string;
  /** 지울 때의 사이드바 자리(부모 순서 목록 안 위치)와, 폴더였다면 그 안 순서 목록(폴더 기준 상대 경로). 되살릴 때 되돌린다. */
  order?: { index: number; lists: Record<string, string[]> };
};

function readTrashIndex(): Promise<TrashItem[]> {
  return readJsonOr<TrashItem[]>(TRASH_INDEX, []);
}

/** 휴지통 기록 읽기-수정-쓰기는 한 줄로 세운다(백업·삭제가 겹치면 먼저 쓴 기록이 사라지지 않게). */
function editTrashIndex(fn: (items: TrashItem[]) => TrashItem[]) {
  return serial(TRASH_INDEX, async () => atomicWrite(TRASH_INDEX, JSON.stringify(fn(await readTrashIndex()), null, 2)));
}

async function addTrashRecord(item: TrashItem) {
  await editTrashIndex((items) => [...items, item]);
}

function trashName(path: string) {
  return `${new Date().toISOString().replace(/[:.]/g, "-")}-${path.split("/").pop()}`;
}

/** 세션이 페이지를 통째로 바꾸기 전 원래 내용을 휴지통에 남긴다(잘못 덮어도 되살릴 수 있게). */
export async function backupPage(path: string) {
  const page = pagePath(path);
  const text = await readFile(abs(page), "utf8").catch(() => null);
  if (!text?.trim()) return;
  await mkdir(TRASH, { recursive: true });
  const name = trashName(page);
  await writeFile(join(TRASH, name), text, "utf8");
  await addTrashRecord({ name, original: page, kind: "page", reason: "backup", at: new Date().toISOString() });
}

export async function trashEntry(path: string) {
  const from = clean(path);
  if (!from) throw new Error("루트는 지울 수 없습니다");
  await mkdir(TRASH, { recursive: true });
  const kind = (await stat(abs(from))).isDirectory() ? "folder" : "page";
  const name = trashName(from);
  const saved = await readOrder();
  const lists: Record<string, string[]> = {};
  for (const key of Object.keys(saved)) if (key === from || key.startsWith(`${from}/`)) lists[key.slice(from.length)] = saved[key];
  const order = { index: saved[parentOf(from)]?.indexOf(from.split("/").pop()!) ?? -1, lists };
  await rename(abs(from), join(TRASH, name));
  await reorderAfter(from, null);
  await addTrashRecord({ name, original: from, kind, reason: "deleted", at: new Date().toISOString(), order });
}

/** 휴지통 목록(최근 것 먼저). 기록이 없는 옛 항목은 맨 위 경로에 되살린다. */
export async function listTrash(): Promise<TrashItem[]> {
  const names = new Set((await readdir(TRASH).catch(() => [] as string[])).filter((n) => !n.startsWith(".")));
  const records = (await readTrashIndex()).filter((r) => names.has(r.name));
  const known = new Set(records.map((r) => r.name));
  for (const name of names) {
    if (known.has(name)) continue;
    const original = name.replace(/^\d{4}-\d\d-\d\dT[\d-]+Z-/, "");
    records.push({ name, original, kind: original.endsWith(PAGE_EXT) ? "page" : "folder", reason: "deleted", at: "" });
  }
  return records.sort((a, b) => b.at.localeCompare(a.at));
}

/** 휴지통 항목을 원래 폴더로 되살린다. 같은 이름이 있으면 `이름 2` 로 비켜 간다. 되살린 경로를 돌려준다. */
export async function restoreTrash(name: string) {
  if (name.includes("/") || name.startsWith(".")) throw new Error("잘못된 항목입니다");
  const item = (await listTrash()).find((r) => r.name === name);
  if (!item) throw new Error("휴지통에 없는 항목입니다");
  const original = clean(item.original);
  const ext = item.kind === "page" ? PAGE_EXT : "";
  const parent = parentOf(original);
  await mkdir(abs(parent), { recursive: true });
  const target = await freePath(parent, titleOf(original), ext);
  await rename(join(TRASH, name), abs(target));
  // 지울 때의 자리와 폴더 안 순서를 되돌린다(같은 이름이 생겨 `이름 2` 로 비켜 갔으면 그 이름으로).
  const saved = item.order;
  if (saved) {
    await editOrder((order) => {
      const list = order[parent];
      if (list && saved.index >= 0) list.splice(Math.min(saved.index, list.length), 0, target.split("/").pop()!);
      for (const [suffix, names] of Object.entries(saved.lists)) order[target + suffix] = names;
    });
  }
  await editTrashIndex((items) => items.filter((r) => r.name !== name));
  return target;
}

export async function readLayout(): Promise<unknown> {
  try {
    return JSON.parse(await readFile(LAYOUT, "utf8"));
  } catch {
    return null;
  }
}

export async function writeLayout(layout: LayoutState) {
  await atomicWrite(LAYOUT, JSON.stringify(layout, null, 2));
}

const DATA_URL = /data:[\w/+.-]+;base64,[A-Za-z0-9+/=]+/g;

/** 그림 data URL(base64)을 `[이미지 N KB]` 로 줄인다. 검색·세션에 넘길 때 쓸모없이 큰 글자를 빼기 위해 쓴다. */
export function stripDataUrls(text: string) {
  return text.replace(DATA_URL, (m) => `[이미지 ${Math.round((m.length * 3) / 4 / 1024)} KB]`);
}

/** 검색용 소문자 본문. 파일이 바뀌지 않았으면(mtime 같음) 다시 읽지 않는다. */
const searchCache = new Map<string, { mtimeMs: number; lower: string }>();

/** 제목·본문으로 페이지를 찾는다. 제목이 맞으면 앞에 둔다. 빈 검색어는 최근에 고친 순. text 는 그림을 줄인 본문. */
export async function search(query: string, limit = 20) {
  const pages = (await listEntries()).filter((e) => e.kind === "page");
  const q = query.trim().toLowerCase();
  const scored: { path: string; score: number; mtimeMs: number }[] = [];
  const alive = new Set<string>();
  for (const page of pages) {
    alive.add(page.path);
    const info = await stat(abs(page.path)).catch(() => null);
    if (!info) continue;
    const title = titleOf(page.path).toLowerCase();
    let score = !q ? 1 : title.includes(q) ? 3 : page.path.toLowerCase().includes(q) ? 2 : 0;
    if (score === 0) {
      let cached = searchCache.get(page.path);
      if (cached?.mtimeMs !== info.mtimeMs) {
        const text = await readFile(abs(page.path), "utf8").catch(() => "");
        cached = { mtimeMs: info.mtimeMs, lower: stripDataUrls(text).toLowerCase() };
        searchCache.set(page.path, cached);
      }
      if (cached.lower.includes(q)) score = 1;
    }
    if (score > 0) scored.push({ path: page.path, score, mtimeMs: info.mtimeMs });
  }
  for (const key of searchCache.keys()) if (!alive.has(key)) searchCache.delete(key);
  scored.sort((a, b) => b.score - a.score || b.mtimeMs - a.mtimeMs);
  // 본문은 돌려줄 것만 읽는다.
  return Promise.all(
    scored.slice(0, limit).map(async (s) => ({ path: s.path, text: stripDataUrls(await readFile(abs(s.path), "utf8").catch(() => "")) })),
  );
}

/** 메모장 폴더 변경을 묶어서 알린다. 숨김 파일(임시 파일·휴지통·배치)은 뺀다. */
export function watchNotes(onChange: (paths: string[]) => void) {
  let watcher: FSWatcher | null = null;
  let pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  const flush = () => {
    timer = null;
    const paths = [...pending];
    pending = new Set();
    if (paths.length > 0) onChange(paths);
  };
  void mkdir(ROOT, { recursive: true }).then(() => {
    if (closed) return;
    try {
      watcher = watch(ROOT, { recursive: true }, (_event, filename) => {
        if (!filename) return;
        const rel = filename.toString().split(/[\\/]/).join("/");
        if (rel.split("/").some((part) => part.startsWith("."))) return;
        pending.add(rel);
        timer ??= setTimeout(flush, 150);
      });
      // 메모장 폴더가 지워지는 등 감시가 깨져도 플러그인 프로세스가 죽지 않게 한다.
      watcher.on("error", (error) => console.error("[notes] 폴더 감시 오류", error));
    } catch (error) {
      // 감시를 시작하지 못하면(예: inotify 한도) 바깥 변경 반영만 못 하고 나머지는 동작한다.
      console.error("[notes] 폴더 감시를 시작하지 못했습니다", error);
    }
  });
  return () => {
    closed = true;
    watcher?.close();
    if (timer) clearTimeout(timer);
  };
}
