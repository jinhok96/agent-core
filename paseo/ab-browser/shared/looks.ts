import { z } from "zod";

/*
 * 화면 위 시안: 세션이 낸 시안(CSS 나 바꿔 끼울 HTML)을 진짜 페이지에 얹어 A·B·C 로 바꿔 보이고, 사용자가 하나를 고른다.
 * 서버(agent-browser eval)와 앱(webview)이 같은 코드를 페이지에 심는다. 코드는 고치지 않으므로 끝내면 원래 화면으로 돌아간다.
 */

const lookOption = z.object({
  name: z.string().min(1).max(40).describe("고를 때 보일 짧은 한국어 이름. 예: 「카드로」"),
  css: z.string().max(40_000).optional().describe("이 안에서만 얹을 CSS. 페이지의 진짜 선택자·CSS 변수를 쓰고, 유틸리티 클래스에 질 때만 !important 를 붙인다"),
  html: z
    .array(z.object({ selector: z.string().min(1), html: z.string().max(200_000) }))
    .max(40)
    .optional()
    .describe("selector 와 맞는 요소를 통째로 바꿔 보일 HTML(최상위 요소 하나). 그 요소의 outerHTML 을 읽어 고쳐 쓰면 진짜 스타일이 그대로 남는다"),
});
export type LookOption = z.infer<typeof lookOption>;

export const lookInput = {
  target: z.string().min(1).describe("시안이 바꾸는 부분을 감싼 요소의 CSS 선택자(지금 페이지에서 하나만 맞는 것)"),
  question: z.string().min(1).max(200).describe("무엇을 고르는지. 예: 「할 일 카드를 어느 모양으로 할까요?」"),
  options: z.array(lookOption).min(2).max(5).describe("순서대로 A, B, C … 안"),
};

/** 떠 있는 시안 한 벌. paths 는 채팅 카드(design_pick)로도 고를 수 있게 만든 시안 HTML 이다. */
export const pageLook = z.object({ id: z.string(), url: z.string(), agentId: z.string(), target: z.string(), question: z.string(), options: z.array(lookOption), paths: z.array(z.string()) });
export type PageLook = z.infer<typeof pageLook>;

export const lookLabel = (index: number) => String.fromCharCode(65 + index);

/**
 * 시안을 심는다(이미 심었으면 그대로 둔다). `window.__abLook.show(i)` 로 바꾸고 -1 은 지금 화면이다.
 * 페이지가 다시 그려 바꿔 끼운 자리가 사라지면 다시 끼운다. 스타일은 문서에 붙이지 않아(adoptedStyleSheets) 페이지의 스타일 태그와 섞이지 않는다.
 */
export const lookJs = (look: Pick<PageLook, "id" | "target" | "options">) => `((look) => {
  if (window.__abLook?.id === look.id) return;
  window.__abLook?.end();
  const all = (s) => { try { return [...document.querySelectorAll(s)].filter((e) => !e.closest("[data-ab-look]")); } catch { return []; } };
  const hide = new CSSStyleSheet(), extra = new CSSStyleSheet(); hide.replaceSync("[data-ab-look-off]{display:none!important}");
  let at = -1, put = [], timer = 0;
  const sheets = (list) => { document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter((s) => s !== hide && s !== extra), ...list]; };
  const clear = () => { for (const [el, copy] of put) { copy.remove(); el.removeAttribute("data-ab-look-off"); } put = []; };
  const build = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); const el = document.importNode(t.content, true).firstElementChild; el?.setAttribute("data-ab-look", ""); return el; };
  const apply = () => { clear(); const o = look.options[at]; if (!o) return sheets([]);
    extra.replaceSync(o.css || ""); sheets([hide, extra]);
    for (const { selector, html } of o.html || []) for (const el of all(selector)) { const copy = build(html); if (!copy) continue; el.after(copy); el.setAttribute("data-ab-look-off", ""); put.push([el, copy]); }
    eye.takeRecords(); };
  const eye = new MutationObserver(() => { if (at < 0 || timer) return; timer = setTimeout(() => { timer = 0; const o = look.options[at]; if (!o?.html?.length) return;
    const want = o.html.flatMap(({ selector }) => all(selector)); if (want.length !== put.length || want.some((el, i) => put[i][0] !== el || !put[i][1].isConnected || !el.hasAttribute("data-ab-look-off"))) apply(); }, 120); });
  eye.observe(document.documentElement, { childList: true, subtree: true });
  const box = () => { const found = all(look.target)[0]; if (!found) return null; const mine = put.filter(([el]) => el === found || el.contains(found) || found.contains(el)), swapped = mine.find(([el]) => el === found || el.contains(found));
    return (swapped ? swapped[1] : found).getBoundingClientRect(); };
  window.__abLook = { id: look.id, name: () => look.options[at] ? String.fromCharCode(65 + at) + "안 「" + look.options[at].name + "」" : "", show: (i) => { at = i; apply(); return !!all(look.target).length; },
    rect: () => { const r = box(); return r && { x: r.x, y: r.y, width: r.width, height: r.height }; },
    reach: () => { const r = box(); if (r && (r.top < 0 || r.bottom > innerHeight)) scrollBy({ top: r.height > innerHeight ? r.top - 16 : r.top - (innerHeight - r.height) / 2, behavior: "instant" }); },
    end: () => { eye.disconnect(); clearTimeout(timer); clear(); sheets([]); delete window.__abLook; } };
})(${JSON.stringify(look)})`;

