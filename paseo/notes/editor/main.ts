import { Crepe } from "@milkdown/crepe";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import { EditorView } from "@codemirror/view";
import { editorViewCtx } from "@milkdown/kit/core";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import type { EditorView as ProseView } from "@milkdown/kit/prose/view";
import { TextSelection } from "@milkdown/kit/prose/state";
import { replaceAll } from "@milkdown/kit/utils";
import "./editor.css";
import { blockSelectionKey, installBlockDrag, installGroupDrag } from "./block-select";
import { htmlPreview, installHtmlPreview } from "./html-preview";
import { installImageResize } from "./image-resize";
import { installBlockMenu } from "./block-menu";
import { setCalloutTitles, useCallout } from "./callout";
import { addToolbarItems, useNotion } from "./notion";
import { loadKatex, mayHaveMath } from "./katex-lazy";
import type { RemoteRequest } from "../shared/editor-page";
import { MAC } from "./keys";

/*
 * 메모장 데스크톱 편집기. Paseo 화면의 iframe 안에서 돈다.
 * 플러그인 서버(127.0.0.1)에서 페이지를 읽고 0.4초 뒤 자동 저장한다. 다른 곳(세션·다른 칸)에서 바뀌면 부모가 넘겨 주는 changes 메시지를 받아 다시 읽는다.
 * 부모(Paseo 화면)와는 postMessage 로 이야기한다: 부모 → { type: "open", path }, 편집기 → rename·openNote·openLink.
 */

/** 원격 화면에서는 Paseo 화면이 srcdoc 으로 띄우고 주소 대신 이 값들을 넣는다. 서버 요청은 __notesAsk 로 부모에게 맡긴다(shared/editor-page.ts). */
const remote = window as unknown as { __notesParams?: string; __notesAsk?: (req: RemoteRequest) => Promise<{ status: number; body: string }> };
const params = new URLSearchParams(remote.__notesParams ?? location.search);
const token = params.get("token") ?? "";
let path = params.get("path") ?? "";
const SAVE_DELAY_MS = 400;

const colors = JSON.parse(params.get("colors") ?? "{}") as Record<string, string>;

