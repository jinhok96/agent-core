/*
 * 슬랙·노션처럼 서식이 있는 곳에서 복사한 글을 마크다운으로 붙여 넣는다.
 * 클립보드의 text/html 을 제목·굵게·기울임·취소선·코드·링크·목록·인용·줄바꿈만 살려 마크다운으로 옮긴다.
 * 서식 태그가 없는 HTML(코드 편집기 복사 등)은 브라우저 기본 붙여넣기(text/plain)에 맡긴다.
 */

import { Platform } from "react-native";

// 이 모듈이 쓰는 DOM 전역만 선언한다(플러그인은 DOM 라이브러리 없이 타입 검사한다).
interface DomNode {
  nodeType: number;
  textContent: string | null;
  childNodes: ArrayLike<DomNode>;
}
interface DomElement extends DomNode {
  tagName: string;
  children: ArrayLike<DomElement>;
  style: { fontWeight: string; fontStyle: string };
  getAttribute(name: string): string | null;
  type?: string;
  checked?: boolean;
}
interface PasteEvent {
  clipboardData: { getData(type: string): string } | null;
  preventDefault(): void;
}
interface PasteTarget {
  addEventListener(type: "paste", listener: (event: PasteEvent) => void): void;
  removeEventListener(type: "paste", listener: (event: PasteEvent) => void): void;
}
declare const DOMParser: new () => { parseFromString(html: string, type: "text/html"): { body: DomElement } };
declare const document: { execCommand(command: "insertText", ui: boolean, value: string): boolean };

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;
const FORMAT = /<(h[1-6]|strong|b|em|i|s|del|strike|code|pre|a|ul|ol|li|blockquote)[\s>]/i;
const SKIP = new Set(["HEAD", "STYLE", "SCRIPT", "META", "TITLE", "TEMPLATE"]);
const BLOCK = new Set(["P", "DIV", "SECTION", "ARTICLE", "HEADER", "FOOTER", "MAIN", "TABLE", "TR", "FIGURE"]);

function onPaste(event: PasteEvent) {
  const markdown = clipboardMarkdown(event.clipboardData?.getData("text/html") ?? "");
  if (markdown === null) return;
  // insertText 는 input 이벤트를 내므로 TextInput 의 onChangeText 와 실행 취소(⌘Z)가 그대로 동작한다.
  // 넣지 못했으면 기본 붙여넣기에 맡긴다(막아 두면 아무것도 들어가지 않는다).
  if (document.execCommand("insertText", false, markdown)) event.preventDefault();
}

/** 입력칸을 감싼 View 의 ref. 안쪽 입력칸에서 올라오는 붙여넣기를 마크다운으로 바꾼다(웹·데스크톱만). */
export function pasteMarkdown(node: unknown) {
  const target = node as PasteTarget | null;
  if (Platform.OS !== "web" || !target?.addEventListener) return;
  target.addEventListener("paste", onPaste);
  return () => target.removeEventListener("paste", onPaste);
}

/** 바꿀 서식이 없으면 null(기본 붙여넣기). */
export function clipboardMarkdown(html: string): string | null {
  if (!FORMAT.test(html)) return null;
  const doc = new DOMParser().parseFromString(html, "text/html");
  pres = [];
  // 코드 블록은 자리표시로 빼 두었다가 정리 뒤 되돌린다(빈 줄·줄 끝 공백을 그대로 두게).
  // 목록 안 코드 블록은 펜스 줄의 들여쓰기를 모든 줄에 붙여 목록 항목 안에 남긴다.
  const markdown = tidy(walk(doc.body)).replace(/^(.*?)\u0000(\d+)\u0000/gm, (_, lead: string, i: string) =>
    lead + pres[Number(i)].split("\n").join(`\n${lead.replace(/\S/g, " ")}`),
  );
  return markdown || null;
}

let pres: string[] = [];

