import { access, readFile } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import type { PaseoApi } from "./paseo-api";
import type { AppServer } from "../shared/app-servers";
import { isInside, loginShell, WINDOWS } from "./core/system";
import { cli } from "./exec";
import { samePath } from "./paths";
import { commandOf, listDevServers, readEnv } from "./ports";
import { settings } from "./settings";

/*
 * 「서버 띄워줘」를 세션에 부탁하지 않고 「브라우저 열기」 창에서 켜고 끈다. paseo.json 의 서비스는 Paseo 가 켜므로(빈 포트도 고른다)
 * CLI 로 시키고, 그 설정이 없는 레포는 package.json 의 dev·storybook 을 작업 터미널에서 돌린다.
 */

/** 앱 이름표(설정 appNames). 적은 차례로 화면에 놓고, 여기 없는 이름은 뒤에 원래 차례로 둔다. */
const LABELS = settings.appNames;
const ORDER = Object.keys(LABELS);
const PACKAGE_SCRIPTS = ["dev", "storybook"];
const LOCKS: [string, string][] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
];
/** 한 번의 호출에서 기다리는 시간. 앱의 요청 제한보다 짧게 두고 화면이 다시 부른다. */
const WAIT_MS = 40_000;
const CHECK_MS = 500;
/** 켜는 동안 터미널 출력을 읽어 두는 간격. 서버가 죽으면 터미널이 닫혀 그때는 읽지 못할 수 있다. */
const LOG_MS = 1_500;
const LOG_LINES = 12;

interface Script {
  scriptName: string;
  type: string;
  lifecycle: string;
  port: number | null;
  terminalId?: string | null;
}
type Target = { workspaceId: string; name: string };

async function services(workspaceId: string): Promise<Script[]> {
  const all = JSON.parse(await cli("paseo", ["script", "ls", "--workspace", workspaceId, "--json"])) as Script[];
  return all.filter((s) => s.type === "service");
}

async function directoryOf(paseo: PaseoApi, workspaceId: string) {
  const directory = (await paseo.workspaces.ref(workspaceId).refresh())?.workspaceDirectory;
  if (!directory) throw new Error("워크스페이스 폴더를 찾지 못했습니다");
  return directory;
}

async function packageScripts(directory: string): Promise<string[]> {
  const text = await readFile(join(directory, "package.json"), "utf8").catch(() => "{}");
  const scripts = (JSON.parse(text) as { scripts?: Record<string, string> }).scripts ?? {};
  return PACKAGE_SCRIPTS.filter((name) => scripts[name]);
}

const terminalName = (name: string) => `서버 ${name}`;

async function terminalOf(paseo: PaseoApi, { workspaceId, name }: Target) {
  const { entries } = await paseo.workspaces.ref(workspaceId).terminals.list();
  return entries.find((t) => t.name === terminalName(name)) ?? null;
}

/** 그 터미널에서 뜬 서버의 포트. */
async function terminalPort(terminalId: string, directory: string) {
  const { servers } = await listDevServers();
  for (const server of servers) {
    if (!isInside(server.cwd, directory)) continue;
    if ((await readEnv(server.pid, "PASEO_TERMINAL_ID"))[0] === terminalId) return server.port;
  }
  return null;
}

/** 포트가 접속을 받는지. 서버에 따라 IPv4·IPv6 한쪽만 연다. */
async function answers(port: number) {
  const tries = ["127.0.0.1", "::1"].map(
    (host) =>
      new Promise<boolean>((resolve) => {
        const socket = connect({ host, port, timeout: 1_000 });
        const done = (ok: boolean) => {
          socket.destroy();
          resolve(ok);
        };
        socket.once("connect", () => done(true)).once("error", () => done(false)).once("timeout", () => done(false));
      }),
  );
  return (await Promise.all(tries)).includes(true);
}

const rank = (name: string) => (ORDER.includes(name) ? ORDER.indexOf(name) : ORDER.length);

async function toApp(name: string, running: boolean, port: number | null, profile: string | null): Promise<AppServer> {
  const on = running && port !== null && (await answers(port));
  return { name, label: LABELS[name] ?? name, state: on ? "on" : running ? "starting" : "off", port: on ? port : null, outside: false, profile };
}

/** 세션이 터미널이나 명령으로 직접 띄운 서버를 꺼진 앱 줄에 붙인다. 그대로 켜면 같은 앱이 둘이 된다. */
async function withOutside(apps: AppServer[], directory: string, services: boolean): Promise<AppServer[]> {
  if (apps.every((app) => app.state !== "off")) return apps;
  const taken = new Set(apps.map((app) => app.port));
  const own = (await listDevServers()).servers.filter((s) => !taken.has(s.port));
  const found = await Promise.all(
    apps.map(async (app) => {
      if (app.state !== "off") return app;
      for (const server of own) {
        const mine = services ? samePath(server.cwd, join(directory, "apps", app.name)) : samePath(server.cwd, directory) && (await scriptOf(server.pid)) === app.name;
        if (mine && (await answers(server.port))) return { ...app, state: "on" as const, port: server.port, outside: true };
      }
      return app;
    }),
  );
  return found;
}