/** Paseo 테마 색을 Crepe·편집기 CSS 변수로 넣는다. 테마를 바꾸면 부모가 새 색을 보내 다시 부른다. */
function applyTheme(c: Record<string, string>) {
  const vars: Record<string, string | undefined> = {
    "--crepe-color-background": c.surface0,
    "--crepe-color-on-background": c.foreground,
    "--crepe-color-surface": c.surface1,
    "--crepe-color-surface-low": c.surface1,
    "--crepe-color-on-surface": c.foreground,
    "--crepe-color-on-surface-variant": c.foregroundMuted,
    // Crepe 는 이 색을 툴바·블록 메뉴·손잡이 아이콘에 쓴다. border 는 바탕과 거의 같아 안 보이므로 muted 를 쓴다.
    "--crepe-color-outline": c.foregroundMuted,
    // 켜진 툴바 아이콘·선택 테두리. Paseo accentBright 처럼 강조색을 글자색 쪽으로 밝혀 어두운 바탕에서도 보이게 한다.
    "--crepe-color-primary": c.accent && c.foreground ? `color-mix(in srgb, ${c.accent} 70%, ${c.foreground})` : c.accent,
    "--crepe-color-secondary": c.surface2,
    "--crepe-color-on-secondary": c.foreground,
    "--crepe-color-inverse": c.foreground,
    "--crepe-color-on-inverse": c.surface0,
    "--crepe-color-inline-code": c.statusDanger,
    "--crepe-color-error": c.statusDanger,
    "--crepe-color-hover": c.surface2,
    "--crepe-color-selected": c.surface2,
    "--crepe-color-inline-area": c.surface2,
    "--notes-fg": c.foreground,
    "--notes-muted": c.foregroundMuted,
    "--notes-danger": c.statusDanger,
    "--notes-warning": c.statusWarning,
    "--notes-success": c.statusSuccess,
    "--notes-accent": c.accent,
    "--notes-accent-fg": c.accentForeground,
    "--notes-surface1": c.surface1,
    "--notes-surface2": c.surface2,
    "--notes-border": c.border,
  };
  const declarations = Object.entries(vars)
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}: ${value};`)
    .join(" ");
  // Crepe 테마 CSS 가 `.milkdown` 에 밝은 기본 변수를 다시 넣으므로, 그보다 구체적인 선택자로 덮어 팝업(블록 메뉴·툴바)까지 Paseo 색을 쓰게 한다.
  themeStyle.textContent = `:root, html body .milkdown { ${declarations} } :root { color-scheme: ${isDark(c.surface0) ? "dark" : "light"}; }`;
}
const themeStyle = document.createElement("style");
document.head.appendChild(themeStyle);
applyTheme(colors);

/** 바탕이 어두운 테마인지. 코드 블록 문법 색을 고른다. */
function isDark(hex: string | undefined) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex ?? "");
  if (!m) return false;
  const [r, g, b] = m.slice(1).map((v) => parseInt(v, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5;
}

/** 코드 블록: Paseo 처럼 surface2 바탕에 테마 밝기에 맞는 문법 색. */
const codeTheme = [
  EditorView.theme({ "&": { backgroundColor: "transparent", color: "var(--notes-fg)" }, ".cm-gutters": { display: "none" } }, { dark: isDark(colors.surface0) }),
  syntaxHighlighting(isDark(colors.surface0) ? oneDarkHighlightStyle : defaultHighlightStyle),
];

/** Paseo 채팅처럼 `mermaid` 코드 블록 아래에 그림을 그린다. 라이브러리가 커서 처음 쓸 때 불러온다. */
let mermaidLoad: Promise<typeof import("mermaid").default> | null = null;
let mermaidSeq = 0;
function renderMermaid(language: string, content: string, applyPreview: (value: null | string | HTMLElement) => void) {
  if (language.toLowerCase() !== "mermaid" || !content.trim()) return null;
  mermaidLoad ??= import("mermaid").then(({ default: mermaid }) => {
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: isDark(colors.surface0) ? "dark" : "default" });
    return mermaid;
  });
  void mermaidLoad
    .then((mermaid) => mermaid.render(`notes-mermaid-${++mermaidSeq}`, content))
    .then(
      ({ svg }) => applyPreview(svg),
      (error: unknown) => {
        const el = document.createElement("div");
        el.className = "notes-mermaid-error";
        el.textContent = `그림을 그리지 못했습니다: ${error instanceof Error ? error.message : String(error)}`;
        applyPreview(el);
      },
    );
}

/* Paseo 모양 목록 표시. 색은 CSS 의 currentColor 로 칠한다. */
const BULLET_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="2.5" fill="currentColor"/></svg>`;
const UNCHECKED_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><rect x="1.75" y="1.75" width="12.5" height="12.5" rx="3" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`;
const CHECKED_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><rect x="1" y="1" width="14" height="14" rx="3.5" fill="currentColor"/><path d="M4.5 8.2l2.3 2.3 4.7-4.9" fill="none" stroke="var(--notes-accent-fg)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/** Paseo 콘텐츠 너비. 글이 놓이는 폭을 채팅 폭과 같게 하고, 블록 손잡이 자리(좌우 60px)는 그 바깥에 둔다. */
function applyWidth(width: number | null) {
  document.documentElement.style.setProperty("--notes-content-width", width === null ? "none" : `${width + 120}px`);
}
const widthParam = params.get("width");
applyWidth(widthParam === "full" ? null : Number(widthParam) > 0 ? Number(widthParam) : 820);

const titleEl = document.getElementById("title") as HTMLTextAreaElement;
const statusEl = document.getElementById("status") as HTMLDivElement;
const editorEl = document.getElementById("editor") as HTMLDivElement;
const missingEl = document.getElementById("missing") as HTMLDivElement;
const conflictEl = document.getElementById("conflict") as HTMLDivElement;
const conflictTextEl = document.getElementById("conflict-text") as HTMLSpanElement;
const rawEl = document.getElementById("raw") as HTMLPreElement;

let crepe: Crepe | null = null;
/** 편집기가 마지막으로 서버와 맞춘 문서. 지금 문서와 구조가 다르면 고친 것이다(마크다운으로 바꿔 비교하지 않아 큰 문서도 가볍다). */
let syncedDoc: ProseNode | null = null;
/** 서버에서 마지막으로 읽었거나 서버에 마지막으로 쓴 원문. 저장할 때 서버가 이것과 비교해 그사이 바뀌었으면 덮지 않는다. */
let serverText: string | null = "";
/** serverText 의 해시(계산이 끝났을 때). 저장할 때 원문 대신 이것을 보내 서버가 그사이 바뀌었는지 비교한다. */
let serverHash = "";
/** 문서 맨 앞 front matter(`---` YAML). 편집기는 모르므로 떼어 두었다가 저장할 때 다시 붙인다. */
let frontMatter = "";
/** 저장하려다 서버 내용이 그사이 바뀐 것을 알았다. 사용자가 고를 때까지 자동 저장을 멈춘다. 값은 서버의 지금 원문. */
let conflict: { current: string | null } | null = null;
/** 고치는 중이라 미뤄 둔 바깥 변경이 있다. */
let stale = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let saving: Promise<boolean> | null = null;
let failures = 0;
let loadSeq = 0;
const MAX_RETRIES = 5;

function titleOf(p: string) {
  return (p.split("/").pop() ?? p).replace(/\.md$/, "");
}

function post(message: Record<string, unknown>) {
  parent.postMessage({ source: "paseo-notes", ...message }, "*");
}

function api(url: string, init?: RequestInit) {
  const ask = remote.__notesAsk;
  if (ask) {
    const body = typeof init?.body === "string" ? init.body : undefined;
    return ask({ kind: "api", method: init?.method ?? "GET", url, body }).then((r) => new Response(r.body, { status: r.status }));
  }
  return fetch(url, { ...init, headers: { "content-type": "application/json", "x-notes-token": token, ...init?.headers } });
}

function setStatus(text: string, error = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle("error", error);
}

const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

/** 파일 원문을 front matter 와 편집기에 넣을 본문으로 나눈다. */
function splitFile(text: string) {
  const match = FRONT_MATTER.exec(text);
  return match ? { front: match[0].endsWith("\n") ? match[0] : `${match[0]}\n`, body: text.slice(match[0].length) } : { front: "", body: text };
}

/**
 * 파일에 쓸 마크다운. 편집기는 빈 단락을 `<br />` 로 남기는데, 세션이 읽는 메모 파일에서는 빈 줄로 바꾸고 연속 빈 줄은 하나로 줄인다.
 * 코드 블록 안은 그대로 둔다.
 */
function toFile(md: string) {
  const out: string[] = [];
  let fence: string | null = null;
  let blank = 0;
  for (const line of md.split("\n")) {
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      out.push(line);
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null;
      continue;
    }
    if (mark) {
      fence = mark;
      blank = 0;
      out.push(line);
      continue;
    }
    const cleaned = line.replace(/^(\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?)<br \/>$/, "$1").replace(/^<br \/>$/, "");
    if (cleaned.trim() === "") {
      if (++blank > 1) continue;
    } else blank = 0;
    out.push(cleaned);
  }
  return frontMatter + out.join("\n");
}

/** 원문의 SHA-256(서버 hashText 와 같은 값). 없는 파일은 빈 문자열. */
async function hashOf(text: string | null) {
  if (text === null) return "";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function setServer(text: string | null) {
  serverText = text;
  serverHash = "";
  void hashOf(text).then((hash) => {
    if (serverText === text) serverHash = hash;
  });
}

function currentDoc(): ProseNode | null {
  let doc: ProseNode | null = null;
  crepe?.editor.action((ctx) => {
    doc = ctx.get(editorViewCtx).state.doc;
  });
  return doc;
}

function dirty() {
  const doc = currentDoc();
  return doc !== null && syncedDoc !== null && !doc.eq(syncedDoc);
}

function showConflict(current: string | null) {
  conflict = { current };
  conflictTextEl.textContent =
    current === null ? "이 페이지가 다른 곳에서 지워졌습니다." : "이 페이지가 다른 곳(세션·다른 칸)에서 바뀌었습니다. 어느 쪽을 남길까요? 남기지 않은 쪽은 사본 페이지로 보관합니다.";
  conflictEl.hidden = false;
  setStatus("저장 멈춤", true);
}

function clearConflict() {
  conflict = null;
  conflictEl.hidden = true;
}

/** 저장한다. 저장했거나 저장할 것이 없으면 true. 충돌·실패로 못 했으면 false. */
async function save(): Promise<boolean> {
  if (timer) clearTimeout(timer);
  timer = null;
  // 기다린 호출자가 여럿이면 앞 호출자가 새 저장을 시작했을 수 있어 다시 기다린다(같은 baseHash 로 두 번 PUT 하면 자기 자신과 충돌한다).
  while (saving) await saving;
  if (!crepe || !dirty()) return true;
  if (conflict) return false;
  const doc = currentDoc();
  const markdown = crepe.getMarkdown();
  const text = toFile(markdown);
  setStatus("저장 중…");
  saving = (async () => {
    try {
      const res = await api("/api/page", { method: "PUT", body: JSON.stringify({ path, text, baseHash: await hashOf(serverText) }) });
      if (res.status === 409) {
        const body = (await res.json()) as { path: string; current: string | null };
        path = body.path;
        showConflict(body.current);
        return false;
      }
      if (res.status === 410) {
        setStatus("지운 페이지라 저장하지 않았습니다", true);
        return false;
      }
      // 토큰이 맞지 않으면(드문 경우) 편집기 서버와 이어질 수 없으니 Paseo 화면을 거쳐 저장한다.
      if (res.status === 403) return rescue(doc, text);
      if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
      const body = (await res.json()) as { path: string };
      // 저장하는 사이 이름이 바뀌었으면 서버가 새 경로로 써 주고 알려 준다.
      path = body.path;
      syncedDoc = doc;
      setServer(text);
      failures = 0;
      setStatus(dirty() ? "저장 중…" : "저장됨");
      return true;
    } catch (error) {
      // 편집기 서버가 잠깐 내려간 경우(플러그인 재시작) 간격을 늘려 다시 해 보고, 그래도 안 되면 Paseo 화면을 거쳐 저장한다.
      failures++;
      if (failures > MAX_RETRIES) return rescue(doc, text);
      const delay = Math.min(1000 * 2 ** (failures - 1), 16_000);
      setStatus(`저장 실패, ${Math.round(delay / 1000)}초 뒤 다시 시도: ${error instanceof Error ? error.message : String(error)}`, true);
      timer = setTimeout(() => void save(), delay);
      return false;
    }
  })();
  const ok = await saving;
  saving = null;
  if (ok && dirty()) schedule();
  if (ok && stale && !dirty()) void recheck();
  return ok;
}

let rescuing: ((ok: boolean) => void) | null = null;

/** 편집기 서버로 저장할 수 없을 때 부모(Paseo 화면)가 플러그인 RPC 로 대신 저장하게 한다. */
function rescue(doc: ProseNode | null, text: string) {
  setStatus("편집기 서버와 연결이 끊겨 Paseo 를 거쳐 저장하는 중…", true);
  return new Promise<boolean>((resolve) => {
    rescuing = (ok) => {
      rescuing = null;
      if (ok) {
        syncedDoc = doc;
        setServer(text);
        failures = 0;
        setStatus("저장됨");
      } else setStatus("저장하지 못했습니다. 내용을 복사해 두세요", true);
      resolve(ok);
    };
    post({ type: "rescue", path, text, base: serverText });
    // 부모가 답하지 않으면 멈춰 있지 않게 한다. 답이 오면 지워 다음 rescue 를 실패로 만들지 않게 한다.
    const timeout = setTimeout(() => rescuing?.(false), 15_000);
    const settle = rescuing;
    rescuing = (ok) => {
      clearTimeout(timeout);
      settle(ok);
    };
  });
}

function schedule() {
  if (conflict) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void save(), SAVE_DELAY_MS);
}

async function fetchPage(p: string): Promise<string | null> {
  const res = await api(`/api/page?path=${encodeURIComponent(p)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(await res.text());
  return ((await res.json()) as { text: string }).text;
}

