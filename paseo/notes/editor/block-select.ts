import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";

/*
 * 노션식 블록 선택. 글 바깥 여백에서 끌면 사각형이 생기고, 그 높이에 걸친 맨 바깥 블록들이 통째로 선택된다.
 * 선택된 블록은 파랗게 칠하고 Delete·Backspace(지우기), ⌘C·⌘X(복사·잘라내기), ⌘D(복제), Esc(풀기)를 받는다.
 * 글을 쓰다 Esc 를 누르면 지금 블록이 선택된다. 복사·잘라내기는 같은 범위의 글 선택을 함께 걸어 두어 편집기 기본 동작에 맡긴다.
 */

type Range = { from: number; to: number };
export const blockSelectionKey = new PluginKey<Range | null>("notesBlockSelection");

function blockRange(state: EditorState): Range | null {
  return blockSelectionKey.getState(state) ?? null;
}

/** 맨 바깥 블록들의 [시작, 끝) 위치와 노드. */
function topBlocks(doc: ProseNode) {
  const out: { from: number; to: number; node: ProseNode }[] = [];
  doc.forEach((node, offset) => out.push({ from: offset, to: offset + node.nodeSize, node }));
  return out;
}

/** 범위를 블록 선택으로 건다. 같은 범위의 글 선택도 걸어 ⌘C·⌘X 가 그대로 동작하게 한다. */
export function selectBlocks(view: EditorView, range: Range | null) {
  const tr = view.state.tr.setMeta(blockSelectionKey, range);
  if (range) {
    try {
      tr.setSelection(TextSelection.between(tr.doc.resolve(range.from), tr.doc.resolve(range.to)));
    } catch {
      // 글 선택을 걸 수 없는 범위(그림만 등)면 블록 선택만 둔다.
    }
  }
  view.dispatch(tr);
}

function deleteBlocks(state: EditorState, range: Range): Transaction {
  const tr = state.tr.setMeta(blockSelectionKey, null);
  if (range.from === 0 && range.to === state.doc.content.size) {
    // 문서는 블록이 하나 이상이어야 하므로 전부 지우면 빈 문단을 남긴다.
    tr.replaceWith(0, state.doc.content.size, state.schema.nodes.paragraph.create());
  } else tr.delete(range.from, range.to);
  return tr.setSelection(Selection.near(tr.doc.resolve(Math.min(range.from, tr.doc.content.size)))).scrollIntoView();
}

/** 커서가 든 맨 바깥 블록의 범위. */
function currentBlock(state: EditorState): Range | null {
  const $from = state.selection.$from;
  if ($from.depth < 1) return null;
  const from = $from.before(1);
  return { from, to: from + $from.node(1).nodeSize };
}

