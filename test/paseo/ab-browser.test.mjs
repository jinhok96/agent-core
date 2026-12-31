import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { createServer } from "node:http";
import { userInfo } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { REPO } from "../fakes.mjs";
import { HOME, load, put, WINDOWS } from "./setup.mjs";

// Paseo 세션 안에서 돌리면 사용자가 보는 탭에 붙는다.
for (const key of Object.keys(process.env)) if (key.startsWith("AGENT_BROWSER_")) delete process.env[key];

/** agent-browser 를 깔 자리. 모듈이 PATH 를 뜰 때 읽어 미리 넣어 둔다. */
const prefix = join(HOME, "npm");
process.env.PATH = [WINDOWS ? prefix : join(prefix, "bin"), process.env.PATH].join(delimiter);

const git = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
const repo = (name, files) => {
  const dir = join(HOME, name);
  for (const [path, text] of Object.entries(files)) put(join(dir, path), text);
  git(HOME, "init", "-q", dir);
  git(dir, "add", ".");
  return dir;
};
/** win-procs.exe 를 설치된 자리에 만든다. */
const winProcs = () => {
  const out = join(HOME, ".local/share/agent-core/bin/win-procs.exe");
  put(out, "");
  execFileSync("rustc", ["--edition", "2024", "-C", "debuginfo=0", "-o", out, join(REPO, "bin/win-procs.rs")], { env: { ...process.env, USERPROFILE: userInfo().homedir } });
};