/** 파일 원문을 편집기에 넣는다. */
function setContent(text: string) {
  setServer(text);
  const { front, body } = splitFile(text);
  frontMatter = front;
  if (!crepe) return;
  crepe.editor.action(replaceAll(body, true));
  syncedDoc = currentDoc();
}

function showMissing(missing: boolean) {
  missingEl.hidden = !missing;
  editorEl.hidden = missing;
  titleEl.hidden = missing;
}

/** 미뤄 둔 바깥 변경을 지금 반영한다. 고치는 중이면 다시 미룬다. */
async function recheck() {
  stale = false;
  if (dirty() || saving || conflict || document.activeElement === titleEl) {
    stale = true;
    return;
  }
  const seq = loadSeq;
  const text = await fetchPage(path).catch(() => undefined);
  // 읽는 사이 다른 탭(페이지)을 열었으면 그 페이지에 이 내용을 넣지 않는다.
  if (seq !== loadSeq || text === undefined) return;
  if (text === null) return showMissing(true);
  if (text === serverText) return;
  if (dirty()) {
    stale = true;
    return;
  }
  showMissing(false);
  setContent(text);
}

/** 탭(페이지)마다 마지막 스크롤 위치와 커서. 탭을 오가도 보던 자리로 돌아간다. */
const viewStates = new Map<string, { scroll: number; anchor: number; head: number }>();

