import { pixels } from "./motion";

/*
 * 고치기 전 모습. 요소를 고른 순간 그 둘레까지 찍어 두고, 보낸 지적을 확인할 때 같은 자리에 겹쳐 보이거나 지금 모습과 견준다.
 * 찍는 동안에는 번호 핀을 감추고 마우스 올림 모양이 남지 않게 잠깐 포인터를 끊는다.
 */

type Rect = { x: number; y: number; width: number; height: number };
/** 찍은 그림과 요소 왼쪽 위에서 그림까지의 거리(페이지 CSS px). sig·y 는 그때의 마크업·자리·스타일(sigJs). */
export type Before = { src: string; dx: number; dy: number; width: number; height: number; sig: string; y: number };
type Shot = { toDataURL(): string; isEmpty(): boolean };
export interface ShotPage {
  run(code: string): Promise<unknown>;
  capture(rect: Rect): Promise<Shot>;
  /** 포인터가 페이지를 떠난 것으로 알린다. */
  leave(): void;
}

const AROUND = 32;
export const CLEAN = "__abClean";

/** 짚은 요소의 자리(페이지 CSS px)와 화면 크기. */
export const whereJs = (el: "__abPicked" | "__abReview") => `(() => { const el = window.${el}; if (!el || !el.isConnected) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, W: innerWidth, H: innerHeight }; })()`;
/**
 * 요소의 마크업(class·글)과 자리, 둘레와 안쪽 요소의 계산된 스타일을 뭉친 값. 픽셀로는 안 보이는 고침(올림 색, 옮긴 자리, 옅은 색)을 알아챈다.
 * y 는 페이지 맨 위에서의 자리로, 위쪽 다른 것이 커져 밀리기만 해도 달라지므로 따로 준다. hot 은 포인터가 페이지 위에 있는지. 올림 모양이 섞여 다르게 나올 수 있고, 그때 찍으면 쓰던 페이지가 끊긴다.
 */
export const sigJs = (el: "__abPicked" | "__abReview") => `(() => { const el = window.${el}; if (!el || !el.isConnected) return null;
  const c = el.cloneNode(true); for (const n of [c, ...c.querySelectorAll("*")]) for (const a of [...n.attributes]) if (/^(id|for|tabindex|aria-|data-)/.test(a.name)) n.removeAttribute(a.name);
  const up = []; for (let p = el.parentElement, i = 0; p && i < 3; p = p.parentElement, i++) up.push(p.getAttribute("class"));
  const r = el.getBoundingClientRect(), above = el.previousElementSibling?.getBoundingClientRect().bottom ?? el.parentElement?.getBoundingClientRect().y ?? 0, at = [r.x + scrollX, r.y - above, r.width, r.height].map(Math.round);
  const P = ["color", "background-color", "background-image", "border-color", "border-width", "border-radius", "box-shadow", "opacity", "transform", "display", "font-size", "font-weight", "line-height", "gap", "padding", "margin", "width", "height", "fill", "stroke"];
  const look = [el.parentElement, el, ...[...el.querySelectorAll("*")].slice(0, 40)].map((n) => { if (!n) return ""; const s = getComputedStyle(n); return P.filter((k) => n !== el.parentElement || !/^(width|height)$/.test(k)).map((k) => s.getPropertyValue(k)).join(); });
  const all = [c.outerHTML, up, at, look].join("|"); let h = 5381; for (let i = 0; i < all.length; i++) h = ((h * 33) ^ all.charCodeAt(i)) >>> 0;
  return { sig: h + "." + all.length, y: Math.round(r.y + scrollY), hot: document.documentElement.matches(":hover") }; })()`;

// 전환을 끊으면 올림 색에서 돌아오던 중이어도 곧바로 원래 색이 된다.
const CLEAN_JS = `(() => { window.${CLEAN}?.(); const s = document.createElement("style"); s.textContent = "[data-ab-pin]{visibility:hidden!important}html,html *,html *::before,html *::after{pointer-events:none!important;transition:none!important;scrollbar-color:transparent transparent!important}"; document.documentElement.append(s);
  const end = window.${CLEAN} = () => { clearTimeout(t); s.remove(); if (window.${CLEAN} === end) delete window.${CLEAN}; }, t = setTimeout(end, 1500); end.sheet = s; })()`;
