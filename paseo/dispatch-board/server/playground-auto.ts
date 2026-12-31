import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import type { PlaygroundControl } from "../shared/playground";
import { isInside } from "./core/system";
import { cli } from "./exec";
import { settings } from "./settings";

/*
 * component_playground 가 entry 파일만 받았을 때 나머지를 레포에서 찾는다: props 컨트롤(타입), CSS 진입 파일(@import 'tailwindcss'), next/font/local 글꼴.
 * 타입 검사는 CPU 를 0.5초 넘게 쓰므로 데몬 밖 프로세스(node -e)에서 한다. 인자: typescript.js, 파일, export 이름.
 * 고를 값이 정해진 것(리터럴 유니온)·켜고 끄는 것만 컨트롤로 만들고, node_modules 에서 온 props(DOM 속성 등)는 disabled 만 남기고 뺀다. children 은 글 칸으로 둔다(DOM 타입으로만 받는 것은 그리면 깨져서 뺀다).
 * 스토리(CSF)는 render 가 받는 args 를 props 로 보고, 기본값은 meta.args·story.args 에 적힌 글자 그대로의 값에서 읽는다.
 */
const TYPES_SCRIPT = `
const [, tsPath, file, name, alias] = process.argv, ts = require(tsPath), path = require("path");
const cfg = ts.findConfigFile(path.dirname(file), ts.sys.fileExists);
const options = cfg ? ts.parseJsonConfigFileContent({ ...ts.readConfigFile(cfg, ts.sys.readFile).config, files: [file], include: undefined }, ts.sys, path.dirname(cfg)).options : {};
Object.assign(options, { noEmit: true, skipLibCheck: true, strict: true, jsx: ts.JsxEmit.Preserve, types: [], incremental: false, composite: false });
options.module ??= ts.ModuleKind.ESNext; options.moduleResolution ??= ts.ModuleResolutionKind.Bundler;
const base = options.paths ?? {}, from = options.baseUrl ?? options.pathsBasePath ?? path.dirname(cfg ?? file);
if (alias) options.paths = { ...Object.fromEntries(Object.entries(base).map(([k, v]) => [k, v.map((p) => path.resolve(from, p))])), ...Object.fromEntries(Object.entries(JSON.parse(alias)).filter(([k]) => k.startsWith("@/")).map(([k, v]) => [k, [v]])) };
const program = ts.createProgram([file], options), checker = program.getTypeChecker(), source = program.getSourceFile(file);
const mod = checker.getSymbolAtLocation(source);
let symbol = mod && checker.getExportsOfModule(mod).find((s) => s.name === name);
if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
const type = symbol && checker.getTypeOfSymbolAtLocation(symbol, source);
const story = type && !type.getCallSignatures().length && type.getProperty("render");
const callable = story ? checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(story, source)) : type;
const param = callable && callable.getCallSignatures()[0]?.parameters[0];
const props = param && checker.getTypeOfSymbolAtLocation(param, source);
const defaults = {};
const visit = (n) => { if (ts.isFunctionLike(n)) { const p = n.parameters[0]; if (p && ts.isObjectBindingPattern(p.name)) { for (const e of p.name.elements) if (e.initializer) defaults[(e.propertyName ?? e.name).getText()] = e.initializer.getText().replace(/^['"]|['"]$/g, ""); } return; } ts.forEachChild(n, visit); };
for (const d of story ? [] : symbol?.declarations ?? []) visit(d);
const plain = (n) => { while (n && (ts.isSatisfiesExpression(n) || ts.isAsExpression(n) || ts.isParenthesizedExpression(n))) n = n.expression; if (n && ts.isIdentifier(n)) { const d = checker.getSymbolAtLocation(n)?.valueDeclaration; return d && ts.isVariableDeclaration(d) ? plain(d.initializer) : undefined; } return n; };
const readArgs = (n) => { const o = plain(n), a = o && ts.isObjectLiteralExpression(o) && o.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText() === "args"), v = a && plain(a.initializer);
  if (v && ts.isObjectLiteralExpression(v)) for (const p of v.properties) if (ts.isPropertyAssignment(p)) defaults[p.name.getText()] = p.initializer.getText().replace(/^['"]|['"]$/g, ""); };
if (story) { readArgs(source.statements.find(ts.isExportAssignment)?.expression); for (const d of symbol.declarations ?? []) readArgs(d.initializer); }
const controls = [], needed = [];
for (const s of props ? checker.getPropertiesOfType(props) : []) {
  const t = checker.getTypeOfSymbolAtLocation(s, source), parts = (t.isUnion() ? t.types : [t]).filter((x) => !(x.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)));
  const optional = s.flags & ts.SymbolFlags.Optional || t.isUnion() && t.types.some((x) => x.flags & ts.TypeFlags.Undefined);
  const d = s.declarations?.[0], own = s.name === "disabled" || d && !d.getSourceFile().fileName.includes("/node_modules/");
  if (s.name === "children") { if (own) controls.unshift({ name: "children", type: "text", default: "예시 글" }); continue; }
  const def = defaults[s.name] ?? /기본(?:값)?\\s*\`([^\`]+)\`|기본(?:값)?\\s+([\\w-]+)/.exec(ts.displayPartsToString(s.getDocumentationComment(checker)))?.slice(1).find(Boolean);
  const lits = parts.filter((x) => x.isStringLiteral() || x.isNumberLiteral()).map((x) => x.value);
  if (own && lits.length > 1 && lits.length <= 16) {
    if (lits.every((v) => typeof v === "number")) lits.sort((a, b) => a - b);
    const found = lits.find((v) => String(v) === def);
    controls.push({ name: s.name, type: "select", options: lits, ...(found === undefined ? {} : { default: found }) });
  } else if (own && parts.length && parts.every((x) => x.flags & ts.TypeFlags.BooleanLiteral)) controls.push({ name: s.name, type: "toggle", default: def === "true" });
  else if (story && parts.length === 1 && parts[0].flags & ts.TypeFlags.String && def !== undefined) controls.push({ name: s.name, type: "text", default: def });
  else if (story && parts.length === 1 && parts[0].flags & ts.TypeFlags.Number && Number.isFinite(Number(def))) controls.push({ name: s.name, type: "number", default: Number(def) });
  else if (!optional) needed.push(s.name);
}
// 빌린 스토리가 사본이 받지 않는 값을 주거나 필수 props 를 빠뜨리면(정본과 사본의 버전이 다름) 그려도 깨진다.
// 같은 패키지가 두 벌이라 생기는 오류(글에 import("경로") 가 든다)는 그리는 데 지장이 없어 뺀다.
const missing = alias ? program.getSemanticDiagnostics(source).filter((d) => [2322, 2739, 2740, 2741].includes(d.code)).map((d) => ts.flattenDiagnosticMessageText(d.messageText, " ")).filter((m) => !m.includes('import("')).map((m) => m.slice(0, 160)) : [];
console.log(JSON.stringify({ found: Boolean(props), controls, needed, missing }));`;

