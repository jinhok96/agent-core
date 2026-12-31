import { HTML_FRAME_SOURCE, HTML_FRAME_SRCDOC, HTML_HEIGHT, HTML_HOST_SOURCE, htmlBaseStyle, isHtmlBlock } from "../shared/html-block";

/*
 * ```html 코드 블록 미리보기(데스크톱 편집기). 편집기 iframe 안이라 React 의 HtmlFrame 을 못 쓰므로 같은 규칙의 중첩 iframe 으로 그린다:
 * sandbox 는 allow-scripts 만(저장소·쿠키·팝업·폼·부모 접근 없음), 정책은 편집기 서버 /html-frame 응답 헤더(shared/html-block.ts)로 네트워크를 막고 CDN 만 허용, 높이는 내용에 맞춘다.
 * Crepe 는 미리보기를 DOMPurify 로 거르며 iframe 을 지우므로, 원문을 data 속성에 담은 빈 자리를 넘기고 그 자리가 문서에 붙으면 iframe 을 넣는다.
 * 틀이 준비됐다고 알리면 원문 문서를 보낸다.
 */

/** 틀 안에서 내용 높이를 재어 부모에 알린다. 최대 높이를 넘으면 틀 안에서 스크롤한다. */
const MEASURE = `(function(){var max=${HTML_HEIGHT.max},last=-1;function measure(){var d=document.documentElement,b=document.body;var h=Math.ceil(Math.max(d.getBoundingClientRect().height,b?b.scrollHeight:0));d.style.overflow=h>max?"auto":"hidden";if(h===last)return;last=h;parent.postMessage({source:"${HTML_FRAME_SOURCE}",height:h},"*")}addEventListener("DOMContentLoaded",function(){var ro=new ResizeObserver(measure);ro.observe(document.documentElement);if(document.body)ro.observe(document.body);measure()});addEventListener("load",measure)})();`;

/** 틀마다 보낼 문서. */
const documents = new WeakMap<HTMLIFrameElement, string>();
/** 블록마다 마지막으로 잰 높이. 글자를 칠 때마다 틀을 새로 만들므로 이 높이로 시작해 블록이 덜컥거리지 않게 한다. 열쇠는 Crepe 의 미리보기 칸. */
const lastHeight = new WeakMap<Element, number>();

/** Crepe CodeMirror renderPreview 에서 부른다. html 블록이 아니면 null. */
export function htmlPreview(language: string, content: string) {
  if (!isHtmlBlock(language) || !content.trim()) return null;
  return `<div class="notes-html" data-notes-html="${encodeURIComponent(content)}"></div>`;
}

function mount(slot: HTMLElement, colors: { foreground: string; surface0: string }) {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.title = "HTML 미리보기";
  frame.style.height = `${(slot.parentElement && lastHeight.get(slot.parentElement)) ?? HTML_HEIGHT.min}px`;
  documents.set(
    frame,
    `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><script>${MEASURE}</script>${htmlBaseStyle(colors)}${decodeURIComponent(slot.dataset.notesHtml ?? "")}`,
  );
  // 원격 화면의 편집기(srcdoc, 정책 없음)에는 /html-frame 이 없어 같은 틀을 srcdoc 으로 넣고 정책은 meta 로 건다.
  if ("__notesAsk" in window) frame.srcdoc = HTML_FRAME_SRCDOC;
  else frame.src = "/html-frame";
  slot.append(frame);
}

/** 문서에 붙는 html 미리보기 자리에 틀을 넣고, 틀에 문서를 보내고, 틀이 알려 주는 높이를 맞춘다. 색은 지금 테마를 부를 때마다 읽는다. */
export function installHtmlPreview(root: HTMLElement, colors: () => { foreground: string; surface0: string }) {
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        const slots = node.matches(".notes-html") ? [node] : node.querySelectorAll<HTMLElement>(".notes-html");
        for (const slot of slots) if (!slot.querySelector("iframe")) mount(slot, colors());
      }
    }
  }).observe(root, { childList: true, subtree: true });

  window.addEventListener("message", (event) => {
    const data = event.data as { source?: string; ready?: unknown; height?: unknown };
    if (data?.source !== HTML_FRAME_SOURCE) return;
    const frame = [...root.querySelectorAll<HTMLIFrameElement>(".notes-html iframe")].find((f) => f.contentWindow === event.source);
    if (!frame) return;
    if (data.ready === true) {
      frame.contentWindow?.postMessage({ source: HTML_HOST_SOURCE, html: documents.get(frame) ?? "" }, "*");
      return;
    }
    if (typeof data.height !== "number") return;
    const height = Math.min(HTML_HEIGHT.max, Math.max(HTML_HEIGHT.min, data.height));
    frame.style.height = `${height}px`;
    const panel = frame.parentElement?.parentElement;
    if (panel) lastHeight.set(panel, height);
  });
}
