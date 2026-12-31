import { commandsCtx, editorViewCtx, remarkStringifyOptionsCtx, type CommandManager } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { toggleLinkCommand } from "@milkdown/kit/component/link-tooltip";
import {
  blockquoteSchema,
  bulletListSchema,
  createCodeBlockCommand,
  liftListItemCommand,
  listItemSchema,
  orderedListSchema,
  toggleInlineCodeCommand,
  emphasisSchema,
  inlineCodeSchema,
  strongSchema,
  turnIntoTextCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInHeadingCommand,
  wrapInOrderedListCommand,
} from "@milkdown/kit/preset/commonmark";
import { strikethroughSchema } from "@milkdown/kit/preset/gfm";
import { toggleStrikethroughCommand } from "@milkdown/kit/preset/gfm";
import { lift, toggleMark } from "@milkdown/kit/prose/commands";
import { InputRule, wrappingInputRule } from "@milkdown/kit/prose/inputrules";
import type { MarkType } from "@milkdown/kit/prose/model";
import { Plugin, Selection, TextSelection, type Command, type EditorState } from "@milkdown/kit/prose/state";
import { markRule } from "@milkdown/kit/prose";
import { $inputRule, $markSchema, $prose, $remark, $useKeymap } from "@milkdown/kit/utils";
import { blockSelectionKey, blockSelectionPlugin } from "./block-select";
import { keys } from "./keys";

/*
 * 노션 서식 중 Milkdown 기본에 없는 것을 채운다.
 * - 형광펜(`==글==`, ⌘⇧H), 밑줄(`<u>글</u>`, ⌘U): 마크다운에 담을 수 있는 모양으로 저장한다.
 * - `[]`·`[ ]`·`[x]` + 공백: 할 일(목록 밖에서도). `"` + 공백: 인용. `a.`·`i.` + 공백: 번호 목록.
 * - 노션 단축키: ⌘⇧S 취소선, ⌘E 인라인 코드, ⌘K 링크, ⌘⌥0~3 본문·제목, ⌘⌥4 할 일, ⌘⌥5 글머리, ⌘⌥6 번호, ⌘⌥8 코드,
 *   ⌘Enter 할 일 체크, ⌘D 블록 복제, ⌘⇧↑/↓ 블록 옮기기.
 */

// ── 마크다운 ↔ 마크 ──

type MdNode = { type: string; value?: string; checked?: boolean | null; children?: MdNode[] };

/** 맨 앞의 할 일 표시(`[ ]`·`[x]`·`[]`). 노션에서 붙여 넣으면 글머리 항목 글자로 이렇게 들어온다. */
const TASK_PREFIX = /^\[([ xX]?)\][ \t\u00a0]+/;

/** 파일에 `- \[ ] 글` 처럼 글자로 남은 할 일을 할 일 항목으로 읽는다. */
function liftTasks(node: MdNode) {
  for (const child of node.children ?? []) liftTasks(child);
  if (node.type !== "listItem" || (node.checked !== null && node.checked !== undefined)) return;
  const text = node.children?.[0]?.type === "paragraph" ? node.children[0].children?.[0] : undefined;
  const match = text?.type === "text" ? TASK_PREFIX.exec(text.value ?? "") : null;
  if (!text || !match) return;
  node.checked = match[1].toLowerCase() === "x";
  text.value = (text.value ?? "").slice(match[0].length);
}

const HIGHLIGHT_MARK = "highlightMark";