/** entry 의 export 가 받는 props 에서 컨트롤을 만든다. needed 는 값을 지어낼 수 없는 필수 props(배열·함수·글 등). */
export async function autoControls(typescript: string, entry: string, exportName: string, alias?: Record<string, string>) {
  const out = await cli("node", ["-e", TYPES_SCRIPT, typescript, entry, exportName, ...(alias && Object.keys(alias).length ? [JSON.stringify(alias)] : [])], { cwd: dirname(entry), timeout: 30_000 });
  return JSON.parse(out) as { found: boolean; controls: PlaygroundControl[]; needed: string[]; missing: string[] };
}

const gitFiles = async (root: string, pattern: string, globs: string[]) =>
  (await cli("git", ["-C", root, "grep", "--untracked", "-lE", pattern, "--", ...globs]).catch(() => "")).split("\n").filter(Boolean).map((f) => join(root, f));

/** 파일이 든 레포. git 은 Windows 에서도 `C:/…` 로 준다. */
const rootOf = async (file: string) => {
  const root = (await cli("git", ["-C", dirname(file), "rev-parse", "--show-toplevel"]).catch(() => "")).trim();
  return root && resolve(root);
};

export const isStory = (file: string) => /\.stories\.[jt]sx?$/.test(file);

export interface PlaygroundStory {
  file: string;
  name: string;
  /** 스토리의 import 를 돌릴 곳(esbuild --alias). */
  alias: Record<string, string>;
  /** 이 컴포넌트와 그 부품(select·select-root …)만 돌린 것. 곁들인 다른 컴포넌트가 정본과 달라 맞지 않을 때 쓴다. */
  ownAlias: Record<string, string>;
}

/** 스토리 파일에서 그릴 export: 조절판(Playground)이 있으면 그것, 없으면 첫 번째. */
export async function storyName(file: string) {
  const names = [...(await readFile(file, "utf8")).matchAll(/^export const (\w+)/gm)].map((m) => m[1]!);
  return names.includes("Playground") ? "Playground" : names[0];
}

/**
 * 부품을 조립하는 컴포넌트(Select.Root 등)를 그려 둔 스토리를 찾는다. 같은 레포의 `<파일 이름>.stories.tsx`(data-table-reorder 는 data-table 의 것도 봄), 없으면 디자인 시스템 정본(설정 stories)의 것.
 * 정본의 스토리는 import 를 entry 레포의 사본으로 돌려 그 레포의 코드로 그린다. React 가 둘이면 훅이 깨지므로 함께 돌린다.
 */
