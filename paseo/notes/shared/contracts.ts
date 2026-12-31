import { defineAttachmentSource, defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/*
 * 메모장 데이터는 서버의 메모 폴더(`notes/notes`) 아래 마크다운 파일이다. 폴더는 디렉터리, 페이지는 `.md` 파일이다.
 * 경로는 그 폴더 기준 상대 경로(`업무/회의록.md`)로 주고받는다. 루트는 빈 문자열이다.
 */

export const PAGE_EXT = ".md";

export const noteEntry = z.object({
  path: z.string(),
  kind: z.enum(["folder", "page"]),
});
export type NoteEntry = z.infer<typeof noteEntry>;

export const listNotes = defineRpc({
  name: "notes.list",
  input: z.object({}),
  /** root 는 메모장 폴더의 절대 경로. entries 는 폴더 먼저, 이름 순. */
  output: z.object({ root: z.string(), entries: z.array(noteEntry) }),
});

export const readNote = defineRpc({
  name: "notes.read",
  input: z.object({ path: z.string() }),
  output: z.object({ text: z.string() }),
});

export const writeNote = defineRpc({
  name: "notes.write",
  /**
   * base 는 쓰는 쪽이 마지막으로 읽은 원문(없던 파일이면 null). 주면 지금 파일과 같을 때만 쓰고,
   * 다르면(세션·다른 칸이 그사이 썼으면) 덮지 않고 이 내용을 사본으로 남긴 뒤 지금 원문을 돌려준다.
   */
  input: z.object({
    path: z.string(),
    text: z.string(),
    /** 쓰는 쪽이 마지막으로 읽은 원문. baseHash 를 주면 쓰지 않아도 된다. */
    base: z.string().nullable().optional(),
    /** base 대신 quickHash(base). 휴대폰 앱이 큰 원문(그림이 든 페이지)을 두 번 보내지 않게 쓴다. */
    baseHash: z.string().optional(),
  }),
  output: z.object({ conflict: z.object({ copyPath: z.string(), current: z.string().nullable() }).optional() }),
});

export const createNote = defineRpc({
  name: "notes.create",
  /** parent 폴더 안에 name 으로 만든다. 이름이 겹치면 뒤에 번호를 붙인다. */
  input: z.object({ parent: z.string(), kind: z.enum(["folder", "page"]), name: z.string() }),
  output: z.object({ path: z.string() }),
});

export const renameNote = defineRpc({
  name: "notes.rename",
  /** name 은 확장자 없는 새 이름. */
  input: z.object({ path: z.string(), name: z.string() }),
  output: z.object({ path: z.string() }),
});

export const moveNote = defineRpc({
  name: "notes.move",
  input: z.object({ path: z.string(), parent: z.string() }),
  output: z.object({ path: z.string() }),
});

/** 사이드바에서 끌어 놓기: parent 폴더의 index 자리에 놓는다(다른 폴더면 옮긴다). index 는 끈 항목을 뺀 형제 목록 기준. */
export const placeNote = defineRpc({
  name: "notes.place",
  input: z.object({ path: z.string(), parent: z.string(), index: z.number().int().min(0) }),
  output: z.object({ path: z.string() }),
});

export const deleteNote = defineRpc({
  name: "notes.delete",
  /** 지우지 않고 `<메모 폴더>/.trash/` 로 옮긴다. */
  input: z.object({ path: z.string() }),
  output: z.object({}),
});

/** 데스크톱 편집기(로컬 HTTP 서버) 주소와 API 토큰. 처음 한 번 만들어 `<메모 폴더>/.editor.json` 에 두고 다시 쓴다. */
export const getEditor = defineRpc({
  name: "notes.editor",
  input: z.object({}),
  output: z.object({
    url: z.string(),
    token: z.string(),
    /** 원격 화면이 srcdoc 편집기를 만들 때 쓰는 진입 파일과 전체 파일 이름(shared/editor-page.ts). */
    entry: z.object({ js: z.string().optional(), css: z.string().optional() }),
    assets: z.array(z.string()),
  }),
});

/** 편집기 서버에 닿지 않는 화면(원격 데몬)의 편집기가 편집기 파일 하나를 받는다. */
export const editorAsset = defineRpc({
  name: "notes.editor.asset",
  input: z.object({ name: z.string() }),
  output: z.object({ body: z.string() }),
});

/** 편집기 서버에 닿지 않는 화면의 편집기가 /api 요청을 대신 보낸다. 응답은 HTTP 와 같은 상태·본문이다. */
export const editorApi = defineRpc({
  name: "notes.editor.api",
  input: z.object({ method: z.string(), url: z.string(), body: z.string().optional() }),
  output: z.object({ status: z.number(), body: z.string() }),
});

export const trashItem = z.object({
  name: z.string(),
  original: z.string(),
  kind: z.enum(["page", "folder"]),
  /** deleted: 사용자가 지운 것, backup: 세션이 통째로 바꾸기 전 내용. */
  reason: z.enum(["deleted", "backup"]),
  at: z.string(),
});
export type TrashItem = z.infer<typeof trashItem>;

export const listTrashRpc = defineRpc({
  name: "notes.trash.list",
  input: z.object({}),
  output: z.object({ items: z.array(trashItem) }),
});

export const restoreTrashRpc = defineRpc({
  name: "notes.trash.restore",
  input: z.object({ name: z.string() }),
  output: z.object({ path: z.string() }),
});

/** 메모장 화면 배치(탭·분할·사이드바). 껐다 켜도 이어 보도록 서버에 둔다. */
export const pane = z.object({
  id: z.string(),
  tabs: z.array(z.string()),
  active: z.string().nullable(),
  /** 분할 칸 너비 비율. */
  weight: z.number().positive().default(1),
});
export type Pane = z.infer<typeof pane>;

export const layoutState = z.object({
  panes: z.array(pane).min(1),
  activePane: z.string(),
  sidebarOpen: z.boolean(),
  sidebarWidth: z.number(),
  /** 펼친 폴더 경로. */
  expanded: z.array(z.string()),
});
export type LayoutState = z.infer<typeof layoutState>;

export const getLayout = defineRpc({
  name: "notes.layout.get",
  input: z.object({}),
  output: z.object({ layout: layoutState.nullable() }),
});

export const saveLayout = defineRpc({
  name: "notes.layout.save",
  input: z.object({ layout: layoutState }),
  output: z.object({}),
});

/**
 * 메모장 폴더 아래 파일이 바뀌면(에이전트가 쓴 것 포함) 바뀐 상대 경로를 보낸다.
 * structural 은 페이지·폴더가 생기거나 없어졌는지(사이드바를 다시 읽어야 하는지), hashes 는 바뀐 페이지의 지금 원문 해시(없어졌으면 "").
 */
export const noteChanges = defineSubscription({
  name: "notes.changes",
  /** attempt 는 화면이 다시 구독할 때 바꾸는 값(서버는 쓰지 않는다). */
  input: z.object({ attempt: z.number().optional() }),
  event: z.object({ paths: z.array(z.string()), structural: z.boolean(), hashes: z.record(z.string(), z.string()) }),
});

export const searchNotes = defineRpc({
  name: "notes.search",
  input: z.object({ query: z.string() }),
  output: z.object({
    items: z.array(
      z.object({
        id: z.string(),
        identifier: z.string(),
        title: z.string(),
        subtitle: z.string().optional(),
        url: z.string().url(),
        text: z.string(),
        resourceType: z.string(),
      }),
    ),
  }),
});

export const noteSource = defineAttachmentSource({
  id: "notes",
  title: "메모",
  icon: "NotebookPen",
  pickerTitle: "메모 첨부",
  searchPlaceholder: "페이지 제목이나 내용으로 찾기",
  search: searchNotes,
});

/** `업무/회의록.md` → `회의록`. */
export function titleOf(path: string) {
  const base = path.split("/").pop() ?? path;
  return base.endsWith(PAGE_EXT) ? base.slice(0, -PAGE_EXT.length) : base;
}

/** `업무/회의록.md` → `업무`. 루트면 빈 문자열. */
export function parentOf(path: string) {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}