function rememberView() {
  if (!crepe || !path) return;
  crepe.editor.action((ctx) => {
    const { selection } = ctx.get(editorViewCtx).state;
    viewStates.set(path, { scroll: document.scrollingElement?.scrollTop ?? 0, anchor: selection.anchor, head: selection.head });
  });
}

function restoreView(p: string, focus: boolean) {
  const saved = viewStates.get(p);
  crepe?.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    if (saved) {
      try {
        const size = view.state.doc.content.size;
        const sel = TextSelection.between(view.state.doc.resolve(Math.min(saved.anchor, size)), view.state.doc.resolve(Math.min(saved.head, size)));
        view.dispatch(view.state.tr.setSelection(sel));
      } catch {
        // 문서가 바뀌어 자리가 없으면 커서는 두지 않는다.
      }
    }
    if (focus) view.focus();
  });
  window.scrollTo(0, saved?.scroll ?? 0);
}

/** 새로 만든 페이지처럼 제목부터 쓰게 할 때: 제목을 골라 둔 채 커서를 둔다. */
function focusTitle() {
  titleEl.focus();
  titleEl.select();
}

/** p 를 연다. how: 처음 열기·탭 전환(편집기에 커서)·새 페이지(제목에 커서). */
async function load(p: string, how: "initial" | "switch" | "title" = "initial") {
  const seq = ++loadSeq;
  const text = await fetchPage(p);
  if (seq !== loadSeq) return;
  // 수식이 있을 수 있으면 KaTeX 를 먼저 받아 둔다(수식 블록 미리보기가 원문 글자로 남지 않게).
  if (text !== null && mayHaveMath(text)) {
    await loadKatex().catch(() => undefined);
    if (seq !== loadSeq) return;
  }
  // 읽는 사이 지금 페이지에 입력했으면 먼저 저장한다. 못 하면 페이지를 바꾸지 않는다.
  if (dirty() && !(await save())) return;
  if (p !== path) rememberView();
  clearConflict();
  stale = false;
  path = p;
  titleEl.value = titleOf(p);
  autosizeTitle();
  if (text === null) {
    showMissing(true);
    return;
  }
  showMissing(false);
  if (crepe) setContent(text);
  else await createEditor(text);
  setStatus("");
  restoreView(p, how === "switch");
  if (how === "title") focusTitle();
}

