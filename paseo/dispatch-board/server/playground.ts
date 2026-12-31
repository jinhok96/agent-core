import { defineAgentTool } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { z } from "zod";
import type { PaseoApi } from "./paseo-api";
import { PLAYGROUND_KIND, playgroundControl, playgroundVariant, type PlaygroundCard, type PlaygroundValues } from "../shared/playground";
import { WINDOWS } from "./core/system";
import { cli } from "./exec";
import { autoControls, autoCss, autoFonts, findStory, isStory, storyName, type PlaygroundStory } from "./playground-auto";
import { dataFile, fullPath, pluginDir } from "./paths";
import { settings } from "./settings";

/*
 * 컴포넌트 플레이그라운드 서버 쪽(shared/playground.ts).
 * 번들: 카드 id 마다 entry 의 export 를 React·ReactDOM 과 함께 IIFE 한 파일로 묶는다. esbuild 는 이 플러그인의 의존성이고,
 * 플러그인 서버는 자기 폴더를 모르므로 PASEO_HOME 의 config.json 에 적힌 설치 경로에서 찾는다. bare import 는 entry 폴더 기준으로 풀린다.
 * CSS: css 진입 파일을 주면 그 레포에 깔린 Tailwind v4(@tailwindcss/node·oxide)로 번들 결과를 스캔해 만든다(파일 자체의 @source 도 따른다).
 * 결과는 데이터 폴더의 playground/<id>.json 에 두고 카드가 playground.read 로 읽는다. 14일 지난 번들은 지운다.
 */

const bundleDir = () => dataFile("playground");
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
const ASSET_LOADERS = ["png", "jpg", "jpeg", "gif", "webp", "svg", "woff", "woff2", "ttf"].map((ext) => `--loader:.${ext}=dataurl`);

/** 이 플러그인의 node_modules 안 파일. */
async function ownModule(...path: string[]) {
  const dir = await pluginDir();
  const file = dir ? join(dir, "node_modules", ...path) : "";
  if (!existsSync(file)) throw new Error(`${path.at(-1)} 가 없습니다(${file || "dispatch-board 설치 경로 없음"}). dispatch-board 폴더에서 npm ci 를 돌리세요.`);
  return file;
}

/** 실패한 명령의 stderr(없으면 메시지). execFile 오류 메시지에는 긴 명령줄이 통째로 들어가 그대로 쓰지 않는다. */
function stderrOf(error: unknown) {
  const stderr = (error as { stderr?: string }).stderr?.trim();
  return stderr || (error instanceof Error ? error.message : String(error));
}

function entrySource(entry: string, exportName: string) {
  return [
    'import { createElement } from "react";',
    'import { createRoot } from "react-dom/client";',
    `import * as M from ${JSON.stringify(entry)};`,
    `const C = M[${JSON.stringify(exportName)}];`,
    `if (C == null) throw new Error(${JSON.stringify(`${basename(entry)} 에 export ${exportName} 이 없습니다.`)});`,
    "window.__playground = (el) => { const root = createRoot(el); return (props) => root.render(createElement(C, props)); };",
  ].join("\n");
}

/** 스토리는 render(args) 를 컴포넌트로 그린다. args 는 meta·story 의 것 위에 카드의 props 를 얹고, decorators 는 안쪽(story)부터 감싼다. */
function storySource(story: PlaygroundStory) {
  return [
    'import { createElement } from "react";',
    'import { createRoot } from "react-dom/client";',
    `import * as M from ${JSON.stringify(story.file)};`,
    `const meta = M.default, story = M[${JSON.stringify(story.name)}];`,
    `if (story == null) throw new Error(${JSON.stringify(`${basename(story.file)} 에 스토리 ${story.name} 이 없습니다.`)});`,
    "const render = story.render ?? meta.render ?? ((args) => createElement(meta.component, args));",
    "const decorators = [story.decorators ?? [], meta.decorators ?? []].flat();",
    "function C(props) { const args = { ...meta.args, ...story.args, ...props }; const context = { args, parameters: {}, globals: {} };",
    "  const Story = () => render(args, context); return decorators.reduce((Inner, decorate) => () => decorate(Inner, context), Story)(); }",
    "window.__playground = (el) => { const root = createRoot(el); return (props) => root.render(createElement(C, props)); };",
  ].join("\n");
}

