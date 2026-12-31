import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { readFile, stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { z } from "zod";
import { EDITOR_ASSETS, EDITOR_ENTRY } from "./server/editor-assets";
import { startEditorServer, type EditorServer } from "./server/editor-server";
import { wantsTools } from "./server/core/assistant";
import { dataPath } from "./server/core/data-path";
import {
  backupPage,
  createEntry,
  hashText,
  listTrash,
  placeEntry,
  restoreTrash,
  listEntries,
  moveEntry,
  pagePath,
  readLayout,
  readPage,
  renameEntry,
  openRoot,
  ROOT,
  saveCopy,
  search,
  stripDataUrls,
  trashEntry,
  watchNotes,
  writeLayout,
  writePage,
  writePageIfUnchanged,
} from "./server/store";
import {
  createNote,
  deleteNote,
  editorApi,
  editorAsset,
  getEditor,
  getLayout,
  layoutState,
  listTrashRpc,
  restoreTrashRpc,
  listNotes,
  moveNote,
  noteChanges,
  PAGE_EXT,
  parentOf,
  placeNote,
  readNote,
  renameNote,
  saveLayout,
  searchNotes,
  titleOf,
  writeNote,
} from "./shared/contracts";

const prompt = () => [
  `사용자의 메모장(Paseo 「메모장」 화면, ${ROOT} 아래 마크다운 파일)을 notes_list·notes_search·notes_read 로 찾아 읽고 notes_write 로 쓰고, notes_move 로 옮기거나 이름을 바꾸고, notes_delete 로 휴지통에 보낼 수 있다.`,
  "사용자가 메모·노트·메모장을 언급하면 이 도구로 찾아 참고한다. 메모를 만들거나 고치거나 옮기거나 지우는 것은 사용자가 요청했을 때만 한다. 메모장 파일을 셸로 직접 옮기거나 지우지 않는다.",
  "쓴 내용은 사용자의 메모장 화면에 바로 보인다.",
].join(" ");

const LIST_LIMIT = 500;
const READ_LIMIT = 200_000;

/** 검색어가 처음 나온 곳 앞뒤 일부. 없으면 앞부분. */
function snippet(text: string, query: string, size = 400) {
  const at = text.toLowerCase().indexOf(query.trim().toLowerCase());
  const start = at < 0 ? 0 : Math.max(0, at - size / 2);
  const part = text.slice(start, start + size);
  return `${start > 0 ? "…" : ""}${part}${start + size < text.length ? "…" : ""}`;
}

const listTool = defineAgentTool({
  name: "notes_list",
  title: "메모 목록",
  description: "메모장의 폴더·페이지 경로를 트리 순서로 돌려준다. 페이지 경로는 notes_read·notes_write 에 그대로 쓴다.",
  input: z.object({ folder: z.string().default("").describe("이 폴더 아래만. 비우면 전체") }),
  async execute({ folder }) {
    const prefix = folder.replace(/^\/+|\/+$/g, "");
    const entries = (await listEntries()).filter((e) => !prefix || e.path === prefix || e.path.startsWith(`${prefix}/`));
    if (entries.length === 0) return { text: "메모가 없습니다." };
    const lines = entries.map((e) => `${"  ".repeat(e.path.split("/").length - 1)}${e.kind === "folder" ? `${titleOf(e.path)}/` : e.path}`);
    // 메모가 아주 많으면 대화가 넘치지 않게 자른다.
    const more = lines.length > LIST_LIMIT ? `\n… 외 ${lines.length - LIST_LIMIT}개. folder 로 좁히거나 notes_search 를 쓰세요.` : "";
    return { text: lines.slice(0, LIST_LIMIT).join("\n") + more };
  },
});

const searchTool = defineAgentTool({
  name: "notes_search",
  title: "메모 찾기",
  description: "페이지 제목·경로·본문에 검색어가 든 메모를 찾는다(대소문자 무시). 각 결과에 경로와 검색어가 나온 부분(없으면 앞부분)을 붙인다.",
  input: z.object({ query: z.string().min(1) }),
  async execute({ query }) {
    const found = await search(query, 10);
    if (found.length === 0) return { text: `「${query}」 이(가) 든 메모가 없습니다.` };
    return { text: found.map((f) => `## ${f.path}\n${snippet(f.text, query)}`).join("\n\n") };
  },
});

const readTool = defineAgentTool({
  name: "notes_read",
  title: "메모 읽기",
  description: "메모 페이지의 마크다운 전문을 돌려준다(붙여 넣은 그림은 [이미지 N KB] 로 줄인다). path 는 notes_list 의 경로(.md 는 빼도 된다).",
  input: z.object({ path: z.string().min(1) }),
  async execute({ path }) {
    try {
      const text = stripDataUrls((await readPage(path)).text);
      if (!text) return { text: "(빈 페이지)" };
      return { text: text.length > READ_LIMIT ? `${text.slice(0, READ_LIMIT)}\n\n… (${text.length - READ_LIMIT}자 생략)` : text };
    } catch {
      return { isError: true, text: `메모를 찾지 못했습니다: ${path}. notes_list 로 경로를 확인하세요.` };
    }
  },
});

let onPageCreated: ((path: string) => void) | null = null;

const writeTool = defineAgentTool({
  name: "notes_write",
  title: "메모 쓰기",
  description: [
    "메모 페이지를 마크다운으로 쓴다. 없으면 만들고 폴더도 만든다.",
    'mode 가 "replace" 면 전체를 바꾸고, "append" 면 끝에 빈 줄을 두고 덧붙인다.',
    "path 예: 업무/회의록.md. replace 로 덮은 이전 내용은 메모장 휴지통(.trash)에 남는다. 사용자가 그 페이지를 고치는 중이면 사용자 화면에 충돌 안내가 뜬다.",
  ].join(" "),
  input: z.object({ path: z.string().min(1), content: z.string(), mode: z.enum(["replace", "append"]).default("replace") }),
  async execute({ path, content, mode }) {
    const target = pagePath(path);
    let text = content;
    if (mode === "append") {
      // 파일이 없을 때만 빈 페이지로 본다. 다른 읽기 실패에 덮어쓰지 않는다.
      const prev = await readPage(target).then(
        (p) => p.text,
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return "";
          throw error;
        },
      );
      text = prev.trim() ? `${prev.replace(/\s+$/, "")}\n\n${content}` : content;
    } else await backupPage(target);
    await writePage(target, text);
    // 같은 경로를 최근에 옮기거나 지웠으면 편집기 서버가 그 기록으로 저장을 돌리거나 막지 않게 알린다.
    onPageCreated?.(target);
    return { text: `저장했습니다: ${target}` };
  },
});

