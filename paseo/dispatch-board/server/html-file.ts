import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { readdir, readFile, realpath } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import type { PaseoApi } from "./paseo-api";
import { HTML_FILE_KIND, htmlPathsIn } from "../shared/html-file";
import { cli } from "./exec";
import { fullPath } from "./paths";
import type { TurnItem } from "./turn-rows";

/**
 * HTML 을 HtmlFrame(저장소·네트워크가 막힌 격리 프레임)에서 그대로 돌게 고친다.
 * 스크립트가 나중에 붙이는 img 는 `images`(원래 src → data URL)로 바꿔 끼운다.
 * localStorage 는 읽기만 해도 막혀 메모리 객체로 대신하고, history.replaceState 는 막히면(SecurityError) 건너뛴다.
 * ui-diff report.html 과 채팅의 HTML 파일 카드가 함께 쓴다.
 */
export function frameHtml(html: string, images: Record<string, string>) {
  const shim = `<script>(function () {
  var images = ${JSON.stringify(images).replace(/</g, "\\u003c")};
  try { window.localStorage; } catch (e) { Object.defineProperty(window, "localStorage", { value: {}, configurable: true }); }
  var replaceState = history.replaceState;
  history.replaceState = function () { try { replaceState.apply(history, arguments); } catch (e) {} };
  function find(ref) { return images[ref] || images[String(ref).replace(/^\\.\\//, "")]; }
  function fix(el) {
    if (el.tagName === "IMG") { var src = find(el.getAttribute("src")); if (src) el.setAttribute("src", src); }
    var style = el.getAttribute("style");
    if (style && style.indexOf("url(") >= 0) {
      var next = style.replace(/url\\(\\s*(["']?)([^"')]+)\\1\\s*\\)/g, function (all, q, ref) { var url = find(ref); return url ? 'url("' + url + '")' : all; });
      if (next !== style) el.setAttribute("style", next);
    }
  }
  new MutationObserver(function (records) {
    records.forEach(function (r) {
      if (r.type === "attributes") return fix(r.target);
      r.addedNodes.forEach(function (n) {
        if (n.nodeType !== 1) return;
        fix(n);
        n.querySelectorAll("img,[style]").forEach(fix);
      });
    });
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "style"] });
})();</script>`;
  // doctype 앞에 스크립트가 오면 quirks mode 로 그려지므로 doctype 뒤에 넣는다.
  const doctype = html.match(/^\uFEFF?\s*<!doctype[^>]*>/i)?.[0] ?? "";
  return doctype + shim + html.slice(doctype.length);
}

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};
/** 한 파일에 실을 자산의 합. 넘으면 나머지는 싣지 않는다(카드가 수십 MB 를 받지 않게). */
const MAX_ASSET_BYTES = 30 * 1024 * 1024;

/** 파일이 든 git 레포 최상위, 레포 밖이면 파일 폴더. 상대경로는 이 안에서만 푼다(file-preview 와 같다). */
function rootOf(file: string) {
  const dir = dirname(file);
  // 시안 카드는 같은 폴더의 파일 여럿을 한꺼번에 읽는다. 묻는 중이면 그 답을 나눠 쓴다.
  const asking = roots.get(dir);
  if (asking) return asking;
  const root = cli("git", ["-C", dir, "rev-parse", "--show-toplevel"]).then((out) => out.trim() || dir, () => dir);
  roots.set(dir, root);
  void root.then(() => roots.delete(dir));
  return root;
}
const roots = new Map<string, Promise<string>>();

async function replaceAsync(text: string, re: RegExp, fn: (...m: string[]) => Promise<string>) {
  const parts: Promise<string>[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    parts.push(Promise.resolve(text.slice(last, m.index)), fn(...m));
    last = m.index + m[0].length;
  }
  parts.push(Promise.resolve(text.slice(last)));
  return (await Promise.all(parts)).join("");
}

/** 문서를 만들며 들여다본 파일·폴더의 상태(없음 포함)를 적어 두고, 그 뒤 하나라도 달라졌는지 본다. */
function lookout() {
  const seen = new Map<string, string>();
  const stat = (path: string) => {
    try {
      return statSync(path, { bigint: true });
    } catch {
      return null;
    }
  };
  // ctime 은 내용·권한·이름을 바꾸면 늘 바뀌고 mtime 과 달리 되돌려 쓸 수 없다.
  const stamp = (s: ReturnType<typeof stat>) => (s ? `${s.dev}:${s.ino}:${s.size}:${s.ctimeNs}` : "");
  return {
    /** 읽기 전에 부른다. 같은 경로를 다시 봤을 때 처음과 다르면 그 뒤 되돌아와도 달라진 것으로 둔다. */
    look(path: string) {
      const s = stat(path);
      const now = stamp(s);
      seen.set(path, (seen.get(path) ?? now) === now ? now : "changed");
      return s;
    },
    unchanged: () => [...seen].every(([path, was]) => stamp(stat(path)) === was),
  };
}
type Look = ReturnType<typeof lookout>["look"];

