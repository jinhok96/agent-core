import { remarkStringifyOptionsCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { Plugin } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";

/*
 * 알림 블록(`> [!NOTE]`). Paseo 채팅처럼 종류별 색으로 인용을 칠하고, 채팅이 그린 제목 줄(아이콘 + 제목)을 위에 단다.
 * 제목 줄이 있으면 `[!NOTE]` 표시 글자는 커서가 그 문단에 없을 때만 감춘다(커서를 두면 보여서 고칠 수 있다).
 * 저장할 때 `\[!NOTE]` 로 이스케이프되지 않게 한다(그러면 채팅·휴대폰이 알림으로 읽지 못한다).
 */

const MARKER = /^\[!(note|tip|important|warning|caution)\]/i;
/** 감출 때는 표시 뒤 공백·줄바꿈도 함께 감춘다. */
const MARKER_SPACE = /^\[!(?:note|tip|important|warning|caution)\]\s*/i;
const REFRESH = "notesCalloutTitles";

/** 종류별 채팅 제목 줄 HTML(부모 화면이 client/chat-style.tsx 로 읽어 보낸다). */
let titles: Record<string, string> = {};

/** 제목 줄을 바꾸고 편집기를 다시 그린다. */
export function setCalloutTitles(view: EditorView, next: Record<string, string>) {
  titles = next;
  view.dispatch(view.state.tr.setMeta(REFRESH, true));
}

function titleElement(html: string) {
  const el = document.createElement("div");
  el.className = "notes-callout-title";
  el.contentEditable = "false";
  el.innerHTML = html;
  return el;
}

const calloutPlugin = $prose(
  () =>
    new Plugin({
      props: {
        decorations(state) {
          const decorations: Decoration[] = [];
          state.doc.descendants((node, pos) => {
            if (node.type.name !== "blockquote") return true;
            const first = node.firstChild;
            const match = first?.isTextblock ? MARKER.exec(first.textContent) : null;
            if (match) {
              const type = match[1].toLowerCase();
              decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: `notes-callout notes-callout-${type}` }));
              const html = titles[type];
              // 인용 안 첫 문단의 글 시작은 pos + 2.
              const editing = state.selection.from >= pos + 1 && state.selection.from <= pos + 1 + first!.nodeSize;
              if (html) decorations.push(Decoration.widget(pos + 1, () => titleElement(html), { side: -1, key: `${type}:${html}` }));
              const length = html && !editing ? MARKER_SPACE.exec(first!.textContent)![0].length : match[0].length;
              decorations.push(Decoration.inline(pos + 2, pos + 2 + length, { class: html && !editing ? "notes-callout-marker notes-callout-marker-hidden" : "notes-callout-marker" }));
            }
            return true;
          });
          return DecorationSet.create(state.doc, decorations);
        },
      },
    }),
);

/** 문단 맨 앞 알림 표시는 이스케이프하지 않고 쓴다. 나머지 글은 remark 기본(state.safe)대로 쓴다. */
function configureCalloutStringify(ctx: Ctx) {
  type State = { safe(value: string, info: { before: string; after: string }): string };
  type Info = { before: string; after: string };
  const text = (node: { value: string }, parent: { type: string; children: unknown[] } | undefined, state: State, info: Info) => {
    const match = parent?.type === "paragraph" && parent.children[0] === node ? MARKER.exec(node.value) : null;
    if (!match) return state.safe(node.value, info);
    return match[0] + state.safe(node.value.slice(match[0].length), { ...info, before: "]" });
  };
  ctx.update(remarkStringifyOptionsCtx, (prev) => ({ ...prev, handlers: { ...prev.handlers, text } as typeof prev.handlers }));
}

/** Crepe 편집기에 알림 블록을 붙인다. create() 전에 부른다. */
export function useCallout(editor: { use(plugin: unknown): unknown; config(fn: (ctx: Ctx) => void): unknown }) {
  editor.config(configureCalloutStringify);
  editor.use(calloutPlugin);
}