export const blockSelectionPlugin = $prose(
  () =>
    new Plugin<Range | null>({
      key: blockSelectionKey,
      state: {
        init: () => null,
        apply(tr, value) {
          const meta = tr.getMeta(blockSelectionKey) as Range | null | undefined;
          if (meta !== undefined) return meta;
          // 사용자가 글을 고치거나 커서를 밖으로 옮기면 풀린다. 편집기가 화면 선택을 다시 맞추느라 같은 범위 안의 선택을 거는 것은 둔다.
          if (tr.docChanged) return null;
          if (tr.selectionSet && value) {
            const { from, to, empty } = tr.selection;
            return !empty && from >= value.from && to <= value.to ? value : null;
          }
          return value;
        },
      },
      props: {
        decorations(state) {
          const range = blockRange(state);
          if (!range) return null;
          const decos = topBlocks(state.doc)
            .filter((b) => b.from >= range.from && b.to <= range.to)
            .map((b) => Decoration.node(b.from, b.to, { class: "notes-block-selected" }));
          return DecorationSet.create(state.doc, decos);
        },
        attributes(state): Record<string, string> {
          return blockRange(state) ? { class: "notes-has-block-selection" } : {};
        },
        handleKeyDown(view, event) {
          const range = blockRange(view.state);
          const mod = event.metaKey || event.ctrlKey;
          if (!range) {
            // 글을 쓰다 Esc: 지금 블록을 선택한다.
            if (event.key === "Escape" && !event.isComposing) {
              const block = currentBlock(view.state);
              if (!block) return false;
              selectBlocks(view, block);
              return true;
            }
            return false;
          }
          if (event.key === "Escape") {
            view.dispatch(view.state.tr.setMeta(blockSelectionKey, null).setSelection(Selection.near(view.state.doc.resolve(range.from))));
            return true;
          }
          if (event.key === "Backspace" || event.key === "Delete") {
            view.dispatch(deleteBlocks(view.state, range));
            return true;
          }
          if (mod && event.key.toLowerCase() === "d") {
            const slice = view.state.doc.slice(range.from, range.to);
            const tr = view.state.tr.insert(range.to, slice.content);
            view.dispatch(tr.setMeta(blockSelectionKey, { from: range.to, to: range.to + (range.to - range.from) }).scrollIntoView());
            return true;
          }
          // ⌘C·⌘X·⌘A 등은 함께 걸어 둔 글 선택으로 기본 동작에 맡긴다.
          return false;
        },
        handleDOMEvents: {
          // 잘라내기 뒤에도 블록 선택이 남지 않게 한다(문서가 바뀌면 apply 에서 풀린다).
          mousedown(view) {
            if (blockRange(view.state)) view.dispatch(view.state.tr.setMeta(blockSelectionKey, null));
            return false;
          },
        },
      },
    }),
);

/**
 * 끌어서 고르기. 글 바깥(여백·빈 곳)에서 누른 채 5px 넘게 움직이면 사각형을 그리고, 사각형과 세로로 겹치는 블록을 고른다.
 * 글 위에서 시작한 드래그는 평소처럼 글 선택이다.
 */
/** 마지막 블록 아래이면서 글 폭(마지막 블록의 좌우) 안쪽인지. 양옆 여백은 새 블록을 만들지 않고 고르기·선택 풀기만 한다. */
function belowContent(view: EditorView, x: number, y: number) {
  const last = view.dom.lastElementChild?.getBoundingClientRect();
  return !!last && y > last.bottom && x >= last.left && x <= last.right;
}

/** 끌면서 화면 끝 가까이에 있는 동안 화면 프레임마다 스크롤한다. 멈출 함수를 돌려준다. */
function scrollEachFrame(speed: number, onStep: () => void) {
  let frame = requestAnimationFrame(function step() {
    window.scrollBy(0, speed);
    onStep();
    frame = requestAnimationFrame(step);
  });
  return () => cancelAnimationFrame(frame);
}