/** 상대경로 자산을 읽어 싣는다. 외부 주소·data URL·앵커는 그대로 둔다. */
function assets(root: string, look: Look) {
  let budget = MAX_ASSET_BYTES;
  let missing = 0;
  // 이미 실은 자산의 자리표. 문서마다 새로 지어 원문의 글자와 겹치지 않는다.
  const mark = `\0${randomUUID()}:`;
  const resolveRef = (ref: string, from: string) => {
    // `${…}` 가 든 경로는 스크립트 템플릿이라 여기서 풀 수 없다(4단계가 폴더의 이미지를 실어 런타임에 바꾼다).
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref) || !ref.trim() || ref.startsWith(mark) || ref.includes("${")) return null;
    let clean = ref.split(/[?#]/)[0];
    try {
      clean = decodeURI(clean);
    } catch {}
    const abs = clean.startsWith("/") ? (clean.startsWith(`${root}/`) ? clean : join(root, clean)) : resolve(from, clean);
    // Windows 에서 다른 드라이브나 네트워크 폴더로 나가면 절대 경로가 나온다.
    const inside = relative(root, abs);
    if (inside.startsWith("..") || isAbsolute(inside)) return null;
    return abs;
  };
  /** 상대경로를 읽는다. 없거나 예산을 넘으면 null(셀 때만 missing 에 더한다). */
  const read = async (ref: string, from: string, count = true) => {
    const abs = resolveRef(ref, from);
    if (!abs) return null;
    const stat = look(abs);
    const size = stat?.isFile() ? Number(stat.size) : -1;
    if (size < 0 || size > budget) {
      if (count) missing++;
      return null;
    }
    budget -= size;
    return { abs, data: await readFile(abs) };
  };
  const dataUrl = async (ref: string, from: string, count = true) => {
    const file = await read(ref, from, count);
    return file ? `data:${MIME[extname(file.abs).toLowerCase()] ?? "application/octet-stream"};base64,${file.data.toString("base64")}` : null;
  };
  /** 문서에는 data URL 대신 자리표를 두고 끝에 한 번에 바꾼다(뒤 단계의 정규식이 몇 MB 의 base64 를 되풀이해 훑지 않게). */
  const slots: string[] = [];
  const slot = async (ref: string, from: string) => {
    const url = await dataUrl(ref, from);
    return url ? `${mark}${slots.push(url) - 1}\0` : null;
  };
  /** CSS 의 url(...) 을 CSS 파일 폴더 기준으로 싣는다. */
  const css = (text: string, from: string) =>
    replaceAsync(text, /url\(\s*(["']?)([^"')]+)\1\s*\)/g, async (all, _q, ref) => {
      const url = await slot(ref, from);
      return url ? `url("${url}")` : all;
    });
  /** 문서를 자리표에서 잘라, 원문 조각과 data URL 을 번갈아 준다(홀수 번째가 data URL). */
  const fill = (text: string) => text.split(new RegExp(`${mark}(\\d+)\0`)).map((part, i) => (i % 2 ? slots[Number(part)] : part));
  return { read, dataUrl, slot, css, fill, missing: () => missing };
}

const IMAGE_FILE = /\.(?:png|jpe?g|gif|svg|webp|avif)$/i;
const SKIP_DIRS = new Set(["node_modules", ".git"]);
const MAX_DEPTH = 4;

/** dir 아래 이미지 파일의 상대경로(/ 구분). 숨김·node_modules 는 건너뛰고 MAX_DEPTH 단계까지만 내려간다. */
async function imagesUnder(dir: string, look: Look, prefix = "", depth = 0): Promise<string[]> {
  look(join(dir, prefix));
  const entries = await readdir(join(dir, prefix), { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    if (e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory() && depth < MAX_DEPTH) out.push(...(await imagesUnder(dir, look, rel, depth + 1)));
    else if (e.isFile() && IMAGE_FILE.test(e.name)) out.push(rel);
  }
  return out;
}

/** 세션이 만든 HTML 파일을 상대경로 스크립트·스타일·이미지·폰트를 실어 HtmlFrame 에서 그대로 돌게 고친다. */
export async function readHtmlFile(input: { path: string }) {
  const { parts, missing } = await embed(input);
  return { html: parts.join(""), missing };
}

/**
 * readHtmlFile 의 html 을 UTF-8 바이트로. 몇 MB 문자열을 만들어 인코딩하지 않고 base64 조각을 그대로 잇는다.
 * `unchanged` 는 그 뒤로 HTML·자산이 그대로인지 디스크에서 본다.
 */
export async function readHtmlBytes(input: { path: string }) {
  const { parts, unchanged } = await embed(input);
  return { html: Buffer.concat(parts.map((part, i) => Buffer.from(part, i % 2 ? "latin1" : "utf8"))), unchanged };
}

/** `parts` 는 원문 조각과 실은 자산의 data URL 이 번갈아 나온다(홀수 번째가 data URL). */
async function embed({ path }: { path: string }) {
  const named = fullPath(path);
  if (!/\.html?$/i.test(named)) throw new Error(`HTML 파일이 아닙니다: ${named}`);
  const { look, unchanged } = lookout();
  if (!look(named)) throw new Error(`파일이 없습니다: ${named}`);
  // git 은 레포 최상위를 심볼릭 링크를 푼 경로로 준다(/tmp 는 /private/tmp). 파일도 풀어야 자산이 레포 안으로 판정된다.
  const file = await realpath(named);
  const base = dirname(file);
  const a = assets(await rootOf(file), look);
  let html = await readFile(file, "utf8");
  // 1. <script src> 는 내용을 그 자리에 넣는다(CSP 가 인라인 스크립트만 허용한다).
  html = await replaceAsync(html, /<script\b([^>]*?)\ssrc\s*=\s*(["'])([^"']+)\2([^>]*)>\s*<\/script>/gi, async (all, pre, _q, ref, post) => {
    const js = await a.read(ref, base);
    return js ? `<script${pre}${post}>${js.data.toString("utf8").replace(/<\/script/gi, "<\\/script")}</script>` : all;
  });
  // 2. <link rel=stylesheet href> 는 <style> 로 바꾸고 그 안의 url() 도 싣는다.
  html = await replaceAsync(html, /<link\b[^>]*>/gi, async (tag) => {
    const href = /\shref\s*=\s*(["'])([^"']+)\1/i.exec(tag)?.[2];
    if (!href || !/\srel\s*=\s*(["']?)stylesheet\1/i.test(tag)) return tag;
    const sheet = await a.read(href, base);
    return sheet ? `<style>${await a.css(sheet.data.toString("utf8"), dirname(sheet.abs))}</style>` : tag;
  });
  // 3. 이미지·미디어 src·poster 와 문서 안 CSS 의 url() 을 data URL 로 바꾼다.
  html = await replaceAsync(html, /\s(src|poster)\s*=\s*(["'])([^"']+)\2/gi, async (all, attr, q, ref) => {
    const url = await a.slot(ref, base);
    return url ? ` ${attr}=${q}${url}${q}` : all;
  });
  html = await a.css(html, base);
  // 4. 스크립트가 문자열로 만드는 이미지 경로는 img 가 붙을 때 바꿔 끼운다(없는 것은 세지 않는다. 경로가 아닌 문자열일 수 있다).
  const images: Record<string, string> = {};
  for (const [, , ref] of html.matchAll(/(["'`])([^"'`\s<>]+\.(?:png|jpe?g|gif|svg|webp|avif))\1/gi)) {
    if (images[ref]) continue;
    const url = await a.dataUrl(ref, base, false);
    if (url) images[ref] = url;
  }
  // 5. 스크립트가 템플릿(`designs/${id}/a.png`)으로 경로를 조립하면 문자열로 찾을 수 없으므로, HTML 폴더 아래 이미지를 상대경로 키로 싣는다.
  if (/`[^`]*\$\{[^`]*\.(?:png|jpe?g|gif|svg|webp|avif)/i.test(html)) {
    for (const rel of await imagesUnder(base, look)) {
      if (images[rel]) continue;
      const url = await a.dataUrl(rel, base, false);
      if (url) images[rel] = url;
    }
  }
  return { parts: a.fill(frameHtml(html, images)), unchanged, missing: a.missing() };
}

/** 한 턴에 붙이는 카드 수. */
const MAX_CARDS = 3;

/**
 * 턴이 끝나면 그 턴(items, turnItems 가 읽은 기록) 답변에 적힌 HTML 파일마다 카드 행을 타임라인 끝에 붙인다.
 * 행 id 는 파일 경로라 같은 파일을 다시 말하면 앞 카드를 새 카드로 바꾼다.
 * ui-diff 결과 폴더의 report.html 은 「화면 비교」 카드가, design_pick 으로 낸 시안은 「시안 고르기」 카드가 이미 보여 주므로 뺀다.
 */
export async function appendHtmlCards(paseo: PaseoApi, agentId: string, items: TurnItem[]) {
  const handle = paseo.agents.ref(agentId);
  const text = items
    .filter((item) => item.type === "assistant_message")
    .map((item) => item.text ?? "")
    .join("\n");
  // 시안 고르기 카드가 이미 보여 주는 시안은 뺀다.
  const picked = new Set(
    items
      .filter((item) => item.type === "tool_call" && /design_pick$/.test(item.name ?? ""))
      .flatMap((item) => (Array.isArray(item.detail?.input?.paths) ? item.detail.input.paths : []))
      .map((p) => fullPath(String(p))),
  );
  const paths = htmlPathsIn(text)
    .map((p) => fullPath(p))
    // Windows 에서 `//호스트/…` 는 네트워크 폴더다. 답변에 적혔다고 그 컴퓨터에 접속하지 않는다.
    .filter((p) => !p.startsWith("\\\\") && !picked.has(p) && existsSync(p) && statSync(p).isFile() && !existsSync(join(dirname(p), "results.json")));
  for (const path of paths.slice(0, MAX_CARDS)) {
    await handle.timeline.append({ type: "plugin", id: `html-file:${path}`, kind: HTML_FILE_KIND, version: 1, data: { path, at: Date.now() } });
  }
}