async function createEditor(text: string) {
  setServer(text);
  const { front, body } = splitFile(text);
  frontMatter = front;
  crepe = new Crepe({
    root: editorEl,
    defaultValue: body,
    featureConfigs: {
      [Crepe.Feature.ListItem]: { bulletIcon: BULLET_ICON, checkBoxUncheckedIcon: UNCHECKED_ICON, checkBoxCheckedIcon: CHECKED_ICON },
      // 그림이 되는 블록(html·mermaid)은 그림만 보이고, 「편집」을 누르면 코드가 나온다.
      [Crepe.Feature.CodeMirror]: {
        theme: codeTheme,
        renderPreview: (language, content, applyPreview) => htmlPreview(language, content) ?? renderMermaid(language, content, applyPreview),
        previewLabel: "미리보기",
        previewOnlyByDefault: true,
        previewToggleText: (previewOnly) => (previewOnly ? "편집" : "코드 숨기기"),
      },
      [Crepe.Feature.Toolbar]: { buildToolbar: addToolbarItems },
      [Crepe.Feature.Placeholder]: { text: "「/」 로 블록 추가, 또는 그냥 쓰기", mode: "block" },
      [Crepe.Feature.BlockEdit]: {
        textGroup: {
          label: "텍스트",
          text: { label: "본문" },
          h1: { label: "제목 1" },
          h2: { label: "제목 2" },
          h3: { label: "제목 3" },
          h4: { label: "제목 4" },
          h5: { label: "제목 5" },
          h6: { label: "제목 6" },
          quote: { label: "인용" },
          divider: { label: "구분선" },
        },
        listGroup: { label: "목록", bulletList: { label: "글머리 목록" }, orderedList: { label: "번호 목록" }, taskList: { label: "할 일" } },
        advancedGroup: { label: "고급", image: { label: "이미지" }, codeBlock: { label: "코드" }, table: { label: "표" }, math: { label: "수식" } },
      },
      [Crepe.Feature.ImageBlock]: {
        // 붙여 넣거나 올린 그림은 마크다운 안에 data URL 로 둔다(포트가 바뀌어도 깨지지 않게).
        onUpload: (file: File) =>
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
          }),
      },
    },
  });
  // biome-ignore lint/correctness/useHookAtTopLevel: 이름만 use 로 시작하고 React 훅이 아니다.
  useNotion(crepe.editor);
  // biome-ignore lint/correctness/useHookAtTopLevel: 이름만 use 로 시작하고 React 훅이 아니다.
  useCallout(crepe.editor);
  crepe.on((listener) => {
    listener.markdownUpdated(() => {
      if (dirty() && !conflict) {
        setStatus("저장 중…");
        schedule();
      }
    });
  });
  try {
    await crepe.create();
    crepe.editor.action((ctx) => setCalloutTitles(ctx.get(editorViewCtx), chatTitles));
    syncedDoc = currentDoc();
  } catch (error) {
    // 편집기가 읽지 못하는 문서는 고치지 않고 원문을 보여 준다(잘못 저장해 내용이 바뀌지 않게).
    crepe = null;
    editorEl.hidden = true;
    rawEl.hidden = false;
    rawEl.textContent = text;
    setStatus(`편집기가 이 문서를 읽지 못해 읽기 전용으로 엽니다: ${error instanceof Error ? error.message : String(error)}`, true);
  }
}

