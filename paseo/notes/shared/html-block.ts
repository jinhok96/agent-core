/*
 * 메모의 ```html 코드 블록을 보기에서 실제로 그릴 때 쓰는 규칙. 휴대폰은 Paseo HtmlFrame, 데스크톱 편집기는 같은 규칙의 중첩 iframe(editor/html-preview.ts)으로 그린다.
 * 네트워크(fetch·XHR·WebSocket)는 막고, 스크립트·스타일·그림·글꼴은 아래 CDN 에서만 불러온다(차트 라이브러리용, 사용자가 허용함).
 */

export const HTML_RESOURCE_DOMAINS = ["https://cdn.jsdelivr.net/npm/", "https://unpkg.com/"];

/** 블록 높이 범위(px). HtmlFrame 기본값과 같다. 넘치면 블록 안에서 스크롤한다. */
export const HTML_HEIGHT = { min: 80, max: 1400 };

export function isHtmlBlock(lang: string) {
  return lang.trim().toLowerCase() === "html";
}

/**
 * 블록 앞에 붙이는 기본 모양: 글자색은 메모 글자색, 글꼴은 시스템 글꼴(브라우저 기본 명조체 대신). 블록의 스타일이 덮어쓴다.
 * color-scheme 을 바탕 밝기에 맞춘다. 웹에서 틀과 바깥의 color-scheme 이 다르면 틀 바탕이 불투명한 흰색·검은색으로 칠해진다.
 */
export function htmlBaseStyle(colors: { foreground: string; surface0: string }) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(colors.surface0);
  const [r, g, b] = m ? m.slice(1).map((v) => parseInt(v, 16) / 255) : [1, 1, 1];
  const scheme = 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5 ? "dark" : "light";
  return `<style>html{color-scheme:${scheme};color:${colors.foreground};font-family:-apple-system,BlinkMacSystemFont,system-ui,sans-serif}</style>`;
}

/** 데스크톱 편집기에서 html 블록을 그리는 틀과 편집기가 주고받는 메시지 표시. */
export const HTML_FRAME_SOURCE = "paseo-notes-html";
export const HTML_HOST_SOURCE = "paseo-notes-html-host";

const resources = HTML_RESOURCE_DOMAINS.join(" ");
/** 틀 페이지 정책. Paseo HtmlFrame 의 미리보기 정책(html-preview-csp.ts)에 CDN 을 더한 것과 같다. */
export const HTML_FRAME_POLICY = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' blob: ${resources}`,
  `style-src 'unsafe-inline' ${resources}`,
  `img-src data: blob: ${resources}`,
  `font-src data: ${resources}`,
  `media-src data: blob: ${resources}`,
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
  "object-src 'none'",
].join("; ");

/**
 * 편집기 서버의 /html-frame 이 내주는 빈 틀 페이지. 편집기 페이지의 CSP(script-src 'self')를 물려받지 않도록 srcdoc 대신 이 페이지를 띄운다.
 * 준비되면 부모에 알리고, 부모가 보낸 문서로 자신을 바꾼다(정책은 응답 헤더라 그대로 남는다).
 */
export const HTML_FRAME_PAGE = `<!doctype html><meta charset="utf-8"><script>addEventListener("message",function(e){var d=e.data;if(e.source!==parent||!d||d.source!=="${HTML_HOST_SOURCE}"||typeof d.html!=="string")return;document.open();document.write(d.html);document.close()});parent.postMessage({source:"${HTML_FRAME_SOURCE}",ready:true},"*")</script>`;

/** 원격 화면 편집기용 같은 틀. srcdoc 이라 정책을 응답 헤더 대신 meta 로 건다. */
export const HTML_FRAME_SRCDOC = HTML_FRAME_PAGE.replace('<meta charset="utf-8">', `$&<meta http-equiv="Content-Security-Policy" content="${HTML_FRAME_POLICY}">`);
