import { Platform } from "react-native";
import { reportUse } from "./web";

/*
 * 확대한 이미지를 닫지 않고 같은 대화(작성창이면 그 작성창)의 앞뒤 이미지로 넘긴다(웹·데스크톱 전용).
 * Paseo 확대 화면(components/attachment-lightbox.tsx)은 이미지 하나만 받고 메시지마다 따로 뜬다. 그래서 다음 이미지의 썸네일을 눌러
 * 새 확대 화면을 위에 띄우고, 이미지가 그려진 뒤 앞 화면을 닫는다(사이에 대화가 비치지 않는다). 같은 메시지면 한 화면이 이미지만 바꾼다.
 * 긴 대화는 화면 밖의 옛 메시지를 그리지 않는다. 넘길 때 그 이미지 자리로 대화를 옮겨 그 위의 메시지도 그려지게 하고,
 * 그런 대화에서는 전체 개수를 알 수 없으므로 「3 / 8」 을 보이지 않는다.
 * 아래에는 지금 넘길 수 있는 이미지를 작게 늘어놓아 바로 고르게 한다.
 */

interface Style {
  cssText: string;
  visibility: string;
  opacity: string;
  outlineColor: string;
}
interface Node {
  tagName: string;
  isConnected: boolean;
  parentElement: Node | null;
  style: Style;
  textContent: string | null;
  innerHTML: string;
  src?: string;
  complete?: boolean;
  naturalWidth?: number;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  closest(selector: string): Node | null;
  querySelector(selector: string): Node | null;
  querySelectorAll(selector: string): ArrayLike<Node>;
  getBoundingClientRect(): { width: number };
  appendChild(node: Node): void;
  addEventListener(type: string, listener: (event: UiEvent) => void): void;
  scrollIntoView(options: { block: "nearest"; inline?: "center" }): void;
  click(): void;
  remove(): void;
}
interface UiEvent {
  target: Node | null;
  key?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}
type Listen = (type: string, listener: (event: UiEvent) => void, capture: boolean) => void;
declare const document: { body: Node; createElement(tag: string): Node; querySelectorAll(selector: string): ArrayLike<Node>; addEventListener: Listen; removeEventListener: Listen };
declare const window: { addEventListener: Listen; removeEventListener: Listen };
declare function requestAnimationFrame(run: () => void): number;
declare const MutationObserver: new (run: () => void) => { observe(node: Node, options: { childList: boolean; subtree: boolean }): void; disconnect(): void };

const BACKDROP = '[data-testid="attachment-lightbox-backdrop"]';
const IMAGE = '[data-testid="attachment-lightbox-image"] img, img[data-testid="attachment-lightbox-image"]';
const CANVAS = '[data-testid="attachment-lightbox-canvas"]';
const SCOPE = '[data-testid="agent-chat-scroll"], [data-testid="message-input-root"]';
const BUTTON = 'button, [role="button"]';
/** 화면에 그리지 않는 옛 메시지가 있는 대화의 줄(agent-stream/strategy-web.tsx). */
const VIRTUAL_ROW = "[data-history-row-id][data-index]";

const STRIP =
  "position:absolute;left:50%;bottom:16px;transform:translateX(-50%);box-sizing:border-box;max-width:min(calc(100% - 32px),720px);display:flex;gap:8px;padding:8px;overflow-x:auto;scrollbar-width:none;border-radius:10px;background:rgba(24,24,27,.85);pointer-events:auto";
const SMALL = "flex:0 0 auto;width:60px;height:40px;padding:0;border:0;border-radius:4px;overflow:hidden;background:rgba(255,255,255,.08);cursor:pointer;outline:2px solid transparent;outline-offset:1px";

const list = (root: { querySelectorAll(selector: string): ArrayLike<Node> }, selector: string) => Array.from(root.querySelectorAll(selector));
/** 답변의 이미지는 img 자신이, 다른 곳은 img 를 감싼 단추가 누를 자리다. */
const isImage = (button: Node) => button.tagName === "IMG" || button.querySelector("img") !== null;
const backdrops = () => list(document, BACKDROP);
/** 맨 위에 뜬 확대 화면에 그려진 이미지 주소. 아직이면 null. */
const shownImage = () => {
  const image = list(document, IMAGE).at(-1);
  return image?.complete && image.naturalWidth ? (image.src ?? null) : null;
};

/** 조건이 맞을 때까지 프레임마다 본다(최대 ms). */
function whenShown(ready: () => boolean, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  return new Promise((done) => {
    const look = () => (ready() ? done(true) : Date.now() > until ? done(false) : void requestAnimationFrame(look));
    look();
  });
}