function focusEditor() {
  crepe?.editor.action((ctx) => ctx.get(editorViewCtx).focus());
}

function autosizeTitle() {
  titleEl.style.height = "auto";
  titleEl.style.height = `${titleEl.scrollHeight}px`;
}

function commitTitle() {
  const name = titleEl.value.replace(/\s+/g, " ").trim();
  if (!name || name === titleOf(path)) {
    titleEl.value = titleOf(path);
    autosizeTitle();
    if (stale) void recheck();
    return;
  }
  // 이름 바꾸기는 탭·사이드바를 가진 부모가 한다. 끝나면 부모가 새 경로로 open 을 보낸다.
  void save().then(() => post({ type: "rename", path, name }));
}

titleEl.addEventListener("input", autosizeTitle);
titleEl.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (event.key === "Enter") {
    event.preventDefault();
    titleEl.blur();
    focusEditor();
  }
});
titleEl.addEventListener("blur", commitTitle);

// 링크: Paseo 채팅처럼 누르면 바로 연다(글을 끌어 고르는 중이면 열지 않는다). 상대 경로는 메모로 연다.
editorEl.addEventListener("click", (event) => {
  const a = (event.target as HTMLElement).closest("a");
  if (!a || !document.getSelection()?.isCollapsed) return;
  event.preventDefault();
  const href = a.getAttribute("href") ?? "";
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) post({ type: "openLink", href });
  else post({ type: "openNote", from: path, href });
});

async function resolveConflict(keep: "mine" | "theirs") {
  if (!conflict || !crepe) return;
  const current = conflict.current;
  const mine = toFile(crepe.getMarkdown());
  try {
    // 남기지 않는 쪽을 사본 페이지로 보관한다.
    const kept = keep === "mine" ? current : mine;
    let copyPath: string | null = null;
    if (kept !== null && kept.trim() !== "") {
      const res = await api("/api/copy", { method: "POST", body: JSON.stringify({ path, text: kept }) });
      if (!res.ok) throw new Error(await res.text());
      copyPath = ((await res.json()) as { path: string }).path;
    }
    clearConflict();
    const note = copyPath ? ` · ${keep === "mine" ? "바뀐 내용" : "내 내용"}은 「${titleOf(copyPath)}」 에 보관` : "";
    if (keep === "theirs") {
      if (current === null) {
        showMissing(true);
        return;
      }
      setContent(current);
      setStatus(`바뀐 내용을 불러왔습니다${note}`);
      return;
    }
    setServer(current);
    if (await save()) setStatus(`내 내용으로 저장했습니다${note}`);
  } catch (error) {
    setStatus(`처리하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`, true);
  }
}
document.getElementById("keep-theirs")?.addEventListener("click", () => void resolveConflict("theirs"));
document.getElementById("keep-mine")?.addEventListener("click", () => void resolveConflict("mine"));

type HostMessage = {
  source?: string;
  type?: string;
  path?: string;
  width?: number | null;
  colors?: Record<string, string>;
  ok?: boolean;
  focusTitle?: boolean;
  paths?: string[];
  hashes?: Record<string, string>;
  css?: string;
  calloutTitles?: Record<string, string>;
};

/** Paseo 채팅 마크다운 모양(부모가 client/chat-style.tsx 로 읽어 보낸 CSS). editor.css·테마보다 뒤에 둔다. */
const chatStyleEl = document.createElement("style");
document.head.appendChild(chatStyleEl);
let chatTitles: Record<string, string> = {};

