// 시험용 Paseo 데몬. HOME 을 통째로 다른 폴더로 바꿔 띄우므로 사용자의 ~/.paseo·~/.claude 와 로그인 정보에 닿지 않는다.
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { composePlugins } from "../../../lib/paseo.mjs";
import { alive, childrenOf, savedPid, savePid } from "./proc.mjs";

export const PERF = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** agent-core 레포 최상위. */
export const REPO = resolve(PERF, "../..");
export const CACHE = join(homedir(), ".cache", "paseo-perf");
/** 시드에 절대 경로가 들어가므로 시험용 홈 자리는 고정이다. */
export const HOME = join(CACHE, "home");
export const PASEO_HOME = join(HOME, ".paseo");
export const PORT = 6871;
export const CDP_PORT = 9555;
const PROXY_PORT = 9556;
export const URL_BASE = `http://127.0.0.1:${PORT}`;
/** 네 영역(A·B·C·E)의 플러그인. 나머지(notes·usage-log 등)는 넣지 않아 몫이 섞이지 않는다. */
export const PLUGINS = ["dispatch-board", "session-keeper", "composer-send", "ab-browser", "file-preview"];
const APP_PLIST = "/Applications/Paseo.app/Contents/Info.plist";

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function until(check, what, ms = 30_000, every = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`${what}: ${ms / 1000}초 안에 되지 않았습니다`);
    await sleep(every);
  }
}

/** 끝나지 않는 요청 하나가 잠금을 쥔 채 측정을 멈춰 세우지 않게 한다. */
export function limit(promise, what, ms = 60_000) {
  let timer;
  const late = new Promise((_, fail) => (timer = setTimeout(() => fail(new Error(`${what}: ${ms / 1000}초 동안 답이 없습니다`)), ms)));
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

export function paseoVersion() {
  return /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)/.exec(readFileSync(APP_PLIST, "utf8"))[1];
}

/** 이 세션의 토큰·계정이 시험용 프로세스로 넘어가지 않게 필요한 변수만 준다. */
export function cleanEnv(extra = {}) {
  const { USER, LOGNAME, SHELL, TMPDIR, LANG } = process.env;
  return { USER, LOGNAME, SHELL, TMPDIR, LANG: LANG ?? "ko_KR.UTF-8", PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", HOME, PASEO_HOME, ...extra };
}

/** 시드가 데이터를 두는 자리. 조립한 플러그인이 기본 폴더 대신 여기를 읽게 한다. */
const DATA = {
  "dispatch-board/board.json": join(HOME, ".claude", "board.json"),
  "dispatch-board/board-projects.json": join(HOME, ".claude", "board-projects.json"),
  "dispatch-board/plans": join(HOME, ".claude", "dispatch"),
  "dispatch-board/prs.json": join(HOME, ".claude", "state", "dispatch-board", "prs.json"),
};

/**
 * 재려는 소스(agent-core 작업 트리)의 플러그인을 프로필 없이 조립해 시험용 폴더에 둔다. ab-browser 는 앱의 디버깅 포트 9333 과
 * 프록시 포트 9334 가 코드에 박혀 있어, 그대로 두면 살아 있는 앱에 붙는다. 사본에서만 시험용 포트로 바꾸고, 못 찾으면 멈춘다.
 */
export function copyPlugins(src, plugins = PLUGINS) {
  const dir = join(CACHE, "plugins");
  rmSync(dir, { recursive: true, force: true });
  const profile = { name: "core", provider: "claude", models: { small: "haiku" }, overrides: [], dir: join(CACHE, "없음") };
  for (const [path, file] of composePlugins(src, profile, { data: DATA })) {
    if (!plugins.includes(path.split("/")[0])) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), file.content, { mode: file.mode });
  }
  const modules = [join(src, "node_modules"), join(REPO, "node_modules")].find(existsSync);
  for (const id of plugins) {
    if (!existsSync(join(dir, id))) throw new Error(`${src} 에 paseo/${id} 가 없습니다`);
    if (modules) symlinkSync(realpathSync(modules), join(dir, id, "node_modules"));
  }
  if (plugins.includes("ab-browser")) patchPorts(join(dir, "ab-browser"));
  return dir;
}