/** `==글==` 을 highlight 노드로, `<u>…</u>` 사이를 underline 노드로 묶는다. */
function liftMarks(node: MdNode) {
  if (!node.children) return;
  for (const child of node.children) liftMarks(child);
  const out: MdNode[] = [];
  for (const child of node.children) {
    if (child.type !== "text" || !child.value?.includes("==")) {
      out.push(child);
      continue;
    }
    // `==` 를 표시로 떼어 두고 아래에서 짝짓는다. 형광펜이 굵게·링크를 가로지르거나(`==a **b** c==`) 안에 `=` 가 있어도 다시 읽히게.
    child.value.split("==").forEach((part, i) => {
      if (i > 0) out.push({ type: HIGHLIGHT_MARK });
      if (part) out.push({ type: "text", value: part });
    });
  }
  for (let i = 0; i < out.length; i++) {
    if (out[i].type !== HIGHLIGHT_MARK) continue;
    const close = out.findIndex((n, j) => j > i && n.type === HIGHLIGHT_MARK);
    if (close > i + 1) {
      out.splice(i, close - i + 1, { type: "highlight", children: out.slice(i + 1, close) });
    } else if (close === i + 1) {
      out.splice(i, 2, { type: "text", value: "====" });
    } else out[i] = { type: "text", value: "==" };
  }
  // 떼어 낸 조각 중 짝 없는 `==` 는 글로 돌아오므로 이웃 글과 다시 붙인다.
  for (let i = out.length - 1; i > 0; i--) {
    if (out[i].type === "text" && out[i - 1].type === "text") out.splice(i - 1, 2, { type: "text", value: (out[i - 1].value ?? "") + (out[i].value ?? "") });
  }
  const merged: MdNode[] = [];
  for (let i = 0; i < out.length; i++) {
    const open = out[i];
    if (open.type === "html" && open.value?.toLowerCase() === "<u>") {
      const close = out.findIndex((n, j) => j > i && n.type === "html" && n.value?.toLowerCase() === "</u>");
      if (close > i) {
        merged.push({ type: "underline", children: out.slice(i + 1, close) });
        i = close;
        continue;
      }
    }
    merged.push(open);
  }
  node.children = merged;
}

const notesRemark = $remark("notesMarks", () => () => (tree: unknown) => {
  liftTasks(tree as MdNode);
  liftMarks(tree as MdNode);
});

/**
 * 맨 앞이 `[ ]`·`[x]`·`[]` + 공백인 글머리 항목과 문단을 할 일로 바꾼다.
 * 노션 할 일을 복사해 오면 체크 칸이 아니라 `[ ]` 글자가 든 글머리 항목으로 들어오기 때문이다.
 * Milkdown 은 붙여 넣기를 따로 처리해 「붙여 넣기」 표시를 남기지 않으므로, 글이 바뀐 모든 변경 뒤에 본다
 * (손으로 친 `[ ] ` 도 입력 규칙과 같게 바뀐다). 실행 취소로 되돌린 것은 다시 바꾸지 않는다.
 */
const pastedTasksPlugin = $prose(
  (ctx) =>
    new Plugin({
      appendTransaction(transactions, _old, state) {
        if (!transactions.some((t) => t.docChanged) || transactions.some((t) => t.getMeta("history$"))) return null;
        const found: { pos: number; length: number; checked: boolean; paragraph: boolean }[] = [];
        state.doc.descendants((node, pos, parent) => {
          const listItem = node.type.name === "list_item" && node.attrs.checked == null;
          const topParagraph = node.type.name === "paragraph" && parent?.type.name === "doc";
          if (!listItem && !topParagraph) return true;
          const block = listItem ? node.firstChild : node;
          const match = block?.isTextblock ? TASK_PREFIX.exec(block.textContent) : null;
          if (match) found.push({ pos, length: match[0].length, checked: match[1].toLowerCase() === "x", paragraph: topParagraph });
          return listItem;
        });
        if (found.length === 0) return null;
        const tr = state.tr;
        // 뒤에서부터 고쳐 앞쪽 위치가 밀리지 않게 한다.
        for (const item of found.reverse()) {
          if (item.paragraph) {
            tr.delete(item.pos + 1, item.pos + 1 + item.length);
            const range = tr.doc.resolve(item.pos + 1).blockRange();
            if (range) tr.wrap(range, [{ type: bulletListSchema.type(ctx) }, { type: listItemSchema.type(ctx), attrs: { checked: item.checked } }]);
          } else {
            const node = tr.doc.nodeAt(item.pos)!;
            tr.setNodeMarkup(item.pos, undefined, { ...node.attrs, checked: item.checked });
            // list_item 안 첫 문단의 글 시작은 pos + 2.
            tr.delete(item.pos + 2, item.pos + 2 + item.length);
          }
        }
        return tr;
      },
    }),
);

function markSchema(id: "highlight" | "underline", tag: string) {
  return $markSchema(id, () => ({
    parseDOM: [{ tag }],
    toDOM: () => [tag, { class: `notes-${id}` }, 0],
    parseMarkdown: {
      match: (node) => node.type === id,
      runner: (state, node, markType) => {
        state.openMark(markType);
        state.next(node.children);
        state.closeMark(markType);
      },
    },
    toMarkdown: {
      match: (mark) => mark.type.name === id,
      runner: (state, mark) => {
        state.withMark(mark, id);
      },
    },
  }));
}