test("그 주소의 서버가 뜬 레포에서 화면 코드가 바뀌었는지 안다", async (t) => {
  if (WINDOWS) winProcs();
  const { screenEdited } = await load("ab-browser/server/edited.ts");
  const workspace = repo("보는 repo", { "a.tsx": "" });
  const served = repo("서버 repo", { "app/b.css": "", "app/docs.html": "", "app/note.md": "" });
  const old = new Date(Date.now() - 60_000);
  for (const file of [join(workspace, "a.tsx"), join(served, "app/b.css")]) utimesSync(file, old, old);
  const since = Date.now() - 30_000;
  const child = spawn(process.execPath, ["-e", `require("net").createServer().listen(0, "127.0.0.1", function () { console.log(this.address().port); })`], { cwd: join(served, "app"), stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => new Promise((done) => (child.once("close", done), child.kill())));
  const port = await new Promise((ok) => child.stdout.once("data", (text) => ok(String(text).trim())));
  const edited = (url) => screenEdited(workspace, since, url);
  assert.equal(await edited(`http://localhost:${port}/`), false);
  assert.equal(await edited(`http://localhost:${port}/docs.html`), true, "열어 둔 HTML");
  utimesSync(join(served, "app/b.css"), new Date(), new Date());
  assert.equal(await edited(`http://localhost:${port}/`), true, "서버가 뜬 레포");
  assert.equal(await edited("https://example.com/"), false, "워크스페이스만");
  put(join(workspace, "새 화면.tsx"), "");
  assert.equal(await edited("https://example.com/"), true, "워크스페이스");
});

test("컴포넌트의 옵션과 쓰는 아이콘을 레포에서 읽는다", async () => {
  const dir = repo("ui repo", {
    "src/components/tag.tsx": `type Props = { size?: "s" | "m"; on?: boolean; text: string };\nexport function Tag({ size = "m", on, text }: Props) { return null; }\n`,
    "src/page.tsx": `import { Clock } from "lucide-react";\n`,
  });
  for (const name of ["alarm", "clock"]) put(join(dir, `node_modules/lucide-react/dist/esm/icons/${name}.js`), `const __iconNode = [["path", { d: "M1", key: "a" }]];\n`);
  const config = put(join(HOME, "config.json"), JSON.stringify({ plugins: { "ab-browser": { path: REPO } } }));
  const { componentOptions } = await load("ab-browser/server/options.ts");
  assert.deepEqual(await componentOptions(config, dir, "Tag"), [{ name: "size", values: ["s", "m"], def: "m" }, { name: "on", values: [] }]);
  const { pageIcons } = await load("ab-browser/server/icons.ts");
  assert.deepEqual((await pageIcons(dir)).map((icon) => [icon.name, icon.used]), [["clock", 1], ["alarm", undefined]]);
});

/** 진짜 agent-browser 와 Chrome 으로 본다. 둘을 받아야 해서 CI 에서만 돈다. */
test("agent-browser 로 페이지를 열어 화면 스트림을 받는다", { skip: !process.env.CI && "agent-browser 를 받고 Chrome 을 띄워 CI 에서만 돈다", timeout: 100_000 }, async (t) => {
  // macOS 의 임시 폴더는 길어서 소켓 경로의 한도를 넘는다.
  const sockets = WINDOWS ? undefined : mkdtempSync("/tmp/ab-");
  if (sockets) process.env.AGENT_BROWSER_SOCKET_DIR = sockets;
  const { run: launch } = await load("ab-browser/server/core/system.ts");
  await launch("npm", ["install", "-g", "--prefix", prefix, "agent-browser@0.43.0"]);
  const { cli, runText, startViewerServer } = await load("ab-browser/server/viewer-server.ts");
  // Windows 의 Chrome 은 USERPROFILE 이 진짜 홈이 아니면 뜨지 않는다.
  if (WINDOWS) process.env.USERPROFILE = userInfo().homedir;

  const site = createServer((_req, res) => res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<title>시험</title><body style="background:#0a7"><button>누르기</button><input value="고를 글"><p>한글</p>`));
  await new Promise((ok) => site.listen(0, "127.0.0.1", ok));
  const viewer = await startViewerServer();
  const session = `core-test-${process.pid}`;
  let stream;
  t.after(async () => {
    stream?.close();
    await cli(session, ["close"]);
    if (sockets) rmSync(sockets, { recursive: true, force: true });
    await viewer.close();
    site.closeAllConnections();
    site.close();
  });
  const page = `http://127.0.0.1:${site.address().port}/`;
  const view = new URL(viewer.urlFor(session));
  assert.match(await (await fetch(view)).text(), /<img id="screen"/);
  const api = async (body) => {
    const got = await (await fetch(`${view.origin}${view.pathname}api`, { method: "POST", body: JSON.stringify({ session, ...body }) })).json();
    assert.equal(got.error, undefined);
    return got.result;
  };
  const { port } = await api({ op: "attach", own: true });
  stream = new WebSocket(`ws://127.0.0.1:${port}/?pacing=ack`);
  let target, shown;
  const frame = new Promise((ok, fail) => {
    stream.onerror = () => fail(new Error("스트림에 붙지 못했습니다"));
    stream.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.type === "tabs") ({ targetId: target, url: shown } = m.tabs.find((tab) => tab.active));
      if (m.type === "url") shown = m.url;
      if (m.type !== "frame") return;
      stream.send(JSON.stringify({ type: "ack", seq: m.seq }));
      if (shown === page) ok(Buffer.from(m.data, "base64"));
    };
  });
  assert.equal((await api({ op: "open", url: page })).success, true);
  assert.deepEqual([...(await frame).subarray(0, 3)], [0xff, 0xd8, 0xff], "JPEG 장면");
  const sharp = await api({ op: "sharp", targetId: target, scale: 2 });
  assert.ok(sharp.width > 0 && sharp.data.length > 1000);

  const run = (...args) => runText(session, args, AbortSignal.timeout(60_000));
  assert.deepEqual(await run("eval", `document.title +\n  ' "%PATH%" & ^'`), { ok: true, text: JSON.stringify('시험 "%PATH%" & ^') });
  assert.deepEqual(await run("eval", `"${"가".repeat(40_000)}".length`), { ok: true, text: "40000" }, "명령줄에 들어가지 않는 긴 코드");

  // 전체 선택: Mac 은 편집 명령을 따로 보내고, 나머지는 뷰어가 보내는 키만으로 된다.
  await run("eval", `document.querySelector("input").focus()`);
  const key = { key: "a", code: "KeyA" };
  if (process.platform === "darwin") await api({ op: "key", targetId: target, command: "selectAll", ...key, vk: 65, modifiers: 4 });
  else for (const eventType of ["rawKeyDown", "keyUp"]) stream.send(JSON.stringify({ type: "input_keyboard", eventType, ...key, windowsVirtualKeyCode: 65, modifiers: 2 }));
  await new Promise((wait) => setTimeout(wait, 500));
  assert.equal(await api({ op: "selection", targetId: target }), "고를 글");
  assert.match((await run("snapshot", "-i")).text, /button "누르기"/);
  const shot = join(HOME, "찍은 화면.png");
  assert.equal((await run("screenshot", shot)).ok, true);
  assert.equal(readFileSync(shot).toString("latin1", 1, 4), "PNG");
});
