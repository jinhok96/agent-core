import type { Ctx } from "@milkdown/kit/ctx";
import type { EditorView } from "@milkdown/kit/prose/view";
import { keys } from "./keys";
import { duplicateBlockAt, kindOf, markBlock, moveBlockAt, turnBlockInto, type BlockKind, type BlockMark } from "./notion";

/*
 * 블록 메뉴(노션식). 블록 왼쪽 ⋮⋮ 손잡이를 끌지 않고 클릭하면 그 블록의 메뉴를 손잡이 옆에 띄운다.
 * 글 블록: 블록 전체 서식(굵게·기울임·밑줄·취소선·형광펜·코드)과 전환(본문·제목·목록·할 일·인용·코드).
 * 모든 블록: 복제·위로·아래로·삭제. 밖을 누르거나 Esc·스크롤로 닫는다.
 */

const KINDS: { kind: BlockKind; label: string; badge: string }[] = [
  { kind: "text", label: "본문", badge: "T" },
  { kind: "h1", label: "제목 1", badge: "H1" },
  { kind: "h2", label: "제목 2", badge: "H2" },
  { kind: "h3", label: "제목 3", badge: "H3" },
  { kind: "bullet", label: "글머리 목록", badge: "•" },
  { kind: "ordered", label: "번호 목록", badge: "1." },
  { kind: "task", label: "할 일", badge: "☐" },
  { kind: "quote", label: "인용", badge: "❝" },
  { kind: "code", label: "코드", badge: "</>" },
];

const MARKS: { mark: BlockMark; label: string; html: string }[] = [
  { mark: "strong", label: keys("굵게 ⌘B"), html: "<b>B</b>" },
  { mark: "emphasis", label: keys("기울임 ⌘I"), html: "<i>I</i>" },
  { mark: "underline", label: keys("밑줄 ⌘U"), html: "<u>U</u>" },
  { mark: "strike", label: keys("취소선 ⌘⇧S"), html: "<s>S</s>" },
  { mark: "highlight", label: keys("형광펜 ⌘⇧H"), html: '<span class="hl">H</span>' },
  { mark: "code", label: keys("코드 ⌘E"), html: "<code>&lt;/&gt;</code>" },
];

type Block = { from: number; to: number };

/** 화면 y 에 있는 맨 바깥 블록(손잡이가 가리키는 블록). */
function blockAtY(view: EditorView, y: number): Block | null {
  let best: (Block & { dist: number }) | null = null;
  view.state.doc.forEach((node, offset) => {
    const dom = view.nodeDOM(offset);
    if (!(dom instanceof HTMLElement)) return;
    const rect = dom.getBoundingClientRect();
    const dist = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
    if (!best || dist < best.dist) best = { from: offset, to: offset + node.nodeSize, dist };
  });
  return best;
}