function applyChatStyle(css: string, calloutTitles: Record<string, string>) {
  chatStyleEl.textContent = css;
  chatTitles = calloutTitles;
  crepe?.editor.action((ctx) => setCalloutTitles(ctx.get(editorViewCtx), chatTitles));
}

window.addEventListener("message", (event) => {
  const msg = event.data as HostMessage;
  if (event.source !== parent || msg?.source !== "paseo-notes-host") return;
  if (msg.type === "width") applyWidth(msg.width ?? null);
  if (msg.type === "theme" && msg.colors) applyTheme(msg.colors);
  if (msg.type === "chatStyle" && typeof msg.css === "string") applyChatStyle(msg.css, msg.calloutTitles ?? {});
  if (msg.type === "rescued") rescuing?.(msg.ok === true);
  if (msg.type === "changes" && msg.paths) void onChanges(msg.paths, msg.hashes ?? {});
  if (msg.type === "open" && msg.path) {
    const next = msg.path;
    const how = msg.focusTitle ? "title" : "switch";
    void save().then((ok) => {
      // 저장하지 못한 내용이 있으면 페이지를 바꾸지 않고 부모 탭도 되돌린다.
      if (!ok && dirty()) {
        setStatus("저장하지 못해 페이지를 바꾸지 않았습니다", true);
        post({ type: "stay", path });
        return;
      }
      void load(next, how).catch((error) => setStatus(`불러오지 못했습니다: ${error instanceof Error ? error.message : String(error)}`, true));
    });
  }
});

/*
 * Paseo 단축키를 Paseo 창으로 넘긴다. 교차 출처 iframe 안의 키는 부모로 올라가지 않아, 편집기에 커서가 있으면
 * 커맨드 센터(⌘K) 같은 전역 단축키가 먹지 않는다. 편집기가 쓰는 조합만 남기고 나머지 ⌘(맥)·Ctrl(그 밖) 조합은 넘긴다.
 */