const highlightSchema = markSchema("highlight", "mark");
const underlineSchema = markSchema("underline", "u");

/** remark-stringify 가 두 노드를 어떻게 쓸지. */
function configureStringify(ctx: Ctx) {
  type Handler = (node: MdNode, parent: unknown, state: { containerPhrasing(node: MdNode, info: object): string }, info: object) => string;
  const wrap =
    (open: string, close: string): Handler =>
    (node, _parent, state, info) =>
      open + state.containerPhrasing(node, { ...info, before: open.slice(-1), after: close[0] }) + close;
  ctx.update(remarkStringifyOptionsCtx, (prev) => ({
    ...prev,
    // 글머리는 메모에서 흔한 `-` 로 쓴다(기본값은 `*`).
    bullet: "-" as const,
    // 구분선도 노션·메모에서 흔한 `---` 로 쓴다(기본값은 `***`).
    rule: "-" as const,
    handlers: { ...prev.handlers, highlight: wrap("==", "=="), underline: wrap("<u>", "</u>") } as typeof prev.handlers,
  }));
}

// ── 입력 규칙 ──

/** 지금 블록을 할 일로 만든다. 목록 항목이면 체크 칸만 붙이고, 아니면 글머리 목록으로 감싼다. */
function makeTask(ctx: Ctx, state: EditorState, from: number, to: number, checked: boolean) {
  const $pos = state.doc.resolve(from);
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth);
    if (node.type.name === "list_item") return state.tr.deleteRange(from, to).setNodeMarkup($pos.before(depth), undefined, { ...node.attrs, checked });
  }
  const tr = state.tr.deleteRange(from, to);
  const range = tr.doc.resolve(from).blockRange();
  if (!range) return null;
  return tr.wrap(range, [{ type: bulletListSchema.type(ctx) }, { type: listItemSchema.type(ctx), attrs: { checked } }]);
}