export async function findStory(entry: string, exportName: string): Promise<PlaygroundStory | null> {
  const base = basename(entry, extname(entry));
  const own = await rootOf(entry);
  const { stories } = settings;
  for (const root of new Set([own, stories?.repo])) {
    if (!root || !existsSync(root)) continue;
    const stem = (f: string) => basename(f, ".stories.tsx");
    const file = (await gitFiles(root, exportName, ["*.stories.tsx"])).filter((f) => base === stem(f) || base.startsWith(`${stem(f)}-`)).sort((a, b) => stem(b).length - stem(a).length)[0];
    const name = file && (await storyName(file));
    if (!file || !name) continue;
    const alias: Record<string, string> = {};
    if (stories && root !== own) {
      // entry 레포에 있는 사본만 돌린다. 없는 항목(스토리가 곁들인 폼 등)은 정본의 것으로 둔다.
      for (const [from, to] of [["ui", dirname(entry)], ["lib", join(dirname(dirname(entry)), "lib")]] as const) {
        for (const f of await readdir(join(root, stories.registry, from))) {
          if (!/\.tsx?$/.test(f) || f.includes(".test.") || !existsSync(join(to, f))) continue;
          const module = f.replace(/\.tsx?$/, "");
          alias[`@/${stories.registry}/${from}/${module}`] = join(to, f);
          if (from === "lib") alias[`@/lib/${module}`] = join(to, f);
        }
      }
      const require = createRequire(entry);
      for (const pkg of ["react", "react-dom", "react-hook-form"]) {
        try {
          alias[pkg] = dirname(require.resolve(`${pkg}/package.json`));
        } catch {
          // entry 레포가 쓰지 않는 패키지는 스토리 레포의 것을 그대로 쓴다.
        }
      }
    }
    const family = (from: string) => !stories || !from.startsWith(`@/${stories.registry}/ui/`) || basename(from) === base || basename(from).startsWith(`${stem(file)}-`) || basename(from) === stem(file);
    return { file, name, alias, ownAlias: Object.fromEntries(Object.entries(alias).filter(([from]) => family(from))) };
  }
  return null;
}

const appOf = (css: string) => {
  let app = dirname(css);
  while (!existsSync(join(app, "package.json")) && app !== dirname(app)) app = dirname(app);
  return app;
};

/** 이 체크아웃에서 고치고 있는 파일(기본 브랜치에서 갈라진 뒤의 커밋과 아직 커밋하지 않은 것). */
async function changedFiles(root: string) {
  const lines = await Promise.all([
    cli("git", ["-C", root, "diff", "--name-only", "origin/HEAD...HEAD"]).catch(() => ""),
    cli("git", ["-C", root, "diff", "--name-only", "HEAD"]).catch(() => ""),
    cli("git", ["-C", root, "ls-files", "--others", "--exclude-standard"]).catch(() => ""),
  ]);
  return [...new Set(lines.join("\n").split("\n").filter(Boolean))].map((f) => join(root, f));
}

/** 앞에서부터 같은 폴더 수. 클수록 entry 와 가까운 앱이다. */
function shared(a: string, b: string) {
  const x = dirname(a).split(sep);
  const y = dirname(b).split(sep);
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  return i;
}

/** 레포에서 entry 와 가장 가까운 Tailwind 진입 CSS. 거리가 같은 앱이 여럿이면(공용 패키지의 컴포넌트) 이 체크아웃에서 파일을 가장 많이 고친 앱, 없으면 첫 번째를 쓰고 나머지를 others 로 알린다. */
export async function autoCss(entry: string): Promise<{ css: string | null; others: string[]; working?: boolean }> {
  const root = await rootOf(entry);
  if (!root) return { css: null, others: [] };
  const files = (await gitFiles(root, "^@import ['\"]tailwindcss['\"]", ["*.css"])).sort((a, b) => shared(b, entry) - shared(a, entry) || a.localeCompare(b));
  const near = files.filter((f) => shared(f, entry) === shared(files[0]!, entry));
  if (near.length < 2) return { css: near[0] ?? null, others: [] };
  const changed = await changedFiles(root);
  const edits = (css: string) => changed.filter((f) => isInside(f, appOf(css))).length;
  const css = near.reduce((best, f) => (edits(f) > edits(best) ? f : best));
  return { css, others: near.filter((f) => f !== css).map((f) => relative(root, f)), working: edits(css) > 0 };
}

/** css 가 든 앱(가장 가까운 package.json)의 next/font/local 선언에서 변수·파일·굵기를 읽는다. src 가 글 하나인 것만 본다. */
export async function autoFonts(css: string) {
  const app = appOf(css);
  const fonts = new Map<string, { variable: string; src: string; weight?: string }>();
  for (const file of await gitFiles(app, "localFont\\(", ["*.ts", "*.tsx"])) {
    for (const [, body = ""] of (await readFile(file, "utf8")).matchAll(/localFont\(\{([\s\S]*?)\}\)/g)) {
      const value = (key: string) => new RegExp(`^\\s*${key}:\\s*['"]([^'"]+)['"]`, "m").exec(body)?.[1];
      const variable = value("variable");
      const src = value("src");
      if (!variable || !src || fonts.has(variable)) continue;
      const path = resolve(dirname(file), src);
      if (existsSync(path)) fonts.set(variable, { variable, src: path, weight: value("weight") });
    }
  }
  return [...fonts.values()];
}
