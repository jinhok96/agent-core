import { Markdown } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import { View } from "react-native";
import { onAppSettingsChange } from "./web";

/*
 * Paseo 채팅 마크다운 모양을 데스크톱 편집기(iframe)에 그대로 옮긴다.
 * 채팅과 같은 렌더러(@getpaseo/plugin 의 Markdown)로 견본을 화면 밖에 그리고, 요소마다 계산된 스타일을 읽어 편집기 CSS 로 만든다.
 * 그래서 Paseo 테마·글꼴·글자 크기 설정을 바꾸면 견본이 다시 그려지고 편집기도 따라간다. 웹에서만 쓴다.
 */

type El = {
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  closest(selector: string): El | null;
  textContent: string | null;
  outerHTML: string;
  children: ArrayLike<El>;
};
type Style = { getPropertyValue(name: string): string };
declare const getComputedStyle: (el: El, pseudo?: string) => Style;
declare const document: { documentElement: El };
declare const MutationObserver: new (callback: () => void) => { observe(target: El, options: object): void; disconnect(): void };

export const CALLOUT_TYPES = ["note", "tip", "important", "warning", "caution"] as const;

export type ChatStyle = {
  css: string;
  /** 알림 종류별 채팅 제목 줄(아이콘 + 제목) HTML. */
  calloutTitles: Record<string, string>;
};

const SAMPLE = [
  "글 `code` [링크](https://example.com) **굵게** *기울임* ~~취소~~",
  "",
  "# 제목 1",
  "## 제목 2",
  "### 제목 3",
  "#### 제목 4",
  "##### 제목 5",
  "###### 제목 6",
  "",
  "- 항목",
  "- 항목",
  "  - 항목",
  "    - 항목",
  "      - 항목",
  "",
  "1. 항목",
  "",
  "- [x] 끝낸 일",
  "- [ ] 남은 일",
  "",
  "> 인용",
  "",
  ...CALLOUT_TYPES.flatMap((type) => [`> [!${type.toUpperCase()}]`, "> 알림", ""]),
  "```",
  "code block",
  "```",
  "",
  "| a | b |",
  "| --- | --- |",
  "| 1 | 2 |",
  "| 3 | 4 |",
  "",
  "---",
  "",
  "![그림](data:image/gif;base64,R0lGODlhAQABAAAAACw=)",
].join("\n");

const TEXT = ["font-family", "font-size", "line-height", "font-weight", "font-style", "color", "text-decoration-line"];
const BOX = [
  "background-color",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "border-top",
  "border-right",
  "border-bottom",
  "border-left",
  "border-radius",
];

/** CSS list-style-type 별 글머리 기호 모양(브라우저 기본 기호와 같게). 얕은 단계 규칙도 함께 걸리므로 모양 속성을 모두 다시 정한다. */
const BULLET_SHAPES: Record<string, string> = {
  disc: "border-radius: 50%; background: currentColor; border: 0;",
  circle: "border-radius: 50%; background: transparent; border: 1px solid currentColor;",
  square: "border-radius: 0; background: currentColor; border: 0;",
};

function declarations(el: El | null, props: string[]) {
  if (!el) return "";
  const style = getComputedStyle(el);
  return props.map((name) => `${name}: ${style.getPropertyValue(name)} !important;`).join(" ");
}

/** 견본에서 글자가 text 인 요소들(바깥에서 안쪽 순서). 코드 블록 상자는 바탕색이 있는 가장 바깥 것, 글자는 가장 안쪽 것. */
function codeBlockParts(root: El, text: string) {
  const inner = Array.from(root.querySelectorAll("*")).filter((el) => el.textContent?.trim() === text);
  const box = inner.find((el) => !/rgba\(0, 0, 0, 0\)|transparent/.test(getComputedStyle(el).getPropertyValue("background-color"))) ?? null;
  return { box, text: inner[inner.length - 1] ?? null };
}