const taskRule = $inputRule((ctx) => new InputRule(/^\[([ xX]?)\]\s$/, (state, match, start, end) => makeTask(ctx, state, start, end, match[1].toLowerCase() === "x")));
const quoteRule = $inputRule((ctx) => wrappingInputRule(/^\s*"\s$/, blockquoteSchema.type(ctx)));
const letterListRule = $inputRule((ctx) => wrappingInputRule(/^\s*(?:[a-z]|[ivx]+)\.\s$/, orderedListSchema.type(ctx), () => ({ order: 1 })));
const highlightRule = $inputRule((ctx) => markRule(/(?:==)([^=\s](?:[^=]*[^=\s])?)(?:==)$/, highlightSchema.type(ctx)));

// ── 단축키 ──

type CommandKey = Parameters<CommandManager["call"]>[0];

function call(ctx: Ctx, key: CommandKey): Command {
  return () => ctx.get(commandsCtx).call(key);
}

function markToggle(type: (ctx: Ctx) => MarkType): (ctx: Ctx) => Command {
  return (ctx) => (state, dispatch) => toggleMark(type(ctx))(state, dispatch);
}

/** 커서가 있는 맨 바깥 블록의 위치와 노드. */
function topBlock(state: EditorState) {
  const $from = state.selection.$from;
  if ($from.depth < 1) return null;
  const pos = $from.before(1);
  return { pos, node: state.doc.nodeAt(pos)!, index: $from.index(0) };
}

const moveBlock =
  (dir: -1 | 1): Command =>
  (state, dispatch) => {
    const block = topBlock(state);
    if (!block) return false;
    const neighborIndex = block.index + dir;
    if (neighborIndex < 0 || neighborIndex >= state.doc.childCount) return false;
    const neighbor = state.doc.child(neighborIndex);
    if (dispatch) {
      const offset = state.selection.from - block.pos;
      const tr = state.tr.delete(block.pos, block.pos + block.node.nodeSize);
      const insertAt = dir < 0 ? block.pos - neighbor.nodeSize : block.pos + neighbor.nodeSize;
      tr.insert(insertAt, block.node);
      tr.setSelection(Selection.near(tr.doc.resolve(Math.min(insertAt + offset, tr.doc.content.size))));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };

const duplicateBlock: Command = (state, dispatch) => {
  // 블록을 여럿 골랐으면 블록 선택 쪽이 고른 묶음째 복제한다(이 키맵이 먼저 받아 첫 블록만 복제하지 않게).
  if (blockSelectionKey.getState(state)) return false;
  const block = topBlock(state);
  if (!block) return false;
  if (dispatch) dispatch(state.tr.insert(block.pos + block.node.nodeSize, block.node.copy(block.node.content)).scrollIntoView());
  return true;
};

const toggleTaskChecked: Command = (state, dispatch) => {
  const $pos = state.selection.$from;
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth);
    if (node.type.name === "list_item" && node.attrs.checked != null) {
      if (dispatch) dispatch(state.tr.setNodeMarkup($pos.before(depth), undefined, { ...node.attrs, checked: !node.attrs.checked }));
      return true;
    }
  }
  return false;
};

/** 커서가 든 목록 항목과 그 목록의 깊이. 목록 밖이면 null. */
function listAt(state: EditorState) {
  const $pos = state.selection.$from;
  for (let depth = $pos.depth; depth > 1; depth--) {
    if ($pos.node(depth).type.name === "list_item") return { $pos, itemDepth: depth, listDepth: depth - 1 };
  }
  return null;
}

/**
 * 커서가 든 목록을 다른 목록 종류로 바꾼다(노션의 「전환」). 할 일 체크 칸은 뗀다.
 * Milkdown 은 첫 항목의 종류로 목록을 되돌리므로 목록과 모든 항목을 함께 바꾼다.
 */
function turnListInto(ctx: Ctx, kind: "bullet" | "ordered"): Command {
  return (state, dispatch) => {
    const at = listAt(state);
    if (!at) return false;
    const listType = kind === "bullet" ? bulletListSchema.type(ctx) : orderedListSchema.type(ctx);
    const listPos = at.$pos.before(at.listDepth);
    const list = at.$pos.node(at.listDepth);
    if (dispatch) {
      const tr = state.tr.setNodeMarkup(listPos, listType, kind === "ordered" ? { order: 1, spread: list.attrs.spread } : { spread: list.attrs.spread });
      list.forEach((item, offset, index) => {
        const label = kind === "ordered" ? `${index + 1}.` : "•";
        tr.setNodeMarkup(listPos + 1 + offset, undefined, { ...item.attrs, checked: null, listType: kind, label });
      });
      dispatch(tr);
    }
    return true;
  };
}

/** 목록 항목이면 목록 밖 본문으로 꺼낸 뒤 next 를 한다. 목록 밖이면 next 만 한다. */
function outOfList(ctx: Ctx, next: CommandKey | null): Command {
  return (state, _dispatch, view) => {
    const commands = ctx.get(commandsCtx);
    if (listAt(state)) {
      // 중첩 목록이면 한 단계씩 꺼내 맨 바깥 본문이 될 때까지 반복한다.
      for (let i = 0; i < 8 && listAt(view ? view.state : state); i++) if (!commands.call(liftListItemCommand.key)) break;
    }
    return next ? commands.call(next) : true;
  };
}

const PRIORITY = 100;
const notionKeymap = $useKeymap("notesNotionKeymap", {
  Strike: { shortcuts: "Mod-Shift-s", priority: PRIORITY, command: (ctx) => call(ctx, toggleStrikethroughCommand.key) },
  Highlight: { shortcuts: "Mod-Shift-h", priority: PRIORITY, command: markToggle((ctx) => highlightSchema.type(ctx)) },
  Underline: { shortcuts: "Mod-u", priority: PRIORITY, command: markToggle((ctx) => underlineSchema.type(ctx)) },
  InlineCode: { shortcuts: "Mod-e", priority: PRIORITY, command: (ctx) => call(ctx, toggleInlineCodeCommand.key) },
  Link: { shortcuts: "Mod-k", priority: PRIORITY, command: (ctx) => call(ctx, toggleLinkCommand.key) },
  Task: {
    shortcuts: "Mod-Alt-4",
    priority: PRIORITY,
    command: (ctx) => (state, dispatch) => {
      const tr = makeTask(ctx, state, state.selection.from, state.selection.from, false);
      if (!tr) return false;
      dispatch?.(tr);
      return true;
    },
  },
  Text: { shortcuts: "Mod-Alt-0", priority: PRIORITY, command: (ctx) => outOfList(ctx, turnIntoTextCommand.key) },
  Bullet: { shortcuts: "Mod-Alt-5", priority: PRIORITY, command: (ctx) => (s, d, v) => turnListInto(ctx, "bullet")(s, d, v) || call(ctx, wrapInBulletListCommand.key)(s, d, v) },
  Ordered: { shortcuts: "Mod-Alt-6", priority: PRIORITY, command: (ctx) => (s, d, v) => turnListInto(ctx, "ordered")(s, d, v) || call(ctx, wrapInOrderedListCommand.key)(s, d, v) },
  Code: { shortcuts: "Mod-Alt-8", priority: PRIORITY, command: (ctx) => outOfList(ctx, createCodeBlockCommand.key) },
  CheckTask: { shortcuts: "Mod-Enter", priority: PRIORITY, command: () => toggleTaskChecked },
  Duplicate: { shortcuts: "Mod-d", priority: PRIORITY, command: () => duplicateBlock },
  MoveUp: { shortcuts: "Mod-Shift-ArrowUp", priority: PRIORITY, command: () => moveBlock(-1) },
  MoveDown: { shortcuts: "Mod-Shift-ArrowDown", priority: PRIORITY, command: () => moveBlock(1) },
});

// ── 블록 메뉴(손잡이 클릭)가 쓰는 동작 ──

export type BlockKind = "text" | "h1" | "h2" | "h3" | "bullet" | "ordered" | "task" | "quote" | "code";
export type BlockMark = "strong" | "emphasis" | "underline" | "strike" | "highlight" | "code";

/** 맨 바깥 블록의 종류(메뉴에서 지금 종류에 체크를 단다). 전환할 수 없는 블록(그림·표·구분선)은 null. */
export function kindOf(node: { type: { name: string }; attrs: Record<string, unknown>; firstChild: { attrs: Record<string, unknown> } | null }): BlockKind | null {
  switch (node.type.name) {
    case "paragraph":
      return "text";
    case "heading":
      return node.attrs.level === 1 ? "h1" : node.attrs.level === 2 ? "h2" : "h3";
    case "bullet_list":
      return node.firstChild?.attrs.checked != null ? "task" : "bullet";
    case "ordered_list":
      return "ordered";
    case "blockquote":
      return "quote";
    case "code_block":
      return "code";
    default:
      return null;
  }
}

/** 커서를 맨 바깥 블록(from 위치) 안에 둔다. 전환·서식 명령은 커서 자리를 기준으로 한다. */
function focusBlock(ctx: Ctx, from: number) {
  const view = ctx.get(editorViewCtx);
  view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(from + 1))));
  return view;
}