/** 올림이 풀리고 그 모습이 그려질 때까지 기다린다(보통 0.05초, 길어도 0.2초). */
const calmJs = (el: string) => `new Promise((done) => { const began = performance.now(), hot = () => !!window.${el}?.matches(":hover");
  const look = () => hot() && performance.now() - began < 200 ? requestAnimationFrame(look) : requestAnimationFrame(() => requestAnimationFrame(() => done(true))); setTimeout(look, 30); })`;
const restoreJs = `window.${CLEAN} && window.${CLEAN}()`;

type Where = Rect & { W: number; H: number };

/** 마우스를 올린 모양이 풀린 상태에서 work 를 한다. */
export async function calmly<T>(page: Pick<ShotPage, "run" | "leave">, el: "__abPicked" | "__abReview" | "__abNext", work: () => Promise<T>): Promise<T> {
  await page.run(CLEAN_JS);
  try {
    page.leave();
    await page.run(calmJs(el));
    return await work();
  } finally {
    void page.run(restoreJs).catch(() => {});
  }
}

/** 요소를 둘레까지 찍는다. like 를 주면 요소에서 같은 거리·크기만큼 찍고, 화면에 다 들어오지 않으면 null. */
export function shoot(page: ShotPage, el: "__abPicked" | "__abReview", like?: Before): Promise<Before | null> {
  return calmly(page, el, async () => {
    const now = (await page.run(sigJs(el))) as { sig: string; y: number } | null;
    const at = (await page.run(whereJs(el))) as Where | null;
    if (!now || !at) return null;
    // 부드러운 스크롤이나 배치가 끝나기 전이라 소수 자리가 남을 수 있어 정수로 맞춘다.
    const left = Math.round(like ? at.x + like.dx : Math.max(0, at.x - AROUND));
    const top = Math.round(like ? at.y + like.dy : Math.max(0, at.y - AROUND));
    const width = like ? like.width : Math.round(Math.min(at.W, at.x + at.width + AROUND)) - left;
    const height = like ? like.height : Math.round(Math.min(at.H, at.y + at.height + AROUND)) - top;
    if (width < 4 || height < 4 || left < 0 || top < 0 || left + width > at.W || top + height > at.H) return null;
    const shot = await page.capture({ x: left, y: top, width, height });
    return shot.isEmpty() ? null : { src: shot.toDataURL(), dx: left - at.x, dy: top - at.y, width, height, sig: now.sig, y: now.y };
  });
}

/** 두 모습이 같은지. 흰색과 gray-50 처럼 옅은 차이(합 15)도 다르게 본다. 찍은 자리가 정수로 맞춰지며 1px 안에서 어긋난 만큼은 밀어서 견준다. */
export async function sameLook(a: Before, b: Before): Promise<boolean> {
  const [one, two] = await Promise.all([pixels(a.src), pixels(b.src)]);
  if (one.w !== two.w || one.h !== two.h) return false;
  const scale = one.w / a.width;
  const x = Math.round((a.dx - b.dx) * scale);
  const y = Math.round((a.dy - b.dy) * scale);
  let off = 0;
  for (let j = Math.max(0, -y); j < Math.min(one.h, one.h - y); j++)
    for (let i = Math.max(0, -x); i < Math.min(one.w, one.w - x); i++) {
      const p = (j * one.w + i) * 4;
      const q = ((j + y) * one.w + i + x) * 4;
      if (Math.abs(one.data[p] - two.data[q]) + Math.abs(one.data[p + 1] - two.data[q + 1]) + Math.abs(one.data[p + 2] - two.data[q + 2]) >= 6 && ++off > 8) return false;
    }
  return true;
}