export function startImageNav(): () => void {
  if (Platform.OS !== "web") return () => {};
  let close: (() => void) | null = null;

  const open = (first: Node, scope: Node) => {
    close?.();
    // 보낸 이미지·작성창 이미지의 단추 이름은 확대 화면의 이름과 같다(composer.attachments.openImage).
    const label = list(document, CANVAS).at(-1)?.getAttribute("aria-label");
    const thumbs = () =>
      list(scope, BUTTON).filter((b) => (isImage(b) && b.closest('[data-testid="assistant-message"]')) || (label && b.getAttribute("aria-label") === label));
    let current = first;
    let moving = false;

    const layer = document.createElement("div");
    layer.setAttribute("data-db-image-nav", "");
    layer.style.cssText = "position:fixed;inset:0;z-index:2147483000;pointer-events:none;color:#fff;font:500 13px/20px system-ui,-apple-system,sans-serif";
    const arrow = (side: "left" | "right", name: string, path: string) => {
      const b = document.createElement("button");
      b.setAttribute("aria-label", name);
      b.setAttribute("title", name);
      b.style.cssText = `position:absolute;${side}:16px;top:50%;width:40px;height:40px;margin-top:-20px;padding:0;border:0;border-radius:20px;display:flex;align-items:center;justify-content:center;background:rgba(63,63,70,.85);color:#fff;cursor:pointer;pointer-events:auto`;
      b.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
      // 확대 화면의 포커스를 뺏지 않는다(Esc 로 닫기).
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        step(side === "left" ? -1 : 1);
      });
      layer.appendChild(b);
      return b;
    };
    const prev = arrow("left", "이전 이미지 (←)", "m15 18-6-6 6-6");
    const next = arrow("right", "다음 이미지 (→)", "m9 18 6-6-6-6");
    const count = document.createElement("div");
    count.setAttribute("aria-live", "polite");
    count.style.cssText = "position:absolute;left:50%;top:16px;transform:translateX(-50%);padding:4px 12px;border-radius:14px;background:rgba(63,63,70,.85);font-variant-numeric:tabular-nums";
    layer.appendChild(count);
    const strip = document.createElement("div");
    strip.style.cssText = STRIP;
    layer.appendChild(strip);
    document.body.appendChild(layer);
    let small = new Map<Node, Node>();
    const drawStrip = (all: Node[]) => {
      const old = small;
      small = new Map();
      for (const thumb of all) {
        const src = (thumb.tagName === "IMG" ? thumb : thumb.querySelector("img"))?.src;
        let b = old.get(thumb);
        if (!b) {
          b = document.createElement("button");
          b.style.cssText = SMALL;
          const image = document.createElement("img");
          image.style.cssText = "display:block;width:100%;height:100%;object-fit:cover;object-position:top";
          image.setAttribute("alt", "");
          b.appendChild(image);
          b.addEventListener("mousedown", (e) => e.preventDefault());
          b.addEventListener("click", (e) => (e.stopPropagation(), void go(thumb)));
        }
        const image = b.querySelector("img");
        if (image && src && image.src !== src) image.src = src;
        b.setAttribute("aria-label", `${small.size + 1}번째 이미지`);
        if (thumb === current) b.setAttribute("aria-current", "true");
        b.style.opacity = thumb === current ? "1" : ".55";
        b.style.outlineColor = thumb === current ? "#fff" : "transparent";
        strip.appendChild(b);
        small.set(thumb, b);
      }
      for (const [thumb, b] of old) if (!small.has(thumb)) b.remove();
      strip.style.visibility = all.length > 1 ? "visible" : "hidden";
      small.get(current)?.scrollIntoView({ block: "nearest", inline: "center" });
    };

    const draw = () => {
      const all = thumbs();
      const at = all.indexOf(current);
      prev.style.visibility = at > 0 ? "visible" : "hidden";
      next.style.visibility = at >= 0 && at < all.length - 1 ? "visible" : "hidden";
      count.textContent = `${at + 1} / ${all.length}`;
      count.style.visibility = all.length > 1 && !scope.querySelector(VIRTUAL_ROW) ? "visible" : "hidden";
      drawStrip(all);
    };
    const step = (by: 1 | -1) => {
      const all = thumbs();
      const target = all.includes(current) && all[all.indexOf(current) + by];
      if (target) void go(target);
    };
    const go = async (target: Node) => {
      if (moving || target === current || !target.isConnected) return;
      moving = true;
      const before = backdrops();
      const was = shownImage();
      target.scrollIntoView({ block: "nearest" });
      target.click();
      current = target;
      // 새 화면의 이미지가 그려지면 앞 화면을 닫는다. 불러오지 못하는 이미지여도 멈추지 않는다.
      await whenShown(() => (backdrops().length > before.length || shownImage() !== was) && shownImage() !== null, 1500);
      if (backdrops().length > before.length) before.forEach((b) => b.click());
      moving = false;
      draw();
      reportUse("dispatch-board", "image-nav");
    };
    const onKey = (e: UiEvent) => {
      if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      e.preventDefault();
      e.stopPropagation();
      step(e.key === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", onKey, true);
    const observer = new MutationObserver(() => {
      if (!moving && !backdrops().length) close?.();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    close = () => {
      close = null;
      observer.disconnect();
      window.removeEventListener("keydown", onKey, true);
      layer.remove();
    };
    draw();
  };

  const onClick = (event: UiEvent) => {
    const button = event.target?.closest?.(BUTTON);
    const scope = button?.closest(SCOPE);
    if (!button || !scope || close || backdrops().length) return;
    if (!isImage(button) && !/이미지|image/i.test(button.getAttribute("aria-label") ?? "")) return;
    void whenShown(() => list(document, CANVAS).length > 0, 1000).then((shown) => shown && !close && button.isConnected && open(button, scope));
  };
  document.addEventListener("click", onClick, true);
  return () => {
    document.removeEventListener("click", onClick, true);
    close?.();
  };
}
