import type { PluginTheme } from "@getpaseo/plugin";
import { fileName } from "../shared/paths";

/*
 * Edit 승인 카드의 좌우 비교 프레임(HtmlFrame) 문서. RN 을 쓰지 않아 node 에서 바로 만들어 브라우저로 확인할 수 있다.
 * 줄 diff 는 여기서 계산하고, 문법 강조·접기·펼치기는 프레임 안 스크립트가 한다.
 */

/** eq: 같은 줄, chg: 바뀐 줄(왼쪽 지움·오른쪽 넣음 짝), del·ins: 한쪽에만 있는 줄. l·r 은 0부터 센 줄 번호. */
export type DiffRow = { k: "eq" | "chg" | "del" | "ins"; l: number | null; r: number | null };

/** 이 칸 수(가운데 바뀐 구간의 줄 수 곱)를 넘으면 LCS 를 하지 않고 통째로 지움·넣음으로 본다. */
const MAX_CELLS = 4_000_000;

/** 앞뒤 같은 줄을 떼고 가운데만 LCS 로 맞춘다. Edit 는 한 곳만 바꾸므로 가운데가 짧다. */
export function lineDiff(a: string[], b: string[]): DiffRow[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const ops: { k: "eq" | "del" | "ins"; l: number | null; r: number | null }[] = [];
  const n = endA - start;
  const m = endB - start;
  if (n > 0 && m > 0 && n * m <= MAX_CELLS) {
    // lcs[i][j]: a[start+i..endA) 와 b[start+j..endB) 의 LCS 길이.
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i][j] = a[start + i] === b[start + j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) ops.push({ k: "eq", l: start + i++, r: start + j++ });
      else if (j < m && (i === n || lcs[i][j + 1] >= lcs[i + 1][j])) ops.push({ k: "ins", l: null, r: start + j++ });
      else ops.push({ k: "del", l: start + i++, r: null });
    }
  } else {
    for (let i = start; i < endA; i++) ops.push({ k: "del", l: i, r: null });
    for (let j = start; j < endB; j++) ops.push({ k: "ins", l: null, r: j });
  }

  const rows: DiffRow[] = [];
  for (let i = 0; i < start; i++) rows.push({ k: "eq", l: i, r: i });
  // 이어진 지움·넣음 묶음은 앞에서부터 짝지어 같은 높이에 놓는다.
  for (let i = 0; i < ops.length; ) {
    if (ops[i].k === "eq") {
      rows.push(ops[i++] as DiffRow);
      continue;
    }
    const dels: number[] = [];
    const ins: number[] = [];
    while (i < ops.length && ops[i].k !== "eq") {
      const op = ops[i++];
      if (op.k === "del") dels.push(op.l!);
      else ins.push(op.r!);
    }
    for (let p = 0; p < Math.max(dels.length, ins.length); p++) {
      const l = dels[p] ?? null;
      const r = ins[p] ?? null;
      rows.push({ k: l !== null && r !== null ? "chg" : l !== null ? "del" : "ins", l, r });
    }
  }
  for (let i = endA; i < a.length; i++) rows.push({ k: "eq", l: i, r: endB + (i - endA) });
  return rows;
}

/** 끝 줄바꿈 하나는 빈 줄로 세지 않는다. 빈 파일은 줄이 없다. */
export function splitLines(text: string) {
  if (text === "") return [];
  return (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
}

export function diffStats(rows: DiffRow[]) {
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    if (row.k === "chg" || row.k === "del") removed++;
    if (row.k === "chg" || row.k === "ins") added++;
  }
  return { added, removed };
}

function isDark(color: string) {
  const hex = /^#([0-9a-f]{6})/i.exec(color)?.[1];
  if (!hex) return true;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b < 128;
}