export default function contribute(server: PluginServerContext) {
  openRoot(dataPath(server, "notes/notes"));
  server.handle(listNotes, async () => ({ root: ROOT, entries: await listEntries() }));
  server.handle(readNote, ({ path }) => readPage(path));
  server.handle(writeNote, async ({ path, text, base, baseHash }) => {
    const result = await writePageIfUnchanged(path, text, baseHash !== undefined ? { quick: baseHash } : { text: base ?? null });
    if (result.ok) return {};
    return { conflict: { copyPath: await saveCopy(path, text), current: result.current } };
  });
  // 데스크톱 편집기 서버는 처음 쓸 때 띄운다.
  let editorServer: Promise<EditorServer> | null = null;
  const editor = () => (editorServer ??= startEditorServer());
  const tellEditor = (fn: (e: EditorServer) => void) => void editorServer?.then(fn, () => {});
  onPageCreated = (path) => tellEditor((e) => e.created(path));
  // 옮기기·지우기는 열린 편집기 탭이 따라가야 하므로 tellEditor 를 쓰는 여기서 만든다.
  const moveTool = defineAgentTool({
    name: "notes_move",
    title: "메모 옮기기·이름 바꾸기",
    description:
      "메모 페이지나 폴더를 다른 폴더로 옮기거나(parent) 이름을 바꾼다(name, 확장자 없이). 둘 다 주면 옮긴 뒤 이름을 바꾼다. 열린 탭은 새 경로를 따라간다. 사용자가 요청했을 때만 쓴다.",
    input: z.object({
      path: z.string().min(1).describe("notes_list 의 경로"),
      parent: z.string().optional().describe("옮길 폴더. 빈 문자열이면 맨 위"),
      name: z.string().min(1).optional(),
    }),
    async execute({ path, parent, name }) {
      if (parent === undefined && name === undefined) return { isError: true, text: "parent 나 name 중 하나는 주세요." };
      let next = path;
      if (parent !== undefined) next = await moveEntry(next, parent);
      if (name !== undefined) next = await renameEntry(next, name);
      if (next !== path) tellEditor((e) => (e.created(next), e.moved(path, next)));
      return { text: `옮겼습니다: ${path} → ${next}` };
    },
  });
  const deleteTool = defineAgentTool({
    name: "notes_delete",
    title: "메모 지우기",
    description: "메모 페이지나 폴더를 메모장 휴지통(.trash)으로 옮긴다. 사용자가 메모장 화면 휴지통에서 되살릴 수 있다. 사용자가 요청했을 때만 쓴다.",
    input: z.object({ path: z.string().min(1).describe("notes_list 의 경로") }),
    async execute({ path }) {
      await trashEntry(path);
      tellEditor((e) => e.removed(path));
      return { text: `휴지통으로 옮겼습니다: ${path}` };
    },
  });

  server.handle(getEditor, async () => {
    const e = await editor();
    return { url: e.url, token: e.token, entry: EDITOR_ENTRY, assets: Object.keys(EDITOR_ASSETS) };
  });
  server.handle(editorAsset, ({ name }) => {
    const asset = EDITOR_ASSETS[name];
    if (!asset) throw new Error(`편집기 파일이 없습니다: ${name}`);
    return { body: asset.body };
  });
  server.handle(editorApi, async ({ method, url, body }) => {
    if (!url.startsWith("/api/")) throw new Error("편집기 API 주소가 아닙니다");
    const result = await (await editor()).api(method, url, body);
    return { status: result.status, body: result.body };
  });

  server.handle(createNote, async ({ parent, kind, name }) => {
    const path = await createEntry(parent, kind, name);
    tellEditor((e) => e.created(path));
    return { path };
  });
  server.handle(renameNote, async ({ path, name }) => {
    const next = await renameEntry(path, name);
    tellEditor((e) => (e.created(next), e.moved(path, next)));
    return { path: next };
  });
  server.handle(moveNote, async ({ path, parent }) => {
    const next = await moveEntry(path, parent);
    tellEditor((e) => (e.created(next), e.moved(path, next)));
    return { path: next };
  });
  server.handle(placeNote, async ({ path, parent, index }) => {
    const next = await placeEntry(path, parent, index);
    if (next !== path) tellEditor((e) => (e.created(next), e.moved(path, next)));
    return { path: next };
  });
  server.handle(deleteNote, async ({ path }) => {
    await trashEntry(path);
    tellEditor((e) => e.removed(path));
    return {};
  });
  server.handle(listTrashRpc, async () => ({ items: await listTrash() }));
  server.handle(restoreTrashRpc, async ({ name }) => {
    const path = await restoreTrash(name);
    tellEditor((e) => e.created(path));
    return { path };
  });
  server.handle(getLayout, async () => {
    const parsed = layoutState.safeParse(await readLayout());
    return { layout: parsed.success ? parsed.data : null };
  });
  server.handle(saveLayout, async ({ layout }) => {
    await writeLayout(layout);
    return {};
  });
  server.handle(searchNotes, async ({ query }) => ({
    items: (await search(query)).map((f) => ({
      id: f.path,
      identifier: f.path,
      title: titleOf(f.path),
      subtitle: parentOf(f.path) || undefined,
      url: pathToFileURL(join(ROOT, f.path)).href,
      text: `메모 「${titleOf(f.path)}」 (${join(ROOT, f.path)})\n\n${f.text}`,
      resourceType: "note",
    })),
  }));

  // 구독마다 감시자를 따로 두지 않고 하나를 나눠 쓴다.
  type Change = { paths: string[]; structural: boolean; hashes: Record<string, string> };
  const listeners = new Set<(change: Change) => void>();
  /** 있는 페이지·폴더. 바뀐 경로가 생기거나 없어졌을 때만 사이드바를 다시 읽게 한다(저장마다 트리 전체를 걷지 않게). */
  let known: Set<string> | null = null;
  const stopWatch = watchNotes((paths) => {
    void (async () => {
      // 처음 만드는 목록은 이미 이번 변경을 담고 있어 견줄 수 없으므로 구조 변경으로 본다.
      const fresh = !known;
      const set = (known ??= new Set((await listEntries()).map((e) => e.path)));
      let structural = fresh;
      let folderChanged = false;
      const hashes: Record<string, string> = {};
      for (const p of paths) {
        const page = p.endsWith(PAGE_EXT);
        const text = page ? await readFile(join(ROOT, p), "utf8").catch(() => null) : null;
        const exists = text !== null || (await stat(join(ROOT, p)).then(() => true, () => false));
        if (exists !== set.has(p)) {
          structural = true;
          if (!page) folderChanged = true;
          if (exists) set.add(p);
          else for (const k of [...set]) if (k === p || k.startsWith(`${p}/`)) set.delete(k);
        }
        if (page) hashes[p] = hashText(text);
      }
      // 폴더째 생기거나 옮겨지면 안쪽 목록을 모르니 다음에 새로 센다.
      if (folderChanged) known = null;
      const change = { paths, structural, hashes };
      for (const listener of listeners) listener(change);
    })().catch((error: unknown) => console.error("[notes] 변경 알림 실패", error));
  });
  server.handle(noteChanges, async (_input, { push, signal }) => {
    const listener = (change: Change) => void push(change).catch(() => {});
    listeners.add(listener);
    // 핸들러가 끝나면 구독이 닫히므로 구독자가 떠날 때까지 기다린다.
    if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    listeners.delete(listener);
  });

  server.addHook("agent.open.before", async ({ request }) => {
    if (!wantsTools(request)) return undefined;
    return {
      ...request,
      tools: [...request.tools, listTool, searchTool, readTool, writeTool, moveTool, deleteTool],
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), prompt()],
    };
  });
  return () => {
    stopWatch();
    listeners.clear();
    tellEditor((e) => e.close());
  };
}