/** 블록 하나만 든 문단(인용·목록·표·알림 밖). */
function topParagraph(root: El) {
  return Array.from(root.querySelectorAll("p")).find((p) => !p.closest("blockquote, li, table, .enrm-admonition")) ?? null;
}

export function extractChatStyle(root: El): ChatStyle | null {
  const body = topParagraph(root);
  if (!body) return null;
  const rules: string[] = [];
  const rule = (selector: string, decl: string) => decl && rules.push(`${selector} { ${decl} }`);
  const pm = ".milkdown .ProseMirror";
  const bodyStyle = getComputedStyle(body);

  // 블록 사이·목록 항목 사이 간격은 편집기 CSS(editor.css)가 이 변수로 쓴다.
  const items = root.querySelectorAll("ul > li");
  const itemGap = items.length > 1 ? getComputedStyle(items[1]).getPropertyValue("margin-top") : "";
  rule(":root", `--chat-block-gap: ${bodyStyle.getPropertyValue("margin-bottom")}; ${itemGap ? `--chat-item-gap: ${itemGap};` : ""}`);

  rule(pm, declarations(body, TEXT));
  rule(`${pm} p`, declarations(body, ["line-height"]));
  for (let level = 1; level <= 6; level++) rule(`${pm} h${level}`, declarations(root.querySelector(`h${level}`), TEXT));
  rule(`${pm} a`, declarations(body.querySelector("a"), ["color", "text-decoration-line"]));
  // 채팅은 링크에 마우스를 올리면 밑줄을 긋는다(renderers.web.tsx LINK_HOVER_STYLE). 인라인 스타일이라 견본에서 읽을 수 없어 같은 값을 둔다.
  rule(`${pm} a:hover`, "text-decoration-line: underline !important;");
  // 누르면 바로 열리므로 손가락 커서를 보인다.
  rule(`${pm} a`, "cursor: pointer !important;");
  rule(`${pm} code`, declarations(body.querySelector("code"), [...TEXT, ...BOX]));
  rule(`${pm} strong`, declarations(body.querySelector("strong"), ["font-weight", "color"]));
  rule(`${pm} em`, declarations(body.querySelector("em"), ["font-style", "color"]));
  rule(`${pm} del, ${pm} s`, declarations(body.querySelector("s, del"), ["text-decoration-line", "color"]));

  // 목록: 글머리·번호 색, 할 일 끝낸 글.
  const li = root.querySelector("ul > li");
  if (li) rule(".milkdown .milkdown-list-item-block li .label-wrapper", `color: ${getComputedStyle(li, "::marker").getPropertyValue("color")} !important;`);
  // 글머리 기호: 깊이마다 채팅 목록의 list-style-type(disc·circle·square)을 같은 모양으로 그린다.
  let list = root.querySelector("ul");
  for (let depth = 1; list && depth <= 4; depth++) {
    const shape = getComputedStyle(list).getPropertyValue("list-style-type");
    const selector = `${".milkdown-list-item-block ".repeat(depth)}.label.bullet`;
    rule(`${selector} svg`, "display: none !important;");
    rule(`${selector}::before`, `content: ""; display: block; box-sizing: border-box; width: 0.36em; height: 0.36em; ${BULLET_SHAPES[shape] ?? BULLET_SHAPES.disc}`);
    list = list.querySelector("li > ul");
  }
  const done = Array.from(root.querySelectorAll("li")).find((el) => el.querySelector("input:checked"));
  rule(".milkdown .milkdown-list-item-block li:has(> .label-wrapper .checked) > .children", declarations(done?.children[0] ?? null, ["color", "text-decoration-line"]));

  // 인용: 채팅은 왼쪽 테두리로 줄을 그리므로 Crepe 의 ::before 줄은 감춘다.
  const quote = Array.from(root.querySelectorAll("blockquote")).find((el) => !el.closest(".enrm-admonition")) ?? null;
  rule(`${pm} blockquote`, `${declarations(quote, [...TEXT, ...BOX])} border-radius: 0 !important;`);
  rule(`${pm} blockquote::before`, "display: none !important;");
  rule(`${pm} blockquote p`, declarations(quote?.querySelector("p") ?? null, ["color", "line-height"]));

  // 알림: 종류별 상자 색과 제목 줄.
  const calloutTitles: Record<string, string> = {};
  for (const type of CALLOUT_TYPES) {
    const box = root.querySelector(`.enrm-admonition[data-enrm-admonition-type="${type}"]`);
    if (!box) continue;
    rule(`${pm} blockquote.notes-callout-${type}`, declarations(box, [...TEXT, ...BOX]));
    const title = box.querySelector("[data-enrm-admonition-title]");
    if (title) calloutTitles[type] = title.outerHTML;
  }

  // 코드 블록: 상자와 글자.
  const code = codeBlockParts(root, "code block");
  rule(".milkdown .milkdown-code-block", declarations(code.box, BOX));
  rule(".milkdown .milkdown-code-block .cm-editor", declarations(code.text, TEXT));

  // 표: 머리 칸, 줄마다 번갈아 칠하는 바탕.
  rule(".milkdown .milkdown-table-block th", declarations(root.querySelector("th"), [...TEXT, ...BOX]));
  const rows = root.querySelectorAll("tbody tr");
  const cells = root.querySelectorAll("td");
  rule(".milkdown .milkdown-table-block td", declarations(cells[0] ?? null, [...TEXT, ...BOX.filter((p) => p !== "background-color")]));
  if (rows.length > 1) {
    // 편집기 표는 머리 줄도 tbody 첫 줄이라 본문 첫 줄이 짝수 번째다.
    rule(".milkdown .milkdown-table-block tr:nth-child(even) td", declarations(rows[0], ["background-color"]));
    rule(".milkdown .milkdown-table-block tr:nth-child(odd) td", declarations(rows[1], ["background-color"]));
  }

  const hr = root.querySelector("hr");
  rule(`${pm} hr`, declarations(hr, ["background-color", "border-top", "height"]));
  rule(".milkdown .milkdown-image-block img", declarations(root.querySelector("img"), ["border-radius"]));

  const selection = getComputedStyle(root.querySelector(".enrm-text") ?? root).getPropertyValue("--enrm-selection-bg").trim();
  if (selection) rule(`${pm} ::selection`, `background: ${selection} !important;`);

  return { css: rules.join("\n"), calloutTitles };
}