/** 레포 폴더에서 뜬 서버가 dev 와 storybook 중 무엇인지. */
const scriptOf = async (pid: number) => (/storybook/.test(await commandOf(pid)) ? "storybook" : "dev");

export async function getAppServers(paseo: PaseoApi, workspaceId: string): Promise<{ apps: AppServer[] }> {
  const scripts = await services(workspaceId);
  if (scripts.length > 0) {
    const apps = await Promise.all(scripts.map((s) => toApp(s.scriptName, s.lifecycle === "running", s.port, s.scriptName)));
    return { apps: await withOutside(apps.sort((a, b) => rank(a.name) - rank(b.name)), await directoryOf(paseo, workspaceId), true) };
  }
  const directory = await directoryOf(paseo, workspaceId);
  const names = await packageScripts(directory);
  const apps = await Promise.all(
    names.map(async (name) => {
      const terminal = await terminalOf(paseo, { workspaceId, name });
      return toApp(name, terminal !== null, terminal && (await terminalPort(terminal.id, directory)), null);
    }),
  );
  return { apps: await withOutside(apps, directory, false) };
}

async function launch(paseo: PaseoApi, target: Target) {
  if ((await services(target.workspaceId)).some((s) => s.scriptName === target.name)) {
    await cli("paseo", ["script", "start", target.name, "--workspace", target.workspaceId, "--json"]);
    return;
  }
  const directory = await directoryOf(paseo, target.workspaceId);
  if (!(await packageScripts(directory)).includes(target.name)) throw new Error(`켤 수 있는 서버가 아닙니다: ${target.name}`);
  let runner = "npm";
  for (const [lock, command] of LOCKS) {
    if (await access(join(directory, lock)).then(() => true, () => false)) {
      runner = command;
      break;
    }
  }
  // 로그인 셸로 띄워야 사용자의 node 버전 관리 설정이 먹는다. 실패하면 출력을 읽을 동안 터미널을 잠깐 둔다.
  const line = `${runner} run ${target.name} || sleep ${(LOG_MS * 2) / 1000}`;
  const [command, args] = WINDOWS ? await loginShell(line) : ["/bin/zsh", ["-lic", line]];
  await paseo.workspaces.ref(target.workspaceId).terminals.create({ name: terminalName(target.name), command, args });
}

/** 서버 터미널의 마지막 출력. 읽지 못하면 null. */
async function readLog(paseo: PaseoApi, target: Target): Promise<string | null> {
  const script = (await services(target.workspaceId)).find((s) => s.scriptName === target.name);
  const id = script ? script.terminalId : (await terminalOf(paseo, target))?.id;
  if (!id) return null;
  const out = await cli("paseo", ["terminal", "capture", id, "-S"]).catch(() => "");
  const lines = out.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim() && !/^npm notice\b/.test(line)); // npm 업데이트 안내가 진짜 오류를 밀어낸다.
  return lines.slice(-LOG_LINES).join("\n") || null;
}

export async function startApp(paseo: PaseoApi, target: Target): Promise<{ port: number | null; failed: string | null }> {
  const find = async () => (await getAppServers(paseo, target.workspaceId)).apps.find((a) => a.name === target.name);
  if ((await find())?.state === "off") await launch(paseo, target);
  const until = Date.now() + WAIT_MS;
  let log: string | null = null;
  let loggedAt = 0;
  while (Date.now() < until) {
    const app = await find();
    if (app?.state === "on") return { port: app.port, failed: null };
    if (app?.state !== "starting") return { port: null, failed: (await readLog(paseo, target)) ?? log ?? "" };
    if (Date.now() - loggedAt >= LOG_MS) {
      loggedAt = Date.now();
      log = (await readLog(paseo, target)) ?? log;
    }
    await new Promise((resolve) => setTimeout(resolve, CHECK_MS));
  }
  return { port: null, failed: null };
}

export async function stopApp(paseo: PaseoApi, target: Target): Promise<Record<string, never>> {
  if ((await services(target.workspaceId)).some((s) => s.scriptName === target.name)) {
    await cli("paseo", ["script", "stop", target.name, "--workspace", target.workspaceId, "--json"]);
    return {};
  }
  const terminal = await terminalOf(paseo, target);
  if (terminal) await paseo.terminals.ref(terminal.id).kill();
  return {};
}