export function installBlockDrag(getView: () => EditorView | null, isFreeArea: (target: Element) => boolean) {
  let start: { x: number; y: number; scroll: number } | null = null;
  let band: HTMLDivElement | null = null;
  let last = "";
  let stopScroll: (() => void) | null = null;
  let lastPointer = { x: 0, y: 0 };

  const docY = (clientY: number) => clientY + window.scrollY;

  const update = () => {
    const view = getView();
    if (!start || !view) return;
    const top = Math.min(start.y, docY(lastPointer.y));
    const bottom = Math.max(start.y, docY(lastPointer.y));
    const left = Math.min(start.x, lastPointer.x);
    const right = Math.max(start.x, lastPointer.x);
    if (!band) {
      band = document.createElement("div");
      band.className = "notes-band";
      document.body.appendChild(band);
      // 끄는 동안 블록 손잡이(+·⋮⋮)가 마우스를 받지 않게 한다(놓는 자리가 「+」 면 빈 블록이 생겼다).
      document.body.classList.add("notes-dragging");
    }
    band.style.left = `${left}px`;
    band.style.top = `${top - window.scrollY}px`;
    band.style.width = `${right - left}px`;
    band.style.height = `${bottom - top}px`;
    const picked = topBlocks(view.state.doc).filter((b) => {
      const dom = view.nodeDOM(b.from);
      if (!(dom instanceof HTMLElement)) return false;
      const rect = dom.getBoundingClientRect();
      return docY(rect.bottom) > top && docY(rect.top) < bottom;
    });
    const range = picked.length > 0 ? { from: picked[0].from, to: picked[picked.length - 1].to } : null;
    const key = range ? `${range.from}-${range.to}` : "";
    if (key === last) return;
    last = key;
    view.dispatch(view.state.tr.setMeta(blockSelectionKey, range));
  };

  /**
   * 끌지 않고 빈 곳을 눌렀을 때. 양옆 여백은 선택을 풀기만 한다(그림 같은 블록이 선택되지 않게 커서를 두지 않는다).
   * 문서 맨 아래 빈 곳(글 폭 안쪽)은 노션처럼 새 블록에 쓰게 한다: 마지막 블록이 빈 문단이면 거기, 아니면(글·그림·코드 무엇이든) 빈 문단을 만들어 커서를 둔다.
   */
  const clickFree = (view: EditorView) => {
    const { state } = view;
    if (belowContent(view, lastPointer.x, lastPointer.y)) {
      const lastNode = state.doc.lastChild;
      const tr = state.tr.setMeta(blockSelectionKey, null);
      if (lastNode?.type === state.schema.nodes.paragraph && lastNode.content.size === 0) tr.setSelection(Selection.atEnd(tr.doc));
      else {
        tr.insert(tr.doc.content.size, state.schema.nodes.paragraph.create());
        tr.setSelection(TextSelection.create(tr.doc, tr.doc.content.size - 1));
      }
      view.dispatch(tr.scrollIntoView());
      view.focus();
      return;
    }
    // 그림처럼 통째로 선택된 블록이 있으면 글 선택으로 바꿔 선택 표시를 없애고, 편집기에서 포커스를 뺀다.
    const tr = state.tr.setMeta(blockSelectionKey, null);
    if (!(state.selection instanceof TextSelection)) {
      const $pos = state.doc.resolve(state.selection.from);
      const text = Selection.findFrom($pos, -1, true) ?? Selection.findFrom($pos, 1, true);
      if (text) tr.setSelection(text);
    } else if (!state.selection.empty) tr.setSelection(TextSelection.create(state.doc, state.selection.head));
    view.dispatch(tr);
    (view.dom as HTMLElement).blur();
  };

  const stop = () => {
    stopScroll?.();
    stopScroll = null;
    const dragged = band !== null;
    band?.remove();
    band = null;
    document.body.classList.remove("notes-dragging");
    const view = getView();
    if (start && view && !dragged) {
      start = null;
      clickFree(view);
      return;
    }
    const range = view ? blockRange(view.state) : null;
    if (start && view && range && last) {
      // 키보드로 지우기·복사를 바로 할 수 있게 편집기에 포커스를 두고 글 선택도 같은 범위로 건다.
      view.focus();
      selectBlocks(view, range);
    }
    start = null;
    last = "";
  };

  document.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button !== 0 || !(event.target instanceof Element) || !isFreeArea(event.target)) return;
      start = { x: event.clientX, y: docY(event.clientY), scroll: window.scrollY };
      lastPointer = { x: event.clientX, y: event.clientY };
      // 편집기 기본 동작(커서 두기·글 선택 드래그)이 블록 선택과 겹치지 않게 막는다. 클릭이면 stop 에서 커서를 대신 둔다.
      event.preventDefault();
    },
    true,
  );
  // 맨 아래 빈 곳(누르면 새 블록에 쓰는 곳, clickFree)에서는 글 입력 커서를 보인다.
  document.addEventListener("pointermove", (event) => {
    if (start) return;
    const view = getView();
    const below = !!view && event.target instanceof Element && isFreeArea(event.target) && belowContent(view, event.clientX, event.clientY);
    document.documentElement.classList.toggle("notes-text-cursor", below);
  });
  document.addEventListener("pointermove", (event) => {
    if (!start) return;
    lastPointer = { x: event.clientX, y: event.clientY };
    if (!band && Math.hypot(event.clientX - start.x, docY(event.clientY) - start.y) < 5) return;
    event.preventDefault();
    // 끝에 가까우면 그쪽으로 계속 스크롤한다.
    const edge = 40;
    const speed = event.clientY < edge ? -14 : event.clientY > window.innerHeight - edge ? 14 : 0;
    stopScroll?.();
    stopScroll = speed ? scrollEachFrame(speed, update) : null;
    update();
  });
  document.addEventListener("pointerup", stop);
  // 터치·펜에서 브라우저가 누르기를 가로채면 pointerup 없이 끝나므로 같이 멈춘다.
  document.addEventListener("pointercancel", stop);
  window.addEventListener("blur", stop);
}