/** 편집기·입력칸이 쓰는 조합. 키는 event.code 기준(Alt 로 글자가 바뀌어도 같게). */
const EDITOR_KEYS = new Set([
  ...["b", "i", "u", "e", "d", "z", "y", "a", "c", "v", "x"].map((k) => `mod+${k}`),
  ...["enter", "backspace", "delete", "arrowup", "arrowdown", "arrowleft", "arrowright", "home", "end", "]", "["].map((k) => `mod+${k}`),
  ...["s", "h", "z", "x", "arrowup", "arrowdown", "arrowleft", "arrowright", "home", "end", "enter"].map((k) => `mod+shift+${k}`),
  ...["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "c", "arrowleft", "arrowright", "backspace"].map((k) => `mod+alt+${k}`),
]);
function keyName(event: KeyboardEvent) {
  if (event.code.startsWith("Key")) return event.code.slice(3).toLowerCase();
  if (event.code.startsWith("Digit")) return event.code.slice(5);
  if (event.code === "BracketLeft") return "[";
  if (event.code === "BracketRight") return "]";
  return event.key.toLowerCase();
}
window.addEventListener(
  "keydown",
  (event) => {
    const mod = MAC ? event.metaKey : event.ctrlKey;
    if (!mod || event.isComposing || ["Meta", "Control", "Shift", "Alt"].includes(event.key)) return;
    const name = `mod+${event.shiftKey ? "shift+" : ""}${event.altKey ? "alt+" : ""}${keyName(event)}`;
    if (EDITOR_KEYS.has(name)) return;
    // ⌘K 는 글을 골랐을 때만 링크, 아니면 커맨드 센터로 넘긴다.
    if (name === "mod+k" && document.activeElement !== titleEl && !(getSelection()?.isCollapsed ?? true)) return;
    event.preventDefault();
    event.stopPropagation();
    post({ type: "key", key: event.key, code: event.code, metaKey: event.metaKey, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey });
  },
  true,
);

// 코드 블록 복사 단추: Paseo 데스크톱은 iframe 의 클립보드 쓰기를 막아 Crepe 기본 복사가 조용히 실패한다.
// 코드를 부모(Paseo 화면)에 넘겨 대신 복사하게 한다.
editorEl.addEventListener(
  "click",
  (event) => {
    const button = (event.target as Element | null)?.closest(".milkdown-code-block .copy-button");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    const cm = button.closest(".milkdown-code-block")?.querySelector(".cm-editor");
    const text = cm ? EditorView.findFromDOM(cm as HTMLElement)?.state.doc.toString() : undefined;
    if (text !== undefined) post({ type: "copy", text });
  },
  true,
);

// 편집기를 누르거나 커서가 들어오면 이 칸이 Paseo 의 「지금 칸」 이 되게 알린다.
window.addEventListener("focus", () => post({ type: "focus" }));
window.addEventListener("pointerdown", () => post({ type: "focus" }), true);

/**
 * 다른 곳에서 파일이 바뀌면(세션이 쓴 것, 다른 칸) 고치는 중이 아닐 때 다시 읽는다. 고치는 중이면 미뤘다가 저장할 때 서버가 비교한다.
 * 알림은 Paseo 화면이 받아 넘긴다. 바뀐 원문 해시가 내가 아는 것과 같으면(내 저장) 다시 읽지 않는다.
 */
async function onChanges(paths: string[], hashes: Record<string, string>) {
  if (!paths.some((p) => p === path || path.startsWith(`${p}/`))) return;
  const hash = hashes[path];
  if (hash !== undefined && hash === (await hashOf(serverText))) return;
  void recheck();
}

// 편집기 밖(탭·사이드바·다른 앱)을 누르면 바로 저장한다. 칸을 닫아 iframe 이 사라지기 전에 저장이 끝나게 한다.
window.addEventListener("blur", () => void save());

// 창을 닫거나 숨길 때 미뤄 둔 저장을 한다. keepalive 는 본문 64KB 까지라 그보다 크면 위 blur 저장에 맡긴다.
window.addEventListener("pagehide", () => {
  if (!crepe || !dirty() || conflict || !serverHash) return;
  const body = JSON.stringify({ path, text: toFile(crepe.getMarkdown()), baseHash: serverHash });
  // 원격 화면은 부모가 대신 저장하므로 크기 제한이 없다.
  if (remote.__notesAsk) return void api("/api/page", { method: "PUT", body }).catch(() => {});
  if (body.length > 60_000) return;
  void fetch("/api/page", { method: "PUT", keepalive: true, headers: { "content-type": "application/json", "x-notes-token": token }, body }).catch(() => {});
});

document.getElementById("close-missing")?.addEventListener("click", () => post({ type: "close", path }));

const proseView = () => {
  let view: ProseView | null = null;
  crepe?.editor.action((ctx) => {
    view = ctx.get(editorViewCtx);
  });
  return view;
};

// 시험용: 주소에 debug=1 이 있으면 편집기 상태를 창에 내놓는다(평소에는 없다).
if (params.get("debug") === "1") Object.assign(window, { __notes: { view: proseView, blockSelectionKey } });

// 블록 손잡이 ⋮⋮ 를 클릭하면 노션식 블록 메뉴(서식·전환·복제·이동·삭제)를 띄운다.
installBlockMenu(proseView, (fn) => crepe?.editor.action(fn));

// ```html 블록 미리보기 틀(html-preview.ts). 색은 지금 테마 CSS 변수에서 읽는다.
installHtmlPreview(editorEl, () => {
  const style = getComputedStyle(document.documentElement);
  return { foreground: style.getPropertyValue("--notes-fg").trim(), surface0: style.getPropertyValue("--crepe-color-background").trim() };
});

// 그림 크기 손잡이(좌우·모서리). 다른 끌기보다 먼저 등록해 손잡이 누름을 먼저 받는다.
installImageResize(editorEl, proseView);

// 고른 블록 위나 그 손잡이를 끌면 묶음째 옮긴다. 블록 고르기보다 먼저 등록해 고른 블록 위에서 시작한 드래그를 먼저 받는다.
installGroupDrag(proseView);

// 글 바깥 여백·빈 곳에서 끌면 블록을 통째로 고른다(노션식). 제목·안내·떠 있는 메뉴·블록 손잡이 위에서는 시작하지 않는다.
installBlockDrag(
  proseView,
  (target) => {
    if (!crepe || conflict) return false;
    const pm = editorEl.querySelector(".ProseMirror");
    if (target === pm) return true;
    return target === document.documentElement || target === document.body || target.id === "page" || target === editorEl || target.classList.contains("milkdown");
  },
);

void load(path, params.get("focusTitle") ? "title" : "initial")
  .catch((error) => setStatus(`불러오지 못했습니다: ${error instanceof Error ? error.message : String(error)}`, true))
  .finally(() => post({ type: "ready" }));