/** 본문에 든 가장 긴 백틱 줄보다 긴 펜스로 감싼다(본문의 ``` 가 블록을 닫지 않게). */
function fenced(code: string) {
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${code}\n${fence}`;
}

/** 빈 줄은 하나로, 줄 끝 공백은 지운다. */
function tidy(text: string) {
  return text
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+|\n+$/g, "");
}

function children(el: DomElement) {
  return Array.from(el.childNodes, walk).join("");
}

/** 앞뒤 공백은 표시 밖에 둔다(`** 글**` 은 마크다운에서 굵게가 아니다). */
function wrap(text: string, mark: string) {
  const [, lead, inner, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
  return inner ? `${lead}${mark}${inner}${mark}${trail}` : text;
}

function block(text: string) {
  return `\n\n${text.trim()}\n\n`;
}

function walk(node: DomNode): string {
  if (node.nodeType === TEXT_NODE) return (node.textContent ?? "").replace(/[ \t\r\n]+/g, " ").replace(/ /g, " ");
  if (node.nodeType !== ELEMENT_NODE) return "";
  const el = node as DomElement;
  const tag = el.tagName;
  if (SKIP.has(tag)) return "";
  switch (tag) {
    case "BR":
      return "\n";
    case "HR":
      return "\n\n---\n\n";
    case "STRONG":
      return wrap(children(el), "**");
    case "B":
      // 구글 문서는 전체를 <b style="font-weight:normal"> 로 감싼다.
      return /^(normal|[1-5]00)$/.test(el.style.fontWeight) ? children(el) : wrap(children(el), "**");
    case "EM":
    case "I":
      return wrap(children(el), "*");
    case "S":
    case "DEL":
    case "STRIKE":
      return wrap(children(el), "~~");
    case "CODE":
      return wrap((el.textContent ?? "").replace(/\n/g, " "), "`");
    case "PRE":
      pres.push(fenced((el.textContent ?? "").replace(/\n$/, "")));
      return `\n\n\u0000${pres.length - 1}\u0000\n\n`;
    case "A": {
      const text = children(el);
      const href = el.getAttribute("href") ?? "";
      if (!/^(https?|mailto):/i.test(href) || !text.trim()) return text;
      if (text.trim() === href) return href;
      // 괄호·공백이 든 주소(위키백과 `함수_(수학)`)와 대괄호가 든 글이 링크를 끊지 않게 한다.
      const url = href.replace(/[() ]/g, (c) => (c === "(" ? "%28" : c === ")" ? "%29" : "%20"));
      return `[${text.trim().replace(/[[\]]/g, "\\$&")}](${url})`;
    }
    case "H1":
    case "H2":
    case "H3":
    case "H4":
    case "H5":
    case "H6":
      return block(`${"#".repeat(Number(tag[1]))} ${children(el).replace(/\n+/g, " ").trim()}`);
    case "BLOCKQUOTE":
      return block(
        tidy(children(el))
          .split("\n")
          .map((line) => (line ? `> ${line}` : ">"))
          .join("\n"),
      );
    case "UL":
    case "OL":
      return block(list(el));
    case "INPUT":
      return el.type === "checkbox" ? (el.checked ? "[x] " : "[ ] ") : "";
    case "TD":
    case "TH":
      return `${children(el).trim()} `;
    default: {
      const text = children(el);
      if (BLOCK.has(tag)) return block(text);
      // 구글 문서처럼 span 스타일로만 굵게·기울임을 거는 곳.
      const weight = el.style.fontWeight;
      const bold = weight === "bold" || Number(weight) >= 600;
      const italic = el.style.fontStyle === "italic";
      return wrap(wrap(text, bold ? "**" : ""), italic ? "*" : "");
    }
  }
}

/** 항목 안의 문단·하위 목록은 빈 줄 없이 항목 표시 너비만큼 들여 쓴다. */
function list(el: DomElement) {
  const ordered = el.tagName === "OL";
  let n = Number(el.getAttribute("start") ?? 1) || 1;
  const items: string[] = [];
  let indent = 2;
  for (const child of Array.from(el.children)) {
    if (child.tagName === "LI") {
      const marker = ordered ? `${n++}. ` : "- ";
      indent = marker.length;
      const lines = tidy(children(child)).replace(/\n{2,}/g, "\n").split("\n");
      items.push(marker + lines.map((line, i) => (i ? " ".repeat(marker.length) + line : line)).join("\n"));
    } else if (child.tagName === "UL" || child.tagName === "OL") {
      // 슬랙은 하위 목록을 <li> 밖, 목록 바로 아래에 둔다.
      const nested = list(child).split("\n").map((line) => " ".repeat(indent) + line).join("\n");
      if (items.length) items[items.length - 1] += `\n${nested}`;
      else items.push(nested);
    }
  }
  return items.join("\n");
}