/** 맨 바깥 블록을 다른 종류로 바꾼다(노션의 「전환」). */
export function turnBlockInto(ctx: Ctx, from: number, kind: BlockKind) {
  const view = focusBlock(ctx, from);
  const commands = ctx.get(commandsCtx);
  const run = (command: Command) => command(view.state, view.dispatch, view);
  // 인용 안이면 먼저 꺼낸다(인용으로 바꿀 때 빼고).
  if (kind !== "quote" && view.state.selection.$from.node(1)?.type.name === "blockquote") run(lift);
  switch (kind) {
    case "text":
      return run(outOfList(ctx, turnIntoTextCommand.key));
    case "h1":
    case "h2":
    case "h3":
      run(outOfList(ctx, null));
      return commands.call(wrapInHeadingCommand.key, Number(kind.slice(1)));
    case "bullet":
      return run(turnListInto(ctx, "bullet")) || commands.call(wrapInBulletListCommand.key);
    case "ordered":
      return run(turnListInto(ctx, "ordered")) || commands.call(wrapInOrderedListCommand.key);
    case "task": {
      // 목록이면 글머리로 바꾼 뒤 모든 항목에 체크 칸을 단다(번호 목록은 할 일을 담지 않는다).
      const top = view.state.doc.nodeAt(from);
      if (top && (top.type.name === "bullet_list" || top.type.name === "ordered_list")) {
        run(turnListInto(ctx, "bullet"));
        const list = view.state.doc.nodeAt(from);
        if (!list) return false;
        const tr = view.state.tr;
        list.forEach((item, offset) => tr.setNodeMarkup(from + 1 + offset, undefined, { ...item.attrs, checked: false }));
        view.dispatch(tr);
        return true;
      }
      const tr = makeTask(ctx, view.state, view.state.selection.from, view.state.selection.from, false);
      if (tr) view.dispatch(tr);
      return Boolean(tr);
    }
    case "quote":
      run(outOfList(ctx, turnIntoTextCommand.key));
      return commands.call(wrapInBlockquoteCommand.key);
    case "code":
      return run(outOfList(ctx, createCodeBlockCommand.key));
  }
}