function patchPorts(dir) {
  const files = readdirSync(dir, { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !f.startsWith("node_modules"));
  let upstream = 0;
  let proxy = 0;
  for (const file of files) {
    const path = join(dir, file);
    const text = readFileSync(path, "utf8");
    const next = text
      .replace(/(["'`:])9333\b|\b(127\.0\.0\.1:)9333\b/g, (_all, a, b) => (upstream++, `${a ?? b}${CDP_PORT}`))
      .replace(/^(const PORT = )9334;/gm, (_all, a) => (proxy++, `${a}${PROXY_PORT};`));
    if (next !== text) writeFileSync(path, next);
  }
  const left = files.filter((f) => readFileSync(join(dir, f), "utf8").split("\n").some((line) => /933[34]/.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line)));
  if (!upstream || !proxy || left.length)
    throw new Error(`ab-browser 의 앱 포트(9333·9334)를 시험용으로 다 바꾸지 못했습니다(${left.join(", ") || "상수를 못 찾음"}). 살아 있는 앱에 붙을 수 있어 멈춥니다. paseo/perf/lib/daemon.mjs 의 patchPorts 를 고치세요.`);
}

export function writeConfig(plugins) {
  mkdirSync(PASEO_HOME, { recursive: true });
  const entry = (path) => ({ source: "directory", path, enabled: true });
  const dir = join(CACHE, "plugins");
  const off = Object.fromEntries(["claude", "codex", "copilot", "opencode", "pi", "omp", "antigravity", "mistral-vibe", "muse"].map((id) => [id, { enabled: false }]));
  writeFileSync(
    join(PASEO_HOME, "config.json"),
    JSON.stringify({
      version: 1,
      daemon: { listen: `127.0.0.1:${PORT}`, relay: { enabled: false }, browserTools: { enabled: false } },
      pluginsEnabled: true,
      features: { dictation: { enabled: false }, voiceMode: { enabled: false }, webUi: { enabled: true } },
      plugins: { "perf-fixture": entry(join(PERF, "fixture", "provider")), ...Object.fromEntries(plugins.map((id) => [id, entry(join(dir, id))])) },
      agents: { providers: off, resumeOnStartup: false },
    }),
  );
}

export async function startDaemon(plugins) {
  if (await fetch(URL_BASE).then(() => true, () => false)) throw new Error(`포트 ${PORT} 에 이미 시험용 데몬이 떠 있습니다. 앞선 측정이 남았으면 node paseo/perf/run.mjs clean 으로 정리하세요.`);
  writeConfig(plugins);
  const log = join(CACHE, "daemon.out");
  const fd = openSync(log, "w");
  const child = spawn("paseo", ["daemon", "run", "--home", PASEO_HOME], { cwd: HOME, env: cleanEnv({ PATH: `${join(homedir(), ".local/bin")}:${cleanEnv().PATH}` }), stdio: ["ignore", fd, fd], detached: true });
  closeSync(fd);
  savePid(join(CACHE, "daemon.pid"), child.pid);
  let dead = null;
  child.on("exit", (code) => (dead = code ?? -1));
  await until(async () => {
    if (dead !== null) throw new Error(`시험용 데몬이 뜨다가 끝났습니다(코드 ${dead}). 로그: ${log}`);
    return fetch(URL_BASE).then((r) => r.ok, () => false);
  }, "시험용 데몬 기동", 60_000);
  const client = await connect();
  const wanted = ["perf-fixture", ...plugins];
  await until(async () => {
    const list = await client.plugins();
    const bad = list.filter((p) => wanted.includes(p.id) && p.error);
    if (bad.length) throw new Error(`플러그인을 불러오지 못했습니다: ${bad.map((p) => `${p.id} ${JSON.stringify(p.error)}`).join(", ")}`);
    return wanted.every((id) => list.some((p) => p.id === id && p.status === "running"));
  }, "플러그인 기동", 90_000, 300);
  return client;
}

export async function stopDaemon() {
  const file = join(CACHE, "daemon.pid");
  const pid = savedPid(file);
  if (!pid) return void rmSync(file, { force: true });
  const tree = [pid, ...childrenOf(pid, true)];
  const kill = (id, signal) => {
    try {
      process.kill(id, signal);
    } catch {}
  };
  kill(pid, "SIGTERM");
  await until(() => !tree.some(alive), "데몬 종료", 15_000).catch(() => tree.forEach((id) => kill(id, "SIGKILL")));
  rmSync(file, { force: true });
}

/** 데몬 워커 pid(플러그인 프로세스들의 부모). */
export function daemonStatus() {
  return JSON.parse(readFileSync(join(PASEO_HOME, "paseo.pid"), "utf8"));
}

/** 플러그인을 다시 띄워 그 프로세스의 pid 를 알아낸다. 프로세스 이름·인자·작업 폴더가 모두 같아 다른 방법으로는 구분할 수 없다. */
export async function pluginPid(client, id) {
  const { pid } = daemonStatus();
  const before = new Set(childrenOf(pid, true));
  await client.reload(id);
  // 컴파일러 같은 짧은 프로세스가 끝나고 새 플러그인 프로세스 하나만 남을 때까지.
  return until(() => {
    const fresh = childrenOf(pid, true).filter((child) => !before.has(child));
    return fresh.length === 1 && fresh[0];
  }, `${id} 프로세스 찾기`, 20_000, 500);
}

/** 공개 SDK(createPaseoClient)와, 플러그인 RPC·리로드용 저수준 클라이언트를 함께 연다. */
export async function connect() {
  const require = createRequire(join(REPO, "package.json"));
  const load = (name) => import(pathToFileURL(require.resolve(name)).href);
  const url = `ws://127.0.0.1:${PORT}/ws`;
  const { DaemonClient } = await load("@getpaseo/client/internal/daemon-client");
  const { createPaseoClient } = await load("@getpaseo/client");
  const low = new DaemonClient({ url, clientId: `perf-low-${process.pid}-${Date.now()}`, clientType: "cli" });
  const paseo = createPaseoClient({ url, clientId: `perf-${process.pid}-${Date.now()}` });
  await Promise.all([low.connect(), paseo.connect()]);
  return {
    /** 세션에 프롬프트를 보낸다. */
    send: (agentId, text) => limit(paseo.agents.ref(agentId).send(text), "프롬프트 보내기"),
    plugins: () => low.listPlugins(),
    rpc: (pluginId, method, input = {}) => limit(low.invokePluginRpc(pluginId, method, input), `${pluginId} ${method}`),
    reload: (pluginId) => limit(low.reloadPlugin(pluginId), `${pluginId} 리로드`),
    close: async () => void (await Promise.allSettled([low.close(), paseo.close()])),
  };
}