/* 레포 Tailwind 로 CSS 를 만드는 스크립트(node -e). 인자: css 진입 파일, 자동 감지로 스캔할 폴더. 결과 CSS 를 stdout 으로. */
const TAILWIND_SCRIPT = `
const { existsSync, readFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const [cssPath, scanDir] = process.argv.slice(1);
function load(name) {
  const paths = [dirname(cssPath)];
  for (let dir = dirname(cssPath); dir !== dirname(dir); dir = dirname(dir)) if (existsSync(join(dir, "node_modules/.pnpm"))) paths.push(join(dir, "node_modules/.pnpm"));
  return require(require.resolve(name, { paths }));
}
(async () => {
  const tw = load("@tailwindcss/node");
  const { Scanner } = load("@tailwindcss/oxide");
  const compiler = await tw.compile(readFileSync(cssPath, "utf8"), { base: dirname(cssPath), from: cssPath, onDependency() {} });
  const root = compiler.root === "none" ? [] : compiler.root === null ? [{ base: scanDir, pattern: "**/*", negated: false }] : [{ ...compiler.root, negated: false }];
  const css = compiler.build(new Scanner({ sources: [...root, ...compiler.sources] }).scan());
  process.stdout.write(tw.optimize(css, { minify: true }).code);
})().catch((e) => { console.error(e && e.message ? e.message : String(e)); process.exit(1); });
`;

