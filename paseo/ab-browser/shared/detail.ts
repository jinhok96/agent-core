import { SYSTEM_NAME } from "./design-system";
import { MADE_JS } from "./made";
import { PATH_JS } from "./page-path";

/** 페이지 안에서 요소의 이름·자리·붙여 넣을 상세 정보를 만드는 함수들. 고르기와 다시 요청이 같이 쓴다. */
export const DETAIL_JS = `
  ${PATH_JS}
  ${MADE_JS}
  const component = (el) => { const f = fiberOf(el); if (!f) return "";
    const file = (n) => { const s = n._debugSource; if (s) return s.fileName + ":" + s.lineNumber; const m = /(?:webpack-internal:\\/\\/\\/(?:\\([^)]*\\)\\/)?|\\/)(\\.?\\/?(?:src|app|apps|packages|components|pages)\\/[^\\s?:)]+\\.[jt]sx?)[^\\s:)]*:(\\d+)/.exec((n._debugStack?.stack ?? "").split("\\n").slice(1).join("\\n")); return m ? m[1] + ":" + m[2] : ""; };
    const at = file(f), names = owners(f).slice(0, 5).map((o) => o.name);
    return names.length ? names.join(" < ") + (at ? " (" + at + ")" : "") : at; };
  // 지금 보이는 테마. 다크 모드가 있는 페이지에서만 적는다(색을 정하거나 「너무 진해」라고 한 것이 어느 테마 이야기인지 알게).
  const theme = () => { for (const el of [document.documentElement, document.body]) { if (!el) continue;
      const m = /(?:^|\\s)(dark|light)(?:\\s|$)/i.exec([el.dataset.theme, el.dataset.mode, el.dataset.colorScheme, el.getAttribute("class")].filter(Boolean).join(" ")); if (m) return m[1].toLowerCase() === "dark" ? "다크" : "라이트"; }
    const key = document.styleSheets.length + ":" + location.href; let has = window.__abThemed?.key === key && window.__abThemed.has;
    if (window.__abThemed?.key !== key) { const scan = (rules) => [...rules].some((r) => (r.media && /prefers-color-scheme/.test(r.conditionText)) || /\\.dark(?![\\w-])|\\[data-(?:theme|mode|color-scheme)=["']?dark/.test(r.selectorText ?? "") || (r.cssRules?.length && scan(r.cssRules)));
      has = [...document.styleSheets].some((sheet) => { try { return scan(sheet.cssRules); } catch { return false; } }); window.__abThemed = { key, has }; }
    if (!has) return "";
    // 표시가 없으면 바탕색의 밝기로 본다.
    const pen = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d"); pen.fillStyle = "#fff"; pen.fillRect(0, 0, 1, 1);
    for (const el of [document.documentElement, document.body]) { pen.fillStyle = getComputedStyle(el).backgroundColor; pen.fillRect(0, 0, 1, 1); }
    const [r, g, b] = pen.getImageData(0, 0, 1, 1).data; return r * 0.299 + g * 0.587 + b * 0.114 < 110 ? "다크" : "라이트"; };
  const detail = (el) => { const path = pathTo(el);
    const count = (sel) => { try { const n = document.querySelectorAll(sel).length; return n === 1 ? "" : " (일치 " + n + "개)"; } catch { return ""; } };
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    const styles = ["display", "position", "width", "height", "color", "background-color", "font-size", "padding", "margin", "gap", "overflow"].map((k) => k + ": " + cs.getPropertyValue(k)).join("; ");
    const text = words(el);
    const who = identity(el);
    const copy = document.implementation.createHTMLDocument("").importNode(el, true), KEEP_OUT = "input:not([type=button], [type=submit], [type=reset], [type=checkbox], [type=radio])";
    // 입력 칸에 적은 것은 value 속성에 남는다(React). 비밀번호일 수 있어 요청 글에 싣지 않는다.
    for (const e of [copy, ...copy.querySelectorAll(KEEP_OUT)]) if (e.matches(KEEP_OUT)) e.removeAttribute("value");
    const html = copy.outerHTML.length > 600 ? copy.outerHTML.slice(0, 600) + "…" : copy.outerHTML;
    return ["[브라우저 요소] " + location.href, "element: " + name(el) + " (" + Math.round(r.width) + "×" + Math.round(r.height) + ")", "selector: " + path + count(path),
      component(el) ? "component: " + component(el) : "", who ? "what: " + who : "", rawOf(el) && systemUsed() ? "${SYSTEM_NAME.toLowerCase()}: ${SYSTEM_NAME} 컴포넌트가 아니라 직접 그린 것입니다(후보 " + rawOf(el) + ")" : "", text ? "text: " + text : "", theme() ? "theme: " + theme() : "", window.__abLook?.name() ? "look: 화면 위 시안 " + window.__abLook.name() + " 을 얹은 채 골랐습니다. 코드에는 아직 없는 모습입니다" : "", "styles: " + styles, "html: " + html].filter(Boolean).join("\\n"); };`;
