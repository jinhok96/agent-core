import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ComponentOption } from "../shared/contracts";

const run = promisify(execFile);

/** 이 플러그인의 typescript. 서버는 번들로 돌아 자기 폴더를 모르므로 데몬의 config.json(configFile)에 적힌 설치 경로에서 찾는다. */
async function typescriptPath(configFile: string) {
  const config = JSON.parse(await readFile(configFile, "utf8")) as { plugins?: Record<string, { path?: string }> };
  const dir = config.plugins?.["ab-browser"]?.path;
  if (!dir) throw new Error("config.json 에 ab-browser 설치 경로가 없습니다");
  return join(dir, "node_modules/typescript/lib/typescript.js");
}

/*
 * 컴포넌트가 받는 옵션을 타입에서 읽는다: 레포 안에서 선언한 props 중 고를 값이 정해진 것(리터럴 유니온)과 켜고 끄는 것(boolean).
 * 기본값은 구조 분해의 초깃값, 없으면 설명의 「기본 `x`」. 타입 검사는 0.5초쯤 CPU 를 쓰므로 데몬 밖 프로세스에서 한다.
 */
const SCRIPT = `
const [, tsPath, file, name] = process.argv, ts = require(tsPath), path = require("path");
const cfg = ts.findConfigFile(path.dirname(file), ts.sys.fileExists);
const options = cfg ? ts.parseJsonConfigFileContent({ ...ts.readConfigFile(cfg, ts.sys.readFile).config, files: [file], include: undefined }, ts.sys, path.dirname(cfg)).options : {};
Object.assign(options, { noEmit: true, skipLibCheck: true, strict: true, jsx: ts.JsxEmit.Preserve, types: [], incremental: false, composite: false });
options.module ??= ts.ModuleKind.ESNext; options.moduleResolution ??= ts.ModuleResolutionKind.Bundler;
const program = ts.createProgram([file], options), checker = program.getTypeChecker();
let fn;
const visit = (n) => { if (ts.isFunctionDeclaration(n) && n.name?.text === name) fn = n;
  else if (ts.isVariableDeclaration(n) && n.name.getText() === name && n.initializer) { let i = n.initializer; while (i && ts.isCallExpression(i)) i = i.arguments[0]; if (i && (ts.isArrowFunction(i) || ts.isFunctionExpression(i))) fn = i; }
  ts.forEachChild(n, visit); };
visit(program.getSourceFile(file));
const p = fn?.parameters[0], out = [], defaults = {};
if (p && ts.isObjectBindingPattern(p.name)) for (const e of p.name.elements) if (e.initializer) defaults[(e.propertyName ?? e.name).getText()] = e.initializer.getText().replace(/^['"]|['"]$/g, "");
for (const s of p ? checker.getPropertiesOfType(checker.getTypeAtLocation(p)) : []) {
  const d = s.declarations?.[0]; if (!d || d.getSourceFile().fileName.includes("/node_modules/")) continue;
  const t = checker.getTypeOfSymbolAtLocation(s, p), parts = (t.isUnion() ? t.types : [t]).filter((x) => !(x.flags & ts.TypeFlags.Undefined));
  const lits = parts.filter((x) => x.isStringLiteral() || x.isNumberLiteral()).map((x) => x.value);
  const def = defaults[s.name] ?? /기본(?:값)?\\s*\`([^\`]+)\`|기본(?:값)?\\s+([\\w-]+)/.exec(ts.displayPartsToString(s.getDocumentationComment(checker)))?.slice(1).find(Boolean);
  if (lits.length > 1 && lits.length <= 16) out.push({ name: s.name, values: lits.every((v) => typeof v === "number") ? lits.sort((a, b) => a - b) : lits, def });
  else if (parts.length && parts.every((x) => x.flags & ts.TypeFlags.BooleanLiteral)) out.push({ name: s.name, values: [], def });
}
console.log(JSON.stringify(out));`;

const cache = new Map<string, { at: number; options: ComponentOption[] }>();

/** dir 레포에서 그 이름의 컴포넌트를 찾아 옵션을 읽는다. 찾지 못하면 빈 목록. */
export async function componentOptions(configFile: string, dir: string, name: string): Promise<ComponentOption[]> {
  const found = await run("git", ["-C", dir, "grep", "--untracked", "-lwE", `(function|const) ${name}`, "--", "*.tsx"], { timeout: 10_000 }).catch(() => ({ stdout: "" }));
  const files = found.stdout.split("\n").filter((f) => f && !/\.(test|stories|spec)\.tsx$/.test(f));
  const file = files.find((f) => /(^|\/)(components|ui)\//.test(f)) ?? files[0];
  if (!file) return [];
  const path = join(dir, file);
  const at = (await stat(path)).mtimeMs;
  const key = `${path}#${name}`;
  const known = cache.get(key);
  if (known?.at === at) return known.options;
  const { stdout } = await run(process.execPath, ["-e", SCRIPT, await typescriptPath(configFile), path, name], { timeout: 20_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
  const options = JSON.parse(stdout) as ComponentOption[];
  cache.set(key, { at, options });
  return options;
}