/** highlight.js 토큰 색(github·github-dark 의 주요 색만). */
function tokenCss(dark: boolean) {
  const c = dark
    ? { kw: "#ff7b72", str: "#a5d6ff", com: "#8b949e", num: "#79c0ff", fn: "#d2a8ff", type: "#ffa657", tag: "#7ee787", attr: "#79c0ff" }
    : { kw: "#cf222e", str: "#0a3069", com: "#6e7781", num: "#0550ae", fn: "#8250df", type: "#953800", tag: "#116329", attr: "#0550ae" };
  return `.hljs-keyword,.hljs-doctag,.hljs-meta .hljs-keyword,.hljs-template-tag,.hljs-template-variable,.hljs-variable.language_{color:${c.kw}}
.hljs-string,.hljs-regexp,.hljs-meta .hljs-string{color:${c.str}}
.hljs-comment,.hljs-code,.hljs-formula{color:${c.com};font-style:italic}
.hljs-number,.hljs-literal,.hljs-built_in,.hljs-symbol,.hljs-attr,.hljs-property,.hljs-selector-attr,.hljs-selector-class,.hljs-variable{color:${c.num}}
.hljs-title,.hljs-title.function_,.hljs-title.class_{color:${c.fn}}
.hljs-type,.hljs-params,.hljs-meta,.hljs-selector-id{color:${c.type}}
.hljs-name,.hljs-tag,.hljs-selector-tag,.hljs-section,.hljs-bullet{color:${c.tag}}
.hljs-attribute{color:${c.attr}}`;
}