/** 맨 바깥 블록의 글 전체에 서식을 켜거나 끈다. */
export function markBlock(ctx: Ctx, from: number, to: number, mark: BlockMark) {
  const view = ctx.get(editorViewCtx);
  const type = {
    strong: strongSchema.type(ctx),
    emphasis: emphasisSchema.type(ctx),
    underline: underlineSchema.type(ctx),
    strike: strikethroughSchema.type(ctx),
    highlight: highlightSchema.type(ctx),
    code: inlineCodeSchema.type(ctx),
  }[mark];
  view.dispatch(view.state.tr.setSelection(TextSelection.between(view.state.doc.resolve(from + 1), view.state.doc.resolve(to - 1))));
  toggleMark(type)(view.state, view.dispatch);
}

/** from 위치의 맨 바깥 블록을 바로 아래에 복제한다. 그림처럼 커서를 넣을 수 없는 블록도 위치로 직접 다룬다. */
export function duplicateBlockAt(ctx: Ctx, from: number) {
  const view = ctx.get(editorViewCtx);
  const node = view.state.doc.nodeAt(from);
  if (!node) return false;
  view.dispatch(view.state.tr.insert(from + node.nodeSize, node.copy(node.content)).scrollIntoView());
  return true;
}

/** from 위치의 맨 바깥 블록을 이웃 블록과 자리를 바꿔 위(-1)·아래(1)로 옮긴다. */
export function moveBlockAt(ctx: Ctx, from: number, dir: -1 | 1) {
  const view = ctx.get(editorViewCtx);
  const { doc } = view.state;
  const node = doc.nodeAt(from);
  const index = doc.resolve(from).index(0);
  const neighborIndex = index + dir;
  if (!node || neighborIndex < 0 || neighborIndex >= doc.childCount) return false;
  const neighbor = doc.child(neighborIndex);
  const tr = view.state.tr.delete(from, from + node.nodeSize);
  const insertAt = dir < 0 ? from - neighbor.nodeSize : from + neighbor.nodeSize;
  tr.insert(insertAt, node);
  view.dispatch(tr.scrollIntoView());
  return true;
}

/** 툴바에 형광펜·밑줄 단추를 더한다. */
export function addToolbarItems(builder: { getGroup(key: string): { addItem(key: string, item: object): unknown } }) {
  const isActive = (type: (ctx: Ctx) => MarkType) => (ctx: Ctx) => {
    const { state } = ctx.get(editorViewCtx);
    const { from, to, empty } = state.selection;
    const mark = type(ctx);
    return empty ? Boolean(mark.isInSet(state.storedMarks ?? state.selection.$from.marks())) : state.doc.rangeHasMark(from, to, mark);
  };
  const run = (type: (ctx: Ctx) => MarkType) => (ctx: Ctx) => {
    const view = ctx.get(editorViewCtx);
    toggleMark(type(ctx))(view.state, view.dispatch);
  };
  const formatting = builder.getGroup("formatting");
  formatting.addItem("underline", {
    icon: `<svg viewBox="0 0 24 24" width="24" height="24"><path d="M7 4v7a5 5 0 0 0 10 0V4M5 20h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
    label: keys("밑줄 ⌘U"),
    active: isActive((ctx) => underlineSchema.type(ctx)),
    onRun: run((ctx) => underlineSchema.type(ctx)),
  });
  formatting.addItem("highlight", {
    icon: `<svg viewBox="0 0 24 24" width="24" height="24"><path d="M9 11l-4 4v4h4l4-4M14 6l4 4-7 7-4-4 7-7z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`,
    label: keys("형광펜 ⌘⇧H"),
    active: isActive((ctx) => highlightSchema.type(ctx)),
    onRun: run((ctx) => highlightSchema.type(ctx)),
  });
}

/** Crepe 편집기에 노션 서식을 붙인다. create() 전에 부른다. */
export function useNotion(editor: { use(plugin: unknown): unknown; config(fn: (ctx: Ctx) => void): unknown }) {
  editor.config(configureStringify);
  for (const plugin of [notesRemark, highlightSchema, underlineSchema, taskRule, quoteRule, letterListRule, highlightRule, notionKeymap, blockSelectionPlugin, pastedTasksPlugin])
    editor.use(plugin);
}