/** 채팅 렌더러로 견본을 화면 밖에 그리고, 모양이 바뀔 때마다(테마·글꼴 설정) onStyle 로 알린다. */
export function ChatStyleProbe({ onStyle }: { onStyle(style: ChatStyle): void }) {
  const ref = useRef<View>(null);
  const latest = useRef(onStyle);
  latest.current = onStyle;
  useEffect(() => {
    const root = ref.current as unknown as El | null;
    if (!root) return;
    let last = "";
    let timer: ReturnType<typeof setTimeout> | null = null;
    const read = () => {
      const style = extractChatStyle(root);
      const key = style ? JSON.stringify(style) : "";
      if (!style || key === last) return;
      last = key;
      latest.current(style);
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(read, 100);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    // 글꼴·테마 설정은 문서 루트(html) 의 CSS 변수·속성으로 바뀌어 견본 안 변화로 잡히지 않는다. 루트 속성과 앱 설정 저장을 본다.
    const rootObserver = new MutationObserver(schedule);
    rootObserver.observe(document.documentElement, { attributes: true });
    const offSettings = onAppSettingsChange(schedule);
    schedule();
    return () => {
      observer.disconnect();
      rootObserver.disconnect();
      offSettings();
      if (timer) clearTimeout(timer);
    };
  }, []);
  return (
    <View ref={ref} pointerEvents="none" aria-hidden style={{ position: "absolute", left: -10000, top: 0, width: 800, opacity: 0 }}>
      <Markdown>{SAMPLE}</Markdown>
    </View>
  );
}