/** 확장자 그대로 highlight.js 언어 별칭으로 쓴다(ts·tsx·js·json·rs·py·md·yml·sh·css·html 등). */
function languageOf(filePath: string) {
  const name = fileName(filePath);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

const HLJS = "https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.11.1/highlight.min.js";
export const EDIT_DIFF_CSP = { resourceDomains: ["https://cdn.jsdelivr.net/npm/"] };

/** 프레임 안 스크립트. 문법 강조(없으면 글자 그대로) → 바뀐 줄 앞뒤 ctx 줄만 보이고, 접힌 줄을 누르면 펼친다. */
const SCRIPT = `
(function () {
  var D = JSON.parse(document.getElementById("data").textContent);
  function esc(s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  // 강조한 HTML 을 줄로 나눈다. 여러 줄에 걸친 span 은 줄 끝에서 닫고 다음 줄에서 다시 연다.
  function splitHtml(html) {
    var lines = [], open = [], cur = "", i = 0;
    while (i < html.length) {
      var ch = html[i];
      if (ch === "<") {
        var end = html.indexOf(">", i);
        var tag = html.slice(i, end + 1);
        if (tag[1] === "/") open.pop(); else open.push(tag);
        cur += tag; i = end + 1;
      } else if (ch === "\\n") {
        lines.push(cur + open.map(function () { return "</span>"; }).join(""));
        cur = open.join(""); i++;
      } else { cur += ch; i++; }
    }
    lines.push(cur);
    return lines;
  }
  function render(lines) {
    var text = lines.join("\\n");
    var h = window.hljs;
    if (lines.length && h && D.lang && h.getLanguage(D.lang)) {
      try { return splitHtml(h.highlight(text, { language: D.lang, ignoreIllegals: true }).value); } catch (e) {}
    }
    return lines.map(esc);
  }
  var A = render(D.a), B = render(D.b), rows = D.rows;
  var show = rows.map(function () { return false; });
  rows.forEach(function (row, i) {
    if (row.k === "eq") return;
    for (var j = Math.max(0, i - D.ctx); j <= Math.min(rows.length - 1, i + D.ctx); j++) show[j] = true;
  });
  var body = document.getElementById("rows");
  function cell(side, n, html) {
    if (n === null) return '<td class="n ' + side + ' none"></td><td class="c ' + side + ' none"></td>';
    return '<td class="n ' + side + '">' + (n + 1) + '</td><td class="c ' + side + '">' + (html || " ") + "</td>";
  }
  function draw() {
    var out = [];
    for (var i = 0; i < rows.length; ) {
      if (!show[i]) {
        var s = i;
        while (i < rows.length && !show[i]) i++;
        out.push('<tr class="fold" data-from="' + s + '" data-to="' + i + '"><td colspan="4">⋯ ' + (i - s) + "줄 펼치기</td></tr>");
        continue;
      }
      var r = rows[i++];
      out.push('<tr class="' + r.k + '">' + cell("l", r.l, r.l === null ? "" : A[r.l]) + cell("r", r.r, r.r === null ? "" : B[r.r]) + "</tr>");
    }
    body.innerHTML = out.join("");
  }
  body.addEventListener("click", function (e) {
    var tr = e.target.closest && e.target.closest("tr.fold");
    if (!tr) return;
    for (var j = +tr.dataset.from; j < +tr.dataset.to; j++) show[j] = true;
    draw();
  });
  draw();
  var first = body.querySelector("tr.chg,tr.del,tr.ins");
  if (first && document.documentElement.scrollHeight > window.innerHeight) first.scrollIntoView({ block: "center" });
})();
`;

/** 좌우 비교 문서(좁으면 위아래). before·after 는 파일 전체 텍스트, ctx 는 바뀐 줄 앞뒤로 보일 줄 수. */
export function editDiffDoc(input: { filePath: string; before: string; after: string; theme: PluginTheme; ctx?: number }) {
  const a = splitLines(input.before);
  const b = splitLines(input.after);
  const rows = lineDiff(a, b);
  const c = input.theme.colors;
  const code = input.theme.fontSize?.code ?? 12;
  const dark = isDark(c.surface0);
  const del = dark ? "rgba(248,81,73,0.16)" : "rgba(255,129,130,0.22)";
  const delNum = dark ? "rgba(248,81,73,0.28)" : "rgba(255,129,130,0.4)";
  const ins = dark ? "rgba(46,160,67,0.18)" : "rgba(105,218,128,0.25)";
  const insNum = dark ? "rgba(46,160,67,0.32)" : "rgba(105,218,128,0.45)";
  // </script> 가 데이터 안에 있어도 블록이 끝나지 않게 < 를 이스케이프한다.
  const data = JSON.stringify({ a, b, rows, lang: languageOf(input.filePath), ctx: input.ctx ?? 20 }).replace(/</g, "\\u003c");
  return `<style>
html,body{margin:0;background:${c.surface0};color:${c.foreground}}
table{width:100%;border-collapse:collapse;table-layout:fixed;font:${code}px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
col.n{width:44px}
td{vertical-align:top;padding:0 6px}
td.n{text-align:right;color:${c.foregroundMuted};user-select:none;font-size:${code - 1}px}
td.c{white-space:pre-wrap;overflow-wrap:anywhere}
td.r.n{border-left:1px solid ${c.border}}
tr.chg td.l.c,tr.del td.l.c{background:${del}}
tr.chg td.l.n,tr.del td.l.n{background:${delNum}}
tr.chg td.r.c,tr.ins td.r.c{background:${ins}}
tr.chg td.r.n,tr.ins td.r.n{background:${insNum}}
td.none{background:repeating-linear-gradient(135deg,transparent 0 4px,${c.border} 4px 5px)}
tr.fold td{background:${c.surface2};color:${c.foregroundMuted};cursor:pointer;padding:2px 8px;font-size:${code - 1}px}
tr.fold:hover td{color:${c.foreground}}
@media (max-width:560px){
/* 좁은 칸에서는 좌우로 나누지 않고 지운 줄 아래에 넣은 줄을 놓는다. */
table,tbody{display:block}
colgroup,tr.eq td.l,td.none{display:none}
tr{display:grid;grid-template-columns:40px minmax(0,1fr)}
tr.fold{grid-template-columns:1fr}
td.r.n{border-left:0}
}
${tokenCss(dark)}
</style>
<table><colgroup><col class="n"><col><col class="n"><col></colgroup><tbody id="rows"></tbody></table>
<script id="data" type="application/json">${data}</script>
<script src="${HLJS}"></script>
<script>${SCRIPT}</script>`;
}
