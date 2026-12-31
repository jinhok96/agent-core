/*
 * 메모장 전용 마크다운 파서. 노션처럼 블록 단위로 그리고 고치기 위해, 블록마다 원문 줄 범위(start, end)를 남긴다.
 * CommonMark 전부가 아니라 메모에 쓰는 문법만 다룬다: 제목, 문단, 목록(할 일 포함), 인용·콜아웃, 코드, 구분선, 표.
 * 문단 안의 줄바꿈은 메모처럼 그대로 줄을 바꾼다.
 */

type Range = { start: number; end: number };

export type Block = Range &
  (
    | { type: "heading"; level: number; text: string }
    | { type: "paragraph"; text: string }
    | { type: "list"; ordered: boolean; number: number; task: boolean | null; indent: number; text: string }
    | { type: "quote"; callout: string | null; text: string }
    | { type: "code"; lang: string; code: string }
    | { type: "hr" }
    | { type: "table"; header: string[]; align: Align[]; rows: string[][] }
  );
export type Align = "left" | "center" | "right" | null;

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
// 닫는 `#` 는 앞에 공백이 있을 때만 뗀다(`## C#` 의 `#` 은 본문).
const HEADING = /^(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/;
const HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const LIST = /^(\s*)([-*+]|\d{1,9}[.)])(?:\s+(.*)|$)/;
// `\[ ]` 처럼 대괄호가 이스케이프돼 저장된 것(노션에서 붙여 넣은 할 일)도 할 일로 본다.
const TASK = /^\\?\[([ xX])\\?\](?:\s+(.*)|$)/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
// `\[!NOTE]` 처럼 이스케이프돼 저장된 것(예전 데스크톱 편집기)도 알림으로 본다.
const CALLOUT = /^\\?\[!(\w+)\]\s*(.*)$/;

function indentWidth(ws: string) {
  return ws.replace(/\t/g, "    ").length;
}

function isTableStart(lines: string[], i: number) {
  // 머리와 구분선 칸 수가 같아야 표다(`|` 든 문장 아래 `---` 구분선·빈 글머리를 표로 잘못 보지 않게).
  return (
    lines[i].includes("|") &&
    i + 1 < lines.length &&
    lines[i + 1].includes("-") &&
    TABLE_SEP.test(lines[i + 1]) &&
    splitRow(lines[i]).length === splitRow(lines[i + 1]).length
  );
}

function startsBlock(lines: string[], i: number) {
  const line = lines[i];
  return FENCE.test(line) || HEADING.test(line) || HR.test(line) || QUOTE.test(line) || LIST.test(line) || isTableStart(lines, i);
}

export function splitRow(line: string) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}

