import type { EditorView } from "@milkdown/kit/prose/view";

/** 그림 정렬은 주소 끝 조각(`#align=left|right`)으로 저장한다. 없으면 가운데. 브라우저는 그림을 받을 때 `#` 뒤를 쓰지 않는다. */
export type ImageAlign = "left" | "center" | "right";
const ALIGN = /#align=(left|right|center)$/;

export function alignOf(src: string): ImageAlign {
  return (ALIGN.exec(src)?.[1] as ImageAlign | undefined) ?? "center";
}

function withAlign(src: string, align: ImageAlign) {
  const bare = src.replace(ALIGN, "");
  return align === "center" ? bare : `${bare}#align=${align}`;
}

/** 그림 블록 DOM 에서 문서 위치를 찾는다(노드 뷰 안쪽 위치가 나올 수 있어 앞뒤를 본다). */
function imageBlockAt(view: EditorView, block: HTMLElement) {
  let pos: number;
  try {
    pos = view.posAtDOM(block, 0);
  } catch {
    return null;
  }
  for (const at of [pos, pos - 1]) {
    const node = at >= 0 ? view.state.doc.nodeAt(at) : null;
    if (node?.type.name === "image-block") return { at, node };
  }
  return null;
}

const ALIGN_ICONS: Record<ImageAlign, string> = {
  left: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M2 3h12M2 6.5h7M2 10h12M2 13.5h7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/></svg>',
  center: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M2 3h12M4.5 6.5h7M2 10h12M4.5 13.5h7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/></svg>',
  right: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M2 3h12M7 6.5h7M2 10h12M7 13.5h7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/></svg>',
};
const ALIGN_LABELS: Record<ImageAlign, string> = { left: "왼쪽 정렬", center: "가운데 정렬", right: "오른쪽 정렬" };

/*
 * 그림 크기 손잡이(좌우·네 모서리). Crepe 그림 블록은 아래 손잡이로 높이만 바꾸므로 나머지 손잡이를 덧붙인다.
 * 그림은 가운데 정렬이라 끄는 쪽 가장자리가 포인터를 따라가게 폭을 바꾸고(양쪽이 함께 움직인다), 높이는 그림 비율을 따른다.
 * 놓으면 Crepe 와 같은 배율(지금 높이 ÷ 칸에 맞춘 원래 높이)을 그림 블록의 ratio 로 저장한다. 휴대폰도 이 배율로 그린다.
 */

const SIDES = ["left", "right", "top-left", "top-right", "bottom-left", "bottom-right"] as const;
type Side = (typeof SIDES)[number];
const MIN_WIDTH = 60;

/** 편집기 안 그림 블록마다 손잡이를 붙인다. 그림 블록이 새로 그려져도 다시 붙인다. */
export function installImageResize(root: HTMLElement, getView: () => EditorView | null) {
  const attach = () => {
    for (const wrapper of root.querySelectorAll<HTMLElement>(".milkdown-image-block > .image-wrapper")) {
      if (wrapper.querySelector(":scope > .notes-img-handle")) continue;
      const bar = document.createElement("div");
      bar.className = "notes-img-align";
      bar.contentEditable = "false";
      for (const align of ["left", "center", "right"] as const) {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.align = align;
        button.title = ALIGN_LABELS[align];
        button.setAttribute("aria-label", ALIGN_LABELS[align]);
        button.innerHTML = ALIGN_ICONS[align];
        bar.appendChild(button);
      }
      wrapper.appendChild(bar);
      for (const side of SIDES) {
        const handle = document.createElement("div");
        handle.className = `notes-img-handle notes-img-handle-${side}`;
        handle.dataset.side = side;
        handle.contentEditable = "false";
        wrapper.appendChild(handle);
      }
    }
  };
  new MutationObserver(attach).observe(root, { childList: true, subtree: true });
  attach();

  let drag: { side: Side; img: HTMLImageElement; block: HTMLElement; startX: number; startWidth: number; aspect: number; maxWidth: number; factor: number } | null = null;

  // 정렬 단추: 그림 주소의 정렬 조각을 바꾼다.
  document.addEventListener(
    "pointerdown",
    (event) => {
      const button = event.target instanceof Element ? event.target.closest<HTMLElement>(".notes-img-align button") : null;
      if (!button) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const view = getView();
      const block = button.closest<HTMLElement>(".milkdown-image-block");
      const found = view && block ? imageBlockAt(view, block) : null;
      if (!view || !found) return;
      const src = withAlign(String(found.node.attrs.src), button.dataset.align as ImageAlign);
      view.dispatch(view.state.tr.setNodeMarkup(found.at, undefined, { ...found.node.attrs, src }));
    },
    true,
  );

  document.addEventListener(
    "pointerdown",
    (event) => {
      const handle = event.target instanceof Element ? event.target.closest<HTMLElement>(".notes-img-handle") : null;
      if (!handle || event.button !== 0) return;
      const wrapper = handle.parentElement;
      const img = wrapper?.querySelector("img");
      const block = handle.closest<HTMLElement>(".milkdown-image-block");
      if (!img || !block || !img.naturalWidth) return;
      // 편집기·블록 고르기·묶음 끌기가 이 누름을 받지 않게 한다.
      event.preventDefault();
      event.stopImmediatePropagation();
      const rect = img.getBoundingClientRect();
      drag = {
        side: handle.dataset.side as Side,
        img,
        block,
        startX: event.clientX,
        startWidth: rect.width,
        aspect: img.naturalHeight / img.naturalWidth,
        maxWidth: block.getBoundingClientRect().width,
        // 가운데 정렬은 양쪽이 함께 움직여 끄는 쪽 가장자리가 포인터를 따라가게 두 배로, 한쪽 정렬은 끄는 만큼만 바꾼다.
        factor: alignOf(img.getAttribute("src") ?? "") === "center" ? 2 : 1,
      };
      document.body.classList.add("notes-resizing");
    },
    true,
  );

  document.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    const grow = drag.side.endsWith("left") ? -dx : dx;
    // 한쪽 정렬에서 붙은 쪽 손잡이를 끌면 반대쪽(포인터 반대 방향)으로 자란다.
    const align = alignOf(drag.img.getAttribute("src") ?? "");
    const pinned = (align === "left" && drag.side.endsWith("left")) || (align === "right" && drag.side.endsWith("right"));
    const width = Math.max(MIN_WIDTH, Math.min(drag.maxWidth, drag.startWidth + (pinned ? -grow : grow) * drag.factor));
    drag.img.style.height = `${(width * drag.aspect).toFixed(2)}px`;
    drag.img.dataset.height = (width * drag.aspect).toFixed(2);
  });

  // 터치·펜에서 누르기가 취소돼도 pointerup 처럼 끝낸다(끝내지 않으면 손을 뗀 뒤에도 크기가 따라 바뀐다).
  const end = () => {
    const current = drag;
    drag = null;
    document.body.classList.remove("notes-resizing");
    const view = getView();
    if (!current || !view) return;
    // Crepe 가 그림을 칸에 맞출 때 남긴 원래 높이 기준의 배율로 저장한다(Crepe 아래 손잡이와 같은 값).
    const origin = Number(current.img.dataset.origin);
    const height = Number(current.img.dataset.height);
    if (!origin || !height) return;
    const ratio = Number((height / origin).toFixed(2));
    const found = imageBlockAt(view, current.block);
    if (found) view.dispatch(view.state.tr.setNodeMarkup(found.at, undefined, { ...found.node.attrs, ratio }));
  };
  document.addEventListener("pointerup", end);
  document.addEventListener("pointercancel", end);
}
