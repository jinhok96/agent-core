// KaTeX(263KB)를 편집기 첫 로딩에서 빼고 필요할 때 받는다. build.mjs 가 편집기 안의 `import katex from "katex"` 를 이 파일로 바꾼다.
// Crepe 는 katex.render·renderToString 을 동기로 부르므로, 받기 전에는 수식 원문을 글자로 보여 주고 다 받으면 그 자리를 다시 그린다.
// 수식이 든 문서는 main.ts 가 열기 전에 loadKatex 로 먼저 받아 둔다.
import type Katex from "katex";

type KatexOptions = Parameters<typeof Katex.render>[2];

let real: typeof Katex | null = null;
let loading: Promise<typeof Katex> | null = null;

export function loadKatex(): Promise<typeof Katex> {
  if (!loading) {
    loading = import("katex/dist/katex.mjs").then((m) => (real = m.default));
    loading.catch(() => (loading = null));
  }
  return loading;
}

/** 수식이 있을 수 있는 문서(인라인 $…$, $$ 블록, latex 코드 블록). */
export function mayHaveMath(text: string) {
  return text.includes("$") || /```\s*latex/i.test(text);
}

function render(code: string, dom: HTMLElement, options?: KatexOptions) {
  if (real) return real.render(code, dom, options);
  dom.textContent = code;
  void loadKatex().then((k) => k.render(code, dom, options), () => undefined);
}

function escape(text: string) {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
}

function renderToString(code: string, options?: KatexOptions) {
  if (real) return real.renderToString(code, options);
  void loadKatex().catch(() => undefined);
  return `<pre>${escape(code)}</pre>`;
}

export default { render, renderToString };