/**
 * 고른 블록 묶음 옮기기. 고른 블록 위나 그 블록의 ⋮⋮ 손잡이를 누른 채 끌면 놓일 자리에 선을 보이고, 놓으면 묶음째 옮긴다.
 * 끌지 않고 누르기만 하면 선택을 풀고 그 자리에 커서를 둔다(노션과 같음).
 */
export function installGroupDrag(getView: () => EditorView | null) {
  let drag: { range: Range; x: number; y: number; moved: boolean } | null = null;
  let line: HTMLDivElement | null = null;
  let badge: HTMLDivElement | null = null;
  let target: number | null = null;
  let stopScroll: (() => void) | null = null;
  let pointer = { x: 0, y: 0 };

  /** 화면 y 에 있는 맨 바깥 블록. 블록 사이 틈이면 가장 가까운 블록. */
  const blockAtY = (view: EditorView, y: number) => {
    let best: { from: number; to: number; dist: number } | null = null;
    for (const b of topBlocks(view.state.doc)) {
      const dom = view.nodeDOM(b.from);
      if (!(dom instanceof HTMLElement)) continue;
      const rect = dom.getBoundingClientRect();
      const dist = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
      if (!best || dist < best.dist) best = { from: b.from, to: b.to, dist };
    }
    return best;
  };

  /** 포인터 높이로 놓일 위치(맨 바깥 블록 경계)를 고르고 선을 그린다. 묶음 안쪽이면 null. */
  const updateTarget = (view: EditorView, range: Range) => {
    const blocks = topBlocks(view.state.doc);
    let pos = view.state.doc.content.size;
    let edge: { y: number; left: number; width: number } | null = null;
    for (const b of blocks) {
      const dom = view.nodeDOM(b.from);
      if (!(dom instanceof HTMLElement)) continue;
      const rect = dom.getBoundingClientRect();
      if (pointer.y < rect.top + rect.height / 2) {
        pos = b.from;
        edge = { y: rect.top - 2, left: rect.left, width: rect.width };
        break;
      }
      edge = { y: rect.bottom + 2, left: rect.left, width: rect.width };
    }
    target = pos >= range.from && pos <= range.to ? null : pos;
    if (!line) {
      line = document.createElement("div");
      line.className = "notes-drop-line";
      document.body.appendChild(line);
    }
    line.style.display = target === null || !edge ? "none" : "block";
    if (edge) {
      line.style.top = `${edge.y - 1}px`;
      line.style.left = `${edge.left}px`;
      line.style.width = `${edge.width}px`;
    }
  };

  const updateBadge = (count: number) => {
    if (!badge) {
      badge = document.createElement("div");
      badge.className = "notes-drag-badge";
      badge.textContent = `블록 ${count}개`;
      document.body.appendChild(badge);
    }
    badge.style.left = `${pointer.x + 12}px`;
    badge.style.top = `${pointer.y + 12}px`;
  };

  const cleanup = () => {
    stopScroll?.();
    stopScroll = null;
    line?.remove();
    badge?.remove();
    line = null;
    badge = null;
    target = null;
    drag = null;
    document.body.classList.remove("notes-dragging", "notes-moving");
  };

  document.addEventListener(
    "pointerdown",
    (event) => {
      const view = getView();
      const range = view ? blockRange(view.state) : null;
      if (!view || !range || event.button !== 0 || !(event.target instanceof Element)) return;
      let grab = event.target.closest(".notes-block-selected") !== null;
      const handle = event.target.closest(".milkdown-block-handle");
      if (!grab && handle) {
        // 손잡이가 가리키는 블록이 고른 묶음 안이면 묶음째 옮긴다(아니면 Crepe 의 한 블록 옮기기에 맡긴다).
        const rect = handle.getBoundingClientRect();
        const block = blockAtY(view, rect.top + rect.height / 2);
        grab = block !== null && block.from >= range.from && block.to <= range.to;
      }
      if (!grab) return;
      event.preventDefault();
      event.stopPropagation();
      drag = { range, x: event.clientX, y: event.clientY, moved: false };
      pointer = { x: event.clientX, y: event.clientY };
    },
    true,
  );
  // 손잡이의 기본 드래그(한 블록 옮기기)가 함께 시작되지 않게 막는다.
  document.addEventListener(
    "dragstart",
    (event) => {
      if (drag) event.preventDefault();
    },
    true,
  );
  document.addEventListener("pointermove", (event) => {
    const view = getView();
    if (!drag || !view) return;
    pointer = { x: event.clientX, y: event.clientY };
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 4) return;
    drag.moved = true;
    document.body.classList.add("notes-dragging", "notes-moving");
    const count = topBlocks(view.state.doc).filter((b) => b.from >= drag!.range.from && b.to <= drag!.range.to).length;
    updateBadge(count);
    updateTarget(view, drag.range);
    const edge = 40;
    const speed = event.clientY < edge ? -14 : event.clientY > window.innerHeight - edge ? 14 : 0;
    stopScroll?.();
    stopScroll = speed ? scrollEachFrame(speed, () => drag && updateTarget(view, drag.range)) : null;
  });
  // 누르기가 취소되면(터치 스크롤 등) 옮기지 않고 끝낸다.
  document.addEventListener("pointercancel", () => cleanup());
  document.addEventListener("pointerup", () => {
    const view = getView();
    const current = drag;
    const to = target;
    cleanup();
    if (!view || !current) return;
    if (!current.moved) {
      // 누르기만 했으면 선택을 풀고 그 자리에 커서를 둔다.
      const hit = view.posAtCoords({ left: pointer.x, top: pointer.y });
      const tr = view.state.tr.setMeta(blockSelectionKey, null);
      if (hit) tr.setSelection(Selection.near(tr.doc.resolve(hit.pos)));
      view.dispatch(tr);
      view.focus();
      return;
    }
    if (to === null) return;
    const { from, to: end } = current.range;
    const slice = view.state.doc.slice(from, end);
    const tr = view.state.tr.delete(from, end);
    const insertAt = to > end ? to - (end - from) : to;
    tr.insert(insertAt, slice.content);
    const moved = { from: insertAt, to: insertAt + (end - from) };
    tr.setMeta(blockSelectionKey, moved);
    try {
      tr.setSelection(TextSelection.between(tr.doc.resolve(moved.from), tr.doc.resolve(moved.to)));
    } catch {
      // 글 선택을 걸 수 없으면 블록 선택만 둔다.
    }
    view.dispatch(tr.scrollIntoView());
    view.focus();
  });
  window.addEventListener("blur", cleanup);
}