async function bundle(entry: string, exportName: string, cssEntry: string | null, story: PlaygroundStory | null) {
  const out = await mkdtemp(join(tmpdir(), "playground-"));
  try {
    // Windows 의 .bin 은 .cmd 라 따옴표와 | 가 든 인자가 cmd.exe 를 거친다. 실행 파일을 바로 부른다.
    const bin = await (WINDOWS ? ownModule("@esbuild", `win32-${process.arch}`, "esbuild.exe") : ownModule(".bin", "esbuild"));
    await cli(
      bin,
      [
        "--bundle",
        "--format=iife",
        "--platform=browser",
        "--target=es2020",
        "--jsx=automatic",
        "--loader=tsx",
        "--sourcefile=playground-entry.tsx",
        '--define:process.env.NODE_ENV="production"',
        // 브라우저에 없는 process 를 읽는 패키지(next/link 등)가 있다.
        "--banner:js=var process=globalThis.process||{env:{}};",
        "--minify",
        "--log-level=error",
        ...ASSET_LOADERS,
        ...Object.entries(story?.alias ?? {}).map(([from, to]) => `--alias:${from}=${to}`),
        `--outfile=${join(out, "bundle.js")}`,
      ],
      { cwd: dirname(entry), input: story ? storySource(story) : entrySource(entry, exportName), timeout: 60_000 },
    ).catch((error: unknown) => {
      throw new Error(`번들 실패:\n${stderrOf(error)}`);
    });
    const js = await readFile(join(out, "bundle.js"), "utf8");
    // 컴포넌트가 import 한 .css 는 esbuild 가 bundle.css 로 따로 낸다.
    const imported = existsSync(join(out, "bundle.css")) ? await readFile(join(out, "bundle.css"), "utf8") : "";
    const tailwind = cssEntry
      ? await cli("node", ["-e", TAILWIND_SCRIPT, cssEntry, out], { cwd: out, timeout: 60_000 }).catch((error: unknown) => {
          throw new Error(`CSS 생성 실패(${cssEntry}):\n${stderrOf(error)}`);
        })
      : "";
    return { js, css: `${tailwind}\n${imported}` };
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

async function prune() {
  const now = Date.now();
  for (const name of await readdir(bundleDir()).catch(() => [] as string[])) {
    const path = join(bundleDir(), name);
    // 겹친 호출이 먼저 지운 파일일 수 있다.
    const mtime = (await stat(path).catch(() => null))?.mtimeMs;
    if (mtime !== undefined && now - mtime > KEEP_MS) await rm(path, { force: true });
  }
}

const FONT_TYPES: Record<string, string> = { ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf" };
const fontInput = z.object({
  variable: z.string().regex(/^--[\w-]+$/).describe("앱이 글꼴을 넣는 CSS 변수. 예: --font-pretendard"),
  src: z.string().describe("글꼴 파일 절대경로(.woff2·.woff·.ttf·.otf)."),
  weight: z.string().optional().describe("@font-face font-weight. 가변 글꼴은 축 범위(예: \"45 920\"), 없으면 400 으로 고정된다."),
});

/** next/font 처럼 <html> 에 붙는 글꼴 변수를 프레임에서도 정의한다. 글꼴은 data URL 로 싣는다(HtmlFrame CSP 가 font-src data: 를 허용). */
async function fontCss(fonts: z.infer<typeof fontInput>[]) {
  const faces = await Promise.all(
    fonts.map(async (font, i) => {
      const src = fullPath(font.src);
      const type = FONT_TYPES[extname(src).toLowerCase()];
      if (!type || !existsSync(src)) throw new Error(`글꼴 파일이 없거나 형식이 아닙니다: ${src}`);
      const data = (await readFile(src)).toString("base64");
      const weight = font.weight ? `font-weight:${font.weight};` : "";
      return { face: `@font-face{font-family:"playground-font-${i}";src:url(data:${type};base64,${data});${weight}font-display:block}`, decl: `${font.variable}:"playground-font-${i}";` };
    }),
  );
  return faces.length ? `${faces.map((f) => f.face).join("\n")}\n:root{${faces.map((f) => f.decl).join("")}}` : "";
}

export const componentPlayground = defineAgentTool({
  name: "component_playground",
  title: "컴포넌트 플레이그라운드",
  description: [
    "레포의 React 컴포넌트를 채팅 카드에서 실제로 그려, props 컨트롤(텍스트·선택·토글·숫자)로 바꿔 가며 사용자에게 보여 준다.",
    "이미 있는 컴포넌트의 variant·크기·색·문구 조합을 사용자가 정해야 할 때 쓴다. 글로는 모양이 보이지 않으니 AskUserQuestion 으로 묻지 않는다.",
    "열려 있는 화면 안에서 주변과 함께 보고 골라야 하면 page_looks, 아직 코드에 없는 새 디자인 HTML 여러 개 중 고르면 design_pick 을 쓴다.",
    "두세 안 중 하나를 고르게 할 때는(「soft 유지 / solid 로 변경」) compare 에 안마다 label·props 를 주면 나란히 그리고 누른 안을 받는다. 지금 모습도 한 안으로 넣는다.",
    "보통 title·entry·exportName(과 compare)만 주면 된다. controls·css·fonts 를 빼면 props 타입, 레포의 Tailwind 진입 CSS, next/font/local 선언에서 찾고 무엇을 썼는지 결과에 적는다.",
    `부품을 조립하는 컴포넌트(Select 등)는 컴포넌트 파일만 주면 같은 이름의 스토리${settings.stories ? `(없으면 ${settings.stories.name}의 스토리)` : ""}로 그린다. 스토리 파일(.stories.tsx)을 entry 로, 스토리 이름을 exportName 으로 줘도 된다.`,
    "스토리가 없는데 배열·함수·JSX 가 필요하면 예시 데이터를 채워 감싼 .tsx 를 그 레포 안 임시 파일로 만들어 entry 로 주고, 부른 뒤 지운다.",
    "서버가 entry 파일의 export 를 React·ReactDOM 과 함께 esbuild 로 한 파일로 묶는다(bare import·tsconfig paths 는 entry 폴더 기준으로 풀리므로 의존성이 설치된 체크아웃의 파일을 준다).",
    "Tailwind 로 스타일을 입히는 컴포넌트는 css 에 앱의 CSS 진입 파일(@import 'tailwindcss' 가 있는 globals.css 등)을 주면 그 레포의 Tailwind v4 로 CSS 를 만들어 넣는다.",
    "CSS 가 next/font 같은 런타임 글꼴 변수(var(--font-pretendard) 등)를 쓰면 fonts 에 변수·글꼴 파일·굵기 범위(next/font 설정의 weight)를 줘야 글자 모양이 앱과 같다.",
    "사용자가 조합을 골라 「이 조합으로」를 누르면 「[플레이그라운드] <제목>」 과 props JSON 코드 블록이 사용자 메시지로 다음 턴에 온다.",
    "부른 뒤에는 컴포넌트를 다시 설명하거나 묻지 말고 턴을 마쳐 답을 기다린다. 번들·CSS 실패는 오류로 돌아오니 원인을 고쳐 다시 부른다.",
  ].join(" "),
  input: z.object({
    title: z.string().describe("카드 위에 보일 제목. 예: 「Button 변형을 골라 주세요」"),
    entry: z.string().describe("컴포넌트를 export 하는 .tsx/.ts/.jsx 절대경로(~/… 가능)."),
    exportName: z.string().optional().describe("그릴 export 이름. 기본 default(스토리 파일이면 Playground)."),
    css: z.string().optional().describe("CSS 진입 파일 절대경로. 빼면 entry 와 가까운 앱의 것을 쓴다. 공용 패키지의 컴포넌트를 특정 앱 모습으로 보이려면 그 앱 것을 준다."),
    fonts: z.array(fontInput).optional().describe("앱이 next/font 등으로 런타임에 넣는 글꼴 변수. CSS 가 var(--font-…) 로 가리키는 글꼴을 같은 모양으로 그린다. 빼면 앱의 next/font/local 선언에서 찾는다."),
    controls: z
      .array(playgroundControl)
      .optional()
      .describe('props 컨트롤. 빼면 타입에서 만든다(compare 를 주면 만들지 않음). compare 와 함께 주면 모든 안에 같이 적용된다. name 은 prop 이름(children 도 가능). 예: [{"name":"variant","type":"select","options":["solid","outline"]},{"name":"children","type":"text","default":"저장"},{"name":"disabled","type":"toggle"},{"name":"size","type":"select","options":[32,40,48]}]'),
    compare: z
      .array(playgroundVariant)
      .min(2)
      .max(6)
      .optional()
      .describe('나란히 비교할 안 2~6개. 예: [{"label":"지금(soft)","props":{"variant":"soft","children":"저장"}},{"label":"solid","props":{"variant":"solid","children":"저장"}}]'),
  }),
  async execute(input, { agent, paseo }) {
    const entry = fullPath(input.entry);
    if (!existsSync(entry) || !statSync(entry).isFile()) return { isError: true, text: `entry 파일이 없습니다: ${entry}` };
    const givenCss = input.css ? fullPath(input.css) : null;
    if (givenCss && !existsSync(givenCss)) return { isError: true, text: `css 파일이 없습니다: ${givenCss}` };
    const names = (input.controls ?? []).map((c) => c.name);
    const dup = names.find((n, i) => names.indexOf(n) !== i);
    if (dup) return { isError: true, text: `컨트롤 name 이 겹칩니다: ${dup}` };
    let exportName = input.exportName?.trim() || "default";
    const labels = (input.compare ?? []).map((v) => v.label);
    if (new Set(labels).size !== labels.length) return { isError: true, text: `compare label 이 겹칩니다: ${labels.join(", ")}` };
    let built: { js: string; css: string };
    let controls = input.controls ?? [];
    const notes: string[] = [];
    try {
      const typescript = await ownModule("typescript", "lib", "typescript.js");
      if (isStory(entry) && !input.exportName) exportName = (await storyName(entry)) ?? exportName;
      let auto = isStory(entry) ? null : await autoControls(typescript, entry, exportName).catch(() => null);
      // 컨트롤을 만들 수 있고 지어낼 수 없는 필수 props 가 없어야 그대로 그린다. controls·compare 를 받았으면 컴포넌트로 읽히기만 하면 된다.
      const usable = auto?.found && (input.controls || input.compare || (auto.controls.length > 0 && !auto.needed.length));
      let story = isStory(entry) ? { file: entry, name: exportName, alias: {}, ownAlias: {} } : usable ? null : await findStory(entry, exportName);
      if (story && story.file !== entry) notes.push(`파일만으로 그릴 수 없는 컴포넌트라 스토리로 그림: ${story.file} (${story.name}). props 이름은 스토리의 args 입니다`);
      if (story) auto = await autoControls(typescript, story.file, story.name, story.alias);
      if (story && auto?.missing.length) {
        story = { ...story, alias: story.ownAlias };
        auto = await autoControls(typescript, story.file, story.name, story.alias);
        notes.push(`곁들인 다른 컴포넌트는 ${settings.stories?.name}의 것으로 그림(이 레포의 사본과 버전이 다름)`);
      }
      if (auto?.missing.length) return { isError: true, text: `스토리(${story?.file})가 이 레포의 컴포넌트와 맞지 않습니다: ${auto.missing[0]}. 예시 데이터로 감싼 .tsx 를 entry 로 주세요.` };
      if (!input.controls && !input.compare) {
        auto ??= { found: false, controls: [], needed: [], missing: [] };
        if (!auto.controls.length && !story) return { isError: true, text: `${exportName} 의 props 에서 컨트롤로 만들 것을 찾지 못했습니다${auto.found ? "" : "(컴포넌트 타입을 읽지 못함)"}. controls 를 직접 주거나, 부품을 조립하는 컴포넌트면 예시로 감싼 .tsx 를 entry 로 주세요.` };
        if (auto.needed.length && !story) return { isError: true, text: `${exportName} 에는 지어낼 수 없는 필수 props 가 있고 맞는 스토리도 없습니다: ${auto.needed.join(", ")}. 예시 데이터로 감싼 .tsx 를 entry 로 주세요(없어도 그려지면 controls 를 직접 주세요).` };
        controls = auto.controls;
        if (controls.length) notes.push(`타입에서 만든 컨트롤: ${controls.map((c) => c.name).join(", ")}`);
      }
      const found = givenCss ? { css: givenCss, others: [] } : await autoCss(entry);
      if (!givenCss && found.css) notes.push(`찾은 CSS: ${found.css}${found.others.length ? `(${found.working ? "이 체크아웃에서 고치고 있는 앱. " : ""}같은 거리의 다른 앱: ${found.others.join(", ")}. 다른 앱 모습이어야 하면 css 를 주고 다시 부르세요)` : ""}`);
      const fonts = input.fonts ?? (found.css ? await autoFonts(found.css) : []);
      if (!input.fonts && fonts.length) notes.push(`찾은 글꼴: ${fonts.map((f) => f.variable).join(", ")}`);
      built = await bundle(entry, exportName, found.css, story);
      built.css = `${await fontCss(fonts)}\n${built.css}`;
    } catch (error) {
      return { isError: true, text: error instanceof Error ? error.message : String(error) };
    }
    const card: PlaygroundCard = { id: `playground-${Date.now()}-${randomUUID().slice(0, 8)}`, title: input.title.trim(), entry, exportName, controls, compare: input.compare, sent: null };
    await mkdir(bundleDir(), { recursive: true });
    await prune();
    await writeFile(join(bundleDir(), `${card.id}.json`), JSON.stringify(built));
    await paseo.agents.ref(agent.id).timeline.append({ type: "plugin", id: card.id, kind: PLAYGROUND_KIND, version: 1, data: card });
    const kb = Math.round((built.js.length + built.css.length) / 1024);
    return { text: `플레이그라운드 카드를 띄웠습니다(번들 ${kb}KB). 턴을 마치고 사용자의 「[플레이그라운드]」 메시지를 기다리세요.${notes.map((n) => `\n- ${n}`).join("")}` };
  },
});

export async function readPlayground(input: { id: string }) {
  const path = join(bundleDir(), `${basename(input.id)}.json`);
  if (!existsSync(path)) throw new Error("번들이 없습니다(14일이 지나 지워졌을 수 있습니다). 세션에 다시 띄워 달라고 하세요.");
  return readFile(path);
}

/** 고른 props 를 세션에 사용자 메시지로 보내고, 카드에 마지막으로 보낸 조합을 남긴다. */
export async function sendPlayground(paseo: PaseoApi, input: { agentId: string; card: PlaygroundCard; values: PlaygroundValues; picked?: string }) {
  const text = [
    `[플레이그라운드] ${input.card.title}${input.picked ? ` — ${input.picked}` : ""}`,
    `컴포넌트: ${input.card.entry} (${input.card.exportName})`,
    "```json",
    JSON.stringify(input.values, null, 2),
    "```",
  ].join("\n");
  const handle = paseo.agents.ref(input.agentId);
  const row = (sent: PlaygroundCard["sent"]) => ({ type: "plugin" as const, id: input.card.id, kind: PLAYGROUND_KIND, version: 1, data: { ...input.card, sent } });
  // 같은 id 로 다시 붙이면 행이 옮겨질 수 있어, 보낼 메시지보다 먼저 붙여 카드가 내 메시지 위에 남게 한다.
  await handle.timeline.append(row(input.values));
  await handle.send(text, { activeTurnBehavior: "queue" }).catch(async (error: unknown) => {
    await handle.timeline.append(row(input.card.sent)).catch(() => {});
    throw error;
  });
  return { ok: true };
}
