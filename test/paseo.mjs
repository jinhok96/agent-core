/**
 * 조립한 플러그인마다 타입 검사와 Paseo 컴파일을 하고, 진입점을 가짜 context 로 한 번 부른다.
 *   npm run check:paseo                     core 만, core + 예시 프로필
 *   npm run check:paseo -- ../my-profile    core 작업 트리 + 그 프로필
 * Paseo 는 client/·server/·shared/ 경계를 어긴 import 를 거절하는데 타입 검사로는 잡히지 않아 실제 컴파일러를 쓴다.
 */
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { buildPlugin, composePlugins } from "../lib/paseo.mjs";
import { readProfile } from "../lib/profile.mjs";

const REPO = resolve(import.meta.dirname, "..");
const OUT = join(REPO, ".build");
const PLUGIN_SDK = JSON.parse(readFileSync(join(REPO, "node_modules/@getpaseo/plugin/package.json"), "utf8")).version;
const server = process.env.PATH.split(delimiter).map((bin) => join(dirname(bin), "@getpaseo/server")).find((dir) => existsSync(dir));
if (!server) throw new Error("npm run check:paseo 로 부릅니다(@getpaseo/server 를 npm exec 가 받아 줌)");
const { compileDirectoryPlugin } = await import(pathToFileURL(join(server, "dist/server/server/plugins/compiler-build.js")));

const profiles = process.argv.slice(2).map((dir) => resolve(dir));
const example = join(REPO, "examples/profile");
/** core 만으로도 돌아야 하므로 늘 함께 본다. */
const bare = { name: "core", provider: "claude", models: { small: "small" }, overrides: [], dir: join(OUT, "없음") };
const sets = [bare, ...(profiles.length ? profiles : [example]).map(readProfile)];

rmSync(OUT, { recursive: true, force: true });
const jobs = sets.flatMap((profile) => {
  const root = join(OUT, profile.name);
  for (const [path, file] of composePlugins(REPO, profile, profile.paseo ?? {})) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), file.content, { mode: file.mode });
  }
  return readdirSync(root).map((id) => ({ name: `${profile.name}/${id}`, dir: join(root, id) }));
});

/** 뜨면서 문서에 리스너를 거는 화면 플러그인. 다른 플러그인은 문서가 없어야 화면 밖에서 조용히 지나간다. */
const NEEDS_DOCUMENT = new Set(["composer-send"]);
const withDocument = (bundle) => `((document) => ${bundle.trim().replace(/;$/, "")})({ addEventListener() {}, removeEventListener() {} })`;

const load = createRequire(join(server, "package.json"));
/** 화면 모듈 대역. esbuild 가 namespace 를 복사하지 않고 프로토타입으로 읽게 해 어떤 이름이든 내준다. */
const subscribe = () => ({ remove() {} });
const native = { Dimensions: { get: () => ({ width: 390, height: 844, scale: 1 }), addEventListener: subscribe }, AppState: { currentState: "active", addEventListener: subscribe } };
native.PixelRatio = { get: () => 2, getFontScale: () => 1 };
const screenModule = (os) => Object.create(new Proxy({ ...native, Platform: { OS: os, select: (by) => by[os] ?? by.default } }, { get: (known, key) => known[key] ?? (() => null) }));
const forScreen = (os) => (id) => (/^react|^@tanstack|\/client/.test(id) ? screenModule(os) : load(id));

/** 진입점을 불러 등록한 것의 이름을 모은다. */
async function start(bundle, require, dir) {
  const contributed = [];
  const recorder = new Proxy(
    { dataDir: join(dir, ".data"), host: { id: "test", label: "test" }, rpc: async () => ({}) },
    { get: (known, key) => known[key] ?? ((what) => (contributed.push(`${String(key)}(${what?.name ?? what?.id ?? what})`), () => {})) },
  );
  const stop = await (0, eval)(bundle)(require).default(recorder);
  if (typeof stop !== "function") throw new Error("진입점이 정리 함수를 돌려주지 않습니다(Paseo 가 거절함)");
  await stop();
  return contributed;
}

const failed = [];
async function check({ name, dir }) {
  try {
    buildPlugin(dir);
    // 설치본처럼 레포 밖에서 컴파일한다. 안에서 하면 루트 node_modules 가 설치본에 없는 패키지를 메운다.
    const outside = join(mkdtempSync(join(tmpdir(), "check-paseo-")), "plugin");
    cpSync(dir, outside, { recursive: true, verbatimSymlinks: true });
    const [compiled] = await Promise.all([
      compileDirectoryPlugin(outside, PLUGIN_SDK).finally(() => rmSync(dirname(outside), { recursive: true, force: true })),
      // 화면 밖에서 도는 묶음(editor/·terminal/)은 설정이 따로라 함께 검사한다.
      ...[dir, ...readdirSync(dir).map((sub) => join(dir, sub)).filter((sub) => !sub.endsWith("node_modules") && existsSync(join(sub, "tsconfig.json")))].map(
        (project) => promisify(execFile)(process.execPath, [join(REPO, "node_modules/typescript/bin/tsc"), "--noEmit", "-p", project]),
      ),
    ]);
    const client = compiled.clientBundle && NEEDS_DOCUMENT.has(name.split("/")[1]) ? withDocument(compiled.clientBundle) : compiled.clientBundle;
    const parts = [["서버", compiled.serverBundle, load], ["웹", client, forScreen("web")], ["휴대폰", client, forScreen("ios")]];
    const started = [];
    for (const [label, bundle, require] of parts) if (bundle) started.push(`\n  ${label}: ${(await start(bundle, require, dir)).join(" ")}`);
    console.log(`통과  ${name}${started.join("")}`);
  } catch (error) {
    failed.push(name);
    console.error(`실패  ${name}\n${error.stdout || error.message}`);
  }
}
const queue = [...jobs];
await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, async () => { while (queue.length) await check(queue.shift()); }));
console.log(`플러그인 ${jobs.length}개 중 실패 ${failed.length}개`);
process.exit(failed.length ? 1 : 0);