/** 시안을 띄우기 전에 틀린 선택자·CSS·HTML 을 찾는다. JSON 글을 돌려준다. */
export const lookCheckJs = (look: Pick<PageLook, "target" | "options">) => `JSON.stringify(((look) => {
  const wrong = [], count = (s) => { try { return document.querySelectorAll(s).length; } catch { return -1; } };
  const n = count(look.target); if (n !== 1) wrong.push("target " + (n < 0 ? "선택자를 읽을 수 없습니다" : n ? "이 " + n + "개와 맞습니다. 하나만 맞게 좁히세요" : "과 맞는 요소가 없습니다"));
  look.options.forEach((o, i) => { const who = String.fromCharCode(65 + i) + "안 ";
    if (!o.css?.trim() && !o.html?.length) wrong.push(who + "에 css 도 html 도 없습니다");
    if (o.css) { const s = new CSSStyleSheet(); s.replaceSync(o.css); if (!s.cssRules.length) wrong.push(who + "css 를 읽을 수 없습니다");
      const walk = (rules) => { for (const r of rules) { if (r.cssRules && !r.selectorText) walk(r.cssRules); else if (r.selectorText && !o.html?.length && !count(r.selectorText.replace(/::?(hover|focus|focus-visible|focus-within|active|before|after|placeholder|marker)\\b/g, "") || "*")) wrong.push(who + "css 의 " + r.selectorText.slice(0, 80) + " 와 맞는 요소가 없습니다"); } };
      walk(s.cssRules); }
    for (const h of o.html || []) { const c = count(h.selector); if (c < 1) wrong.push(who + "html 의 " + h.selector.slice(0, 80) + (c ? " 선택자를 읽을 수 없습니다" : " 와 맞는 요소가 없습니다"));
      const t = document.createElement("template"); t.innerHTML = h.html.trim(); if (t.content.childElementCount !== 1) wrong.push(who + "html 은 최상위 요소가 하나여야 합니다"); } });
  const bg = [document.body, document.documentElement].map((e) => getComputedStyle(e).backgroundColor).find((c) => !/^rgba\\(.*, 0\\)$/.test(c)) || "#fff";
  return { wrong, url: location.href, bg, width: innerWidth, height: innerHeight };
})(${JSON.stringify(look)}))`;

/** i 번째 안을 보이고 그 자리를 돌려준다(시안 그림에서 잘라 쓸 자리). 바뀐 모습이 그려질 때까지 조금 기다린다. */
export const lookShowJs = (index: number) =>
  `(async () => { __abLook.show(${index}); __abLook.reach(); await new Promise((r) => setTimeout(r, 350)); return JSON.stringify(__abLook.rect()); })()`;
export const LOOK_END_JS = "window.__abLook?.end()";
