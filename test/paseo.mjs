/**
 * 조립한 플러그인마다 타입 검사와 Paseo 컴파일을 하고, 진입점을 가짜 context 로 한 번 부른다.
 *   npm run check:paseo                     core 만, core + 예시 프로필
 *   npm run check:paseo -- ../my-profile    core 작업 트리 + 그 프로필
 * 그 뒤 core 의 조립 결과로 서버 테스트(test/paseo/*.test.mjs)를 돌린다.
 * Paseo 는 client/·server/·shared/ 경계를 어긴 import 를 거절하는데 타입 검사로는 잡히지 않아 실제 컴파일러를 쓴다.
 */
import { execFile, spawnSync } from "node:child_process";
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
const OUTSIDE = mkdtempSync(join(tmpdir(), "agent-core-check-"));
process.on("exit", () => rmSync(OUTSIDE, { recursive: true, force: true }));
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
  const ids = readdirSync(root);
  // 데몬이 PASEO_HOME 에 두는 파일. 가짜 context 의 dataDir 로는 이 폴더가 PASEO_HOME 이다.
  writeFileSync(join(root, "server-id"), "test\n");
  return ids.map((id) => ({ name: `${profile.name}/${id}`, dir: join(root, id) }));
});

/** 진입점이 홈 폴더를 읽고 써도 쓰는 사람의 것에 닿지 않게 한다. */
const realEnv = { ...process.env };
const HOME = join(OUT, "home");
process.env.HOME = process.env.USERPROFILE = HOME;
mkdirSync(HOME);

const load = createRequire(join(server, "package.json"));
/** 화면 모듈과 브라우저 전역의 대역. 무엇을 부르고 읽어도 비어 있다고 답한다. */
const nothing = new Proxy(function () {}, {
  get: (_, key) =>
    key === Symbol.iterator ? function* () {} : key === Symbol.toPrimitive ? () => "" : key === "length" ? 0 : key === "then" ? undefined : key === "getItem" ? () => null : nothing,
  apply: () => nothing,
  construct: () => nothing,
});
/** 화면 모듈 대역. esbuild 가 namespace 를 복사하지 않고 프로토타입으로 읽게 해 어떤 이름이든 내준다. */
const screenModule = (os) => {
  const Platform = { OS: os, select: (by) => by[os] ?? (os === "web" ? undefined : by.native) ?? by.default };
  // 휴대폰의 앱 저장소는 없는 것으로 둔다. 답하지 않는 대역이면 고정한 호스트를 기다리느라 진입점이 시작하지 않는다.
  return Object.create(new Proxy({ Platform, TurboModuleRegistry: { get: () => null } }, { get: (known, key) => known[key] ?? nothing }));
};
const forScreen = (os) => (id) => (/^react|^@tanstack|\/client/.test(id) ? screenModule(os) : load(id));

/** 웹 진입점에만 주는 브라우저 전역. */
const BROWSER = ["document", "window", "localStorage", "sessionStorage", "Storage", "location", "history", "getComputedStyle", "matchMedia", "requestAnimationFrame", "cancelAnimationFrame", "addEventListener", "removeEventListener", "MutationObserver", "ResizeObserver", "IntersectionObserver", "CSS", "HTMLElement"];

/** 데몬 API 대역. 어떤 요청이든 빈 답을 준다. */
const daemon = new Proxy(function () {}, { get: () => daemon, apply: async () => nothing });