/** lines 를 블록으로 나눈다. offset 은 lines[0] 의 문서 안 줄 번호. */
export function parseBlocks(lines: string[], offset = 0): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  const push = (block: Block) => blocks.push({ ...block, start: block.start + offset, end: block.end + offset });
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i++;
      continue;
    }
    const start = i;
    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1];
      let j = i + 1;
      while (j < lines.length && !(lines[j].trim().startsWith(mark[0].repeat(mark.length)) && lines[j].trim().replace(/[`~]/g, "") === "")) j++;
      const code = lines.slice(i + 1, j).join("\n");
      i = Math.min(j + 1, lines.length);
      push({ type: "code", lang: fence[2], code, start, end: i });
      continue;
    }
    if (HR.test(line)) {
      i++;
      push({ type: "hr", start, end: i });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      i++;
      push({ type: "heading", level: heading[1].length, text: heading[2] ?? "", start, end: i });
      continue;
    }
    if (isTableStart(lines, i)) {
      const header = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c): Align => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : null));
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) rows.push(splitRow(lines[i++]));
      push({ type: "table", header, align, rows, start, end: i });
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) body.push(QUOTE.exec(lines[i++])![1]);
      const callout = CALLOUT.exec(body[0] ?? "");
      if (callout) body[0] = callout[2];
      const text = (callout && body[0] === "" ? body.slice(1) : body).join("\n");
      push({ type: "quote", callout: callout ? callout[1].toLowerCase() : null, text, start, end: i });
      continue;
    }
    const item = LIST.exec(line);
    if (item) {
      const width = indentWidth(item[1]);
      let rest = item[3] ?? "";
      const task = TASK.exec(rest);
      if (task) rest = task[2] ?? "";
      const body = [rest];
      i++;
      // 더 들여 쓴 다음 줄은 같은 항목의 이어지는 줄로 본다.
      while (i < lines.length && lines[i].trim() !== "" && !LIST.test(lines[i]) && indentWidth(/^\s*/.exec(lines[i])![0]) > width) body.push(lines[i++].trim());
      const marker = item[2];
      const ordered = /\d/.test(marker);
      push({
        type: "list",
        ordered,
        number: ordered ? parseInt(marker, 10) : 0,
        task: task ? task[1] !== " " : null,
        indent: Math.min(6, Math.floor(width / 2)),
        text: body.join("\n"),
        start,
        end: i,
      });
      continue;
    }
    const body = [line];
    i++;
    while (i < lines.length && lines[i].trim() !== "" && !startsBlock(lines, i)) body.push(lines[i++]);
    push({ type: "paragraph", text: body.join("\n"), start, end: i });
  }
  return blocks;
}

/** 목록 항목 줄에서 Enter 로 다음 항목을 만들 때 앞에 붙일 표시. 목록이 아니면 null. */
export function nextListPrefix(line: string): string | null {
  const item = LIST.exec(line);
  if (!item) return null;
  const marker = /\d/.test(item[2]) ? `${parseInt(item[2], 10) + 1}${item[2].slice(-1)}` : item[2];
  const task = TASK.test(item[3] ?? "") ? "[ ] " : "";
  return `${item[1]}${marker} ${task}`;
}

/** 목록 항목 줄의 표시(들여쓰기·글머리·체크 칸과 뒤 공백) 길이. 목록이 아니면 null. */
export function listPrefixLength(line: string): number | null {
  const m = /^(\s*(?:[-*+]|\d{1,9}[.)])(?:\s+|$)(?:\[[ xX]\](?:\s+|$))?)/.exec(line);
  return m ? m[1].length : null;
}

/** 표시만 있고 내용이 없는 목록 항목인지(`- `, `1. `, `- [ ] `). */
export function isEmptyListItem(line: string) {
  const item = LIST.exec(line);
  if (!item) return false;
  const rest = item[3] ?? "";
  return rest.trim() === "" || /^\[[ xX]\]\s*$/.test(rest);
}

/** 줄 앞의 블록 표시(#, -, 1., >, - [ ])를 떼어 문단으로 되돌린다. 뗄 것이 없으면 null. */
export function stripMarker(line: string): string | null {
  const heading = /^#{1,6}\s+/.exec(line);
  if (heading) return line.slice(heading[0].length);
  const item = LIST.exec(line);
  if (item) {
    const rest = item[3] ?? "";
    const task = TASK.exec(rest);
    // 할 일은 먼저 일반 항목으로, 그다음 문단으로 되돌린다.
    if (task) return `${item[1]}${item[2]} ${task[2] ?? ""}`;
    return item[1] ? `${item[1].slice(2)}${item[2]} ${rest}` : rest;
  }
  const quote = /^\s{0,3}>\s?/.exec(line);
  if (quote) return line.slice(quote[0].length);
  return null;
}

/** 할 일 항목의 체크 상태를 뒤집은 줄. */
export function toggleTaskLine(line: string) {
  return line.replace(/^(\s*(?:[-*+]|\d{1,9}[.)])\s+)\[([ xX])\]/, (_m, head: string, mark: string) => `${head}[${mark === " " ? "x" : " "}]`);
}

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "bold" | "italic" | "strike" | "highlight"; children: Inline[] }
  | { kind: "link"; href: string; children: Inline[] }
  | { kind: "image"; src: string; alt: string };

/** 탭 제목·검색에 쓸 평문. */
export function plainText(nodes: Inline[]): string {
  return nodes.map((n) => (n.kind === "text" || n.kind === "code" ? n.text : n.kind === "image" ? n.alt : plainText(n.children))).join("");
}
