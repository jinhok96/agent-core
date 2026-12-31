// `npm run check:paseo` 가 돌리는 서버 테스트의 준비. .build/core 에 조립해 둔 플러그인 모듈을 그대로 불러온다.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, parse } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { realpath, WINDOWS } from "../../lib/platform.mjs";
import { REPO, script } from "../fakes.mjs";

export { WINDOWS, script };

/** 쓰는 사람의 홈과 계정에 닿지 않는 임시 홈. Windows 의 데몬처럼 HOME 은 없앤다. */
export const HOME = realpath(mkdtempSync(join(tmpdir(), "agent-core 홈-")));
process.on("exit", () => rmSync(HOME, { recursive: true, force: true, maxRetries: 5 }));
process.env.USERPROFILE = HOME;
if (WINDOWS) {
  delete process.env.HOME;
  // HOME 이 없으면 Git Bash 는 USERPROFILE 보다 이 둘을 먼저 보고, 쓰는 사람의 .bashrc 를 읽는다.
  process.env.HOMEDRIVE = parse(HOME).root.slice(0, 2);
  process.env.HOMEPATH = HOME.slice(2);
} else process.env.HOME = HOME;
for (const key of ["PASEO_CLI", "CLAUDE_CONFIG_DIR", "PI_CODING_AGENT_DIR"]) delete process.env[key];

/** PATH 맨 앞의 폴더. 가짜 명령을 여기에 둔다. */
export const BIN = join(HOME, "fake bin");
mkdirSync(BIN);
// Paseo 를 쓰는 Windows 컴퓨터에는 진짜 paseo 가 PATH 에 있어, 가짜를 홈의 .local/bin 에 두는 테스트가 그것을 부른다.
const real = (dir) => WINDOWS && ["paseo.exe", "paseo.cmd"].some((name) => existsSync(join(dir, name)));
process.env.PATH = [BIN, ...process.env.PATH.split(delimiter).filter((dir) => !real(dir))].join(delimiter);

export function put(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

/** Node 로 쓴 명령. npm 이 까는 것처럼 Windows 에서는 .cmd, 나머지에서는 셸 스크립트가 부른다. */
export function command(path, body) {
  put(`${path}.mjs`, body);
  if (WINDOWS) put(`${path}.cmd`, `@echo off\r\n"${process.execPath}" "%~dpn0.mjs" %*\r\n`);
  else script(path, `#!/bin/sh\nexec "${process.execPath}" "$0.mjs" "$@"\n`);
}

/** 셸에서 부르는 Node 스크립트. Git Bash 는 .cmd 를 이름만으로 찾지 않는다. */
export const shellScript = (name, body) => [process.execPath, put(join(HOME, name), body)].map((path) => `"${path.replaceAll("\\", "/")}"`).join(" ");

/** 50ms 마다 인자로 받은 파일을 고치는 스크립트의 본문. 아직 도는지 볼 때 쓴다. */
export const BEAT = `import { writeFileSync } from "node:fs"; process.on("SIGINT", () => {}); setInterval(() => writeFileSync(process.argv[2], String(Date.now())), 50);`;

/** BEAT 가 끝나 파일을 더 고치지 않는지 본다. */
export async function stopped(file) {
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  await wait(1000);
  const last = readFileSync(file, "utf8");
  await wait(500);
  if (readFileSync(file, "utf8") !== last) throw new Error(`아직 돌고 있다: ${file}`);
}

/** 받은 것을 JSON 으로 내는 명령의 본문. */
export const ECHO = `
let input = "";
if (process.argv.includes("--stdin")) for await (const chunk of process.stdin.setEncoding("utf8")) input += chunk;
console.log(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), input, path: process.env.PATH, extra: process.env.EXTRA }));
`;

// Paseo 의 컴파일러처럼 확장자가 없거나 .js·.ts 인 상대 import 를 .ts 로 풀고, Node 가 읽지 못하는 TypeScript 문법까지 바꾼다.
registerHooks({
  resolve(specifier, context, next) {
    if (!/^\.\.?\//.test(specifier) || !context.parentURL?.includes("/.build/")) return next(specifier, context);
    return next(`${specifier.replace(/\.[jt]s$/, "")}.ts`, context);
  },
  load(url, context, next) {
    if (!/\/\.build\/.*\.ts$/.test(url)) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { target: "ES2022", module: "ESNext" } });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});

/** 조립한 플러그인의 모듈. path 는 `<id>/server/<이름>.ts`. */
export const load = (path) => import(pathToFileURL(join(REPO, ".build/core", path)));

/** 진입점이 받는 context 의 dataDir. 데몬의 폴더는 <HOME>/.paseo 다. */
export const context = (id) => ({ dataDir: join(HOME, ".paseo/plugin-data", id) });