/** 진입점을 불러 등록한 것과, 세션을 열 때 넣는 도구의 이름을 모은다. globals 는 대역을 줄 전역 이름. */
async function start(bundle, require, dir, globals = []) {
  const contributed = [];
  const openHooks = [];
  const register = (name) => (what, handler) => {
    contributed.push(`${name}(${what?.name ?? what?.id ?? what})`);
    if (what === "agent.open.before") openHooks.push(handler);
    return Object.assign(() => {}, { remove() {}, update() {} });
  };
  // 진입점이 context 를 펼쳐 복사하기도 해서, 번들에 나오는 등록 함수는 이름마다 값으로 둔다.
  const registers = [...bundle.matchAll(/\.((?:add[A-Z]|register[A-Z]|handle\b)\w*)/g)].map(([, name]) => [name, register(name)]);
  const known = { ...Object.fromEntries(registers), dataDir: join(dir, ".data"), host: { id: "test", label: "test" }, paseo: daemon, rpc: daemon, subscribe: () => () => {} };
  const recorder = new Proxy(known, { get: (_, key) => known[key] ?? Object.assign(() => () => {}, { subscribe: () => () => {}, isActive: () => false }) });
  const stop = await new Function(...globals, `return ${bundle}`)(...globals.map(() => nothing))(require).default(recorder);
  if (typeof stop !== "function") throw new Error("진입점이 정리 함수를 돌려주지 않습니다(Paseo 가 거절함)");
  const request = { agentId: "test", cwd: dir, purpose: "interactive", background: false, labels: {}, tools: [] };
  for (const hook of openHooks) for (const tool of (await hook({ request }, { paseo: daemon }))?.tools ?? []) contributed.push(`세션 도구(${tool.name})`);
  await stop();
  return contributed;
}

/** 예시 확장이 dispatch-board 에 붙이는 것. core 만으로는 하나도 없어야 한다. */
const ACME = ["handle(dispatch-board.acme.news)", "세션 도구(acme_news)", "addScreen(acme-news)", "addSidebarHeaderItem(acme-news)"];

const failed = [];
async function check({ name, dir }) {
  try {
    await buildPlugin(dir);
    // 설치 위치에는 이 레포의 node_modules 가 없다. 거기서 풀리지 않는 import 를 잡으려고 레포 밖에서 컴파일한다.
    const installed = join(OUTSIDE, name);
    cpSync(dir, installed, { recursive: true, verbatimSymlinks: true });
    const [compiled] = await Promise.all([
      compileDirectoryPlugin(installed, PLUGIN_SDK),
      // 화면 밖에서 도는 묶음(editor/·terminal/)은 설정이 따로라 함께 검사한다.
      ...[dir, ...readdirSync(dir).map((sub) => join(dir, sub)).filter((sub) => !sub.endsWith("node_modules") && existsSync(join(sub, "tsconfig.json")))].map(
        (project) => promisify(execFile)(process.execPath, [join(REPO, "node_modules/typescript-native/bin/tsc"), "--noEmit", "-p", project]),
      ),
    ]);
    const parts = [["서버", compiled.serverBundle, load], ["웹", compiled.clientBundle, forScreen("web"), BROWSER], ["휴대폰", compiled.clientBundle, forScreen("ios")]];
    const started = [];
    for (const [label, bundle, require, globals] of parts) if (bundle) started.push(`\n  ${label}: ${(await start(bundle, require, dir, globals)).join(" ")}`);
    const acme = ACME.filter((what) => started.some((line) => line.includes(what)));
    if (name === "core/dispatch-board" && acme.length) throw new Error(`확장이 없는데 붙었습니다: ${acme.join(", ")}`);
    if (name === "example/dispatch-board" && acme.length < ACME.length) throw new Error(`예시 확장이 덜 붙었습니다. 붙은 것: ${acme.join(", ")}`);
    console.log(`통과  ${name}${started.join("")}`);
  } catch (error) {
    failed.push(name);
    console.error(`실패  ${name}\n${error.stdout || error.stack}`);
  }
}
// npm ci 가 있는 플러그인이 가장 오래 걸린다. 끝에 혼자 남지 않게 먼저 시작한다.
const builds = ({ dir }) => JSON.parse(readFileSync(join(dir, "paseo-plugin.json"), "utf8")).build?.length ?? 0;
const queue = jobs.toSorted((a, b) => builds(b) - builds(a));
await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, async () => { while (queue.length) await check(queue.shift()); }));
console.log(`플러그인 ${jobs.length}개 중 실패 ${failed.length}개`);

const tests = readdirSync(join(REPO, "test/paseo")).filter((name) => name.endsWith(".test.mjs")).map((name) => join(REPO, "test/paseo", name));
const { status } = spawnSync(process.execPath, ["--test", ...tests], { stdio: "inherit", env: realEnv });
process.exit(failed.length || status !== 0 ? 1 : 0);