export function installBlockMenu(getView: () => EditorView | null, withCtx: (fn: (ctx: Ctx) => void) => void) {
  let menu: HTMLDivElement | null = null;

  const close = () => {
    if (!menu) return;
    const old = menu;
    menu = null;
    old.classList.remove("open");
    setTimeout(() => old.remove(), 120);
  };

  const open = (handle: Element) => {
    const view = getView();
    if (!view) return;
    const handleRect = handle.getBoundingClientRect();
    const block = blockAtY(view, handleRect.top + handleRect.height / 2);
    if (!block) return;
    const node = view.state.doc.nodeAt(block.from);
    if (!node) return;
    close();
    const kind = kindOf(node as never);
    const el = document.createElement("div");
    el.className = "notes-block-menu";

    // 메뉴를 연 뒤 글을 치거나 바깥 변경을 다시 읽어 문서가 바뀌었으면 연 때의 위치가 어긋나므로 아무것도 하지 않는다.
    const openedDoc = view.state.doc;
    const act = (fn: (ctx: Ctx) => void) => () => {
      close();
      if (getView()?.state.doc !== openedDoc) return;
      withCtx(fn);
      getView()?.focus();
    };
    const item = (label: string, onClick: () => void, opts: { badge?: string; check?: boolean; danger?: boolean; hint?: string } = {}) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `item${opts.danger ? " danger" : ""}`;
      button.innerHTML = `<span class="badge">${opts.badge ?? ""}</span><span class="label"></span>${opts.hint ? `<span class="hint">${opts.hint}</span>` : ""}${opts.check ? '<span class="check">✓</span>' : ""}`;
      button.querySelector(".label")!.textContent = label;
      button.addEventListener("click", onClick);
      el.appendChild(button);
    };
    const section = (title: string) => {
      const div = document.createElement("div");
      div.className = "section";
      div.textContent = title;
      el.appendChild(div);
    };
    const sep = () => el.appendChild(Object.assign(document.createElement("div"), { className: "sep" }));

    if (kind && kind !== "code") {
      const marks = document.createElement("div");
      marks.className = "marks";
      for (const m of MARKS) {
        const button = document.createElement("button");
        button.type = "button";
        button.title = m.label;
        button.setAttribute("aria-label", m.label);
        button.innerHTML = m.html;
        button.addEventListener("click", act((ctx) => markBlock(ctx, block.from, block.to, m.mark)));
        marks.appendChild(button);
      }
      el.appendChild(marks);
      sep();
    }
    if (kind) {
      section("전환");
      for (const k of KINDS) item(k.label, act((ctx) => void turnBlockInto(ctx, block.from, k.kind)), { badge: k.badge, check: k.kind === kind });
      sep();
    }
    item("복제", act((ctx) => void duplicateBlockAt(ctx, block.from)), { badge: "⧉", hint: keys("⌘D") });
    item("위로 옮기기", act((ctx) => void moveBlockAt(ctx, block.from, -1)), { badge: "↑", hint: keys("⌘⇧↑") });
    item("아래로 옮기기", act((ctx) => void moveBlockAt(ctx, block.from, 1)), { badge: "↓", hint: keys("⌘⇧↓") });
    sep();
    item(
      "삭제",
      act((ctx) => {
        const v = getView();
        if (!v) return;
        const tr = v.state.tr;
        // 문서는 블록이 하나 이상이어야 하므로 마지막 하나를 지우면 빈 문단을 남긴다.
        if (v.state.doc.childCount === 1) tr.replaceWith(block.from, block.to, v.state.schema.nodes.paragraph.create());
        else tr.delete(block.from, block.to);
        v.dispatch(tr.scrollIntoView());
        void ctx;
      }),
      { badge: "🗑", danger: true, hint: "Del" },
    );

    document.body.appendChild(el);
    // 손잡이 오른쪽 아래에 두고, 화면 아래가 모자라면 위로 올린다.
    const rect = el.getBoundingClientRect();
    const left = Math.min(handleRect.right + 6, window.innerWidth - rect.width - 8);
    const below = handleRect.top;
    const top = below + rect.height > window.innerHeight - 8 ? Math.max(8, handleRect.bottom - rect.height) : below;
    el.style.left = `${Math.max(8, left)}px`;
    el.style.top = `${top}px`;
    menu = el;
    requestAnimationFrame(() => el.classList.add("open"));
  };

  // 손잡이 ⋮⋮(마지막 단추)를 끌지 않고 클릭했을 때만 연다. 끌기는 Crepe·묶음 끌기가 맡는다.
  document.addEventListener(
    "click",
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const itemEl = target?.closest(".milkdown-block-handle .operation-item");
      if (!itemEl) return;
      const items = itemEl.parentElement?.querySelectorAll(":scope > .operation-item");
      if (!items || itemEl !== items[items.length - 1]) return;
      event.preventDefault();
      event.stopPropagation();
      open(itemEl);
    },
    true,
  );
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (menu && !(event.target instanceof Node && menu.contains(event.target))) close();
    },
    true,
  );
  document.addEventListener("keydown", (event) => {
    if (menu && event.key === "Escape") {
      event.preventDefault();
      close();
    }
  });
  window.addEventListener("scroll", close, true);
  window.addEventListener("blur", close);
}
