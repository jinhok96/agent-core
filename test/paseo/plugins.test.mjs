import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { BIN, command, context, ECHO, HOME, load, put, WINDOWS } from "./setup.mjs";

const until = async (ok) => {
  for (let tries = 0; !ok(); tries++) {
    assert.ok(tries < 100, "시간 초과");
    await new Promise((wait) => setTimeout(wait, 50));
  }
};

test("데이터 자리의 ~ 를 풀고, 없으면 데몬이 준 폴더를 쓴다", async () => {
  const { dataPath, paseoHome } = await load("notes/server/core/data-path.ts");
  assert.equal(paseoHome(context("notes")), join(HOME, ".paseo"));
  assert.equal(dataPath(context("notes"), "notes/notes"), join(HOME, ".paseo/plugin-data/notes/notes"));
  assert.equal(dataPath(context("notes"), "notes/x", "~/a/b.json"), join(HOME, "a/b.json"));
});

test("작은 모델에 지시·스키마·글을 그대로 넘긴다", async () => {
  command(join(BIN, "claude"), ECHO.replace('process.argv.includes("--stdin")', "true").replace("JSON.stringify({", "JSON.stringify({ structured_output: {").replace("EXTRA }", "EXTRA } }"));
  const { askSmallModel } = await load("usage-log/server/core/small-model.ts");
  const schema = { type: "object", properties: { a: { type: "string", description: 'x "y" %z%' } } };
  const { args, input } = await askSmallModel("첫 줄\n둘째 줄", schema, "글".repeat(100_000));
  const after = (name) => args[args.indexOf(name) + 1];
  assert.deepEqual(JSON.parse(after("--json-schema")), schema);
  assert.deepEqual([after("--setting-sources"), after("--tools"), after("--model")], ["", "", "small"]);
  assert.match(after("--system-prompt"), WINDOWS ? /^첫 줄 둘째 줄 <자료>/ : /^첫 줄\n둘째 줄\n\n<자료>/);
  assert.equal(input, `<자료>\n${"글".repeat(100_000)}\n</자료>`);
});

test("작은 모델이 입력을 읽지 않고 끝나도 프로세스가 죽지 않고 거절된다", async () => {
  command(join(BIN, "claude"), "process.exit(1)");
  const { askSmallModel } = await load("usage-log/server/core/small-model.ts");
  await assert.rejects(askSmallModel("", {}, "가".repeat(300_000)), { code: 1 });
});

test("session-keeper: 세션 목록·PR·사용량을 읽고 핑을 보낸다", async (t) => {
  const log = join(HOME, "paseo.log");
  const cwd = join(HOME, "repo");
  mkdirSync(cwd);
  execFileSync("git", ["init", "-q", "-b", "topic", cwd]);
  const agents = [{ id: "a1", status: "idle", cwd: `~${sep}repo`, background: false }];
  const answers = { ls: agents, usage: [{ report: { status: "available", windows: [{ id: "weekly", label: "주간", summary: true, usedPct: 10, remainingPct: 90 }] } }] };
  const record = `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(log)}, JSON.stringify([process.argv.slice(2), process.cwd()]) + "\\n");`;
  command(join(HOME, ".local/bin/paseo"), `${record}\nconsole.log(JSON.stringify(${JSON.stringify(answers)}[process.argv[2]] ?? {}));`);
  command(join(HOME, ".local/share/agent-core/bin/gh"), `${record}\nconsole.log(JSON.stringify({ url: "https://github.com/octo/r/pull/1", state: "OPEN" }));`);
  const { createKeeper, PING_AFTER, PING_PROMPT } = await load("session-keeper/server/keeper.ts");
  const noon = new Date(2026, 0, 7, 10).getTime();
  t.mock.timers.enable({ apis: ["Date"], now: noon });
  const state = join(HOME, "state.json");
  const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent: { status: "idle", requiresAttention: false } }) }) } };
  const logs = [];
  const keeper = createKeeper(paseo, state, join(HOME, "board.json"), (line) => logs.push(line));
  keeper.onTurnEnd("a1", false);
  t.mock.timers.setTime(noon + PING_AFTER + 1000);
  await keeper.tick();
  const calls = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(calls.map(([args]) => args), [
    ["ls", "-g", "--json"],
    ["pr", "view", "topic", "--json", "url"],
    ["pr", "view", "https://github.com/octo/r/pull/1", "--json", "state"],
    ["usage", "--agent", "a1", "--json"],
    ["send", "a1", "--no-wait", "--prompt", PING_PROMPT],
  ], logs.join("\n"));
  assert.equal(calls[1][1], cwd);
  assert.equal(JSON.parse(readFileSync(state, "utf8")).a1.pingPending, true);
});

test("file-preview: 상대경로로 이어지는 파일만 내준다", async (t) => {
  const { startPreviewServer } = await load("file-preview/server/preview-server.ts");
  const server = await startPreviewServer();
  t.after(() => server.close());
  const repo = join(HOME, "문서 repo");
  put(join(repo, "pages/첫 쪽.html"), "<p>쪽</p>");
  put(join(repo, "style.css"), "p{}");
  put(join(HOME, "secret.txt"), "비밀");
  execFileSync("git", ["init", "-q", repo]);
  // 채팅의 ~ 링크는 Paseo 가 워크스페이스 경로 뒤에 붙여 넘긴다.
  const opened = [join(repo, "pages/첫 쪽.html"), `${join(HOME, "other")}${sep}~${sep}문서 repo${sep}pages${sep}첫 쪽.html`];
  if (WINDOWS) opened.push(opened[0].replaceAll("\\", "/"), opened[1].replaceAll("\\", "/"), opened[0].toLowerCase());
  const { url } = await server.urlFor(opened[0]);
  for (const path of opened) assert.deepEqual(await server.urlFor(path), { url, root: repo }, path);
  assert.match(await (await fetch(url)).text(), /^<p>쪽<\/p>/);
  assert.equal(await (await fetch(new URL("../style.css", url))).text(), "p{}");
  const token = new URL(url).pathname.split("/")[1];
  for (const outside of ["..%2Fsecret.txt", "..%5Csecret.txt", encodeURIComponent(join(HOME, "secret.txt"))])
    assert.notEqual((await fetch(new URL(`/${token}/${outside}`, url))).status, 200, outside);
});

test("notes: 만들고 고치고 옮기고 지웠다 되살리고, 바깥 변경을 알린다", async (t) => {
  const notes = await load("notes/server/store.ts");
  notes.openRoot(join(HOME, "메모"));
  const changed = new Set();
  const stop = notes.watchNotes((paths) => paths.forEach((path) => changed.add(path)));
  t.after(stop);
  await until(() => existsSync(notes.ROOT));
  const folder = await notes.createEntry("", "folder", "업무");
  let page = await notes.createEntry(folder, "page", "회의 10:30?");
  assert.equal(page, WINDOWS ? "업무/회의 10 30.md" : "업무/회의 10 30?.md");
  await notes.writePage(page, "안건");
  assert.equal(readFileSync(join(notes.ROOT, page), "utf8"), "안건");
  await until(() => changed.has(page));
  page = await notes.renameEntry(page, "회의");
  await notes.createEntry(folder, "page", "다른 회의");
  await assert.rejects(notes.renameEntry(page, "다른 회의"), /이미 있습니다/);
  await notes.trashEntry("업무/다른 회의.md");
  page = await notes.moveEntry(page, "");
  assert.equal(page, "회의.md");
  assert.deepEqual((await notes.search("안건")).map((hit) => hit.path), [page]);
  await notes.trashEntry(page);
  assert.deepEqual((await notes.listEntries()).map((entry) => entry.path), ["업무"]);
  assert.equal(await notes.restoreTrash((await notes.listTrash()).find((item) => item.original === page).name), page);
  assert.equal((await notes.readPage(page)).text, "안건");
  // 대소문자만 바꾸는 것은 같은 파일이라 막지 않는다.
  page = await notes.renameEntry(page, "Memo");
  assert.equal(await notes.renameEntry(page, "memo"), "memo.md");
});

test("notes: 메모장 밖이나 다른 파일로 읽히는 경로를 받지 않는다", async () => {
  const { clean } = await load("notes/server/store.ts");
  assert.equal(clean("/a//b.md"), "a/b.md");
  for (const path of ["../a", "a/../../b", ".trash/a"]) assert.throws(() => clean(path), /잘못된 경로/, path);
  if (!WINDOWS) return assert.equal(clean("a:b.md"), "a:b.md");
  assert.equal(clean("a\\b.md"), "a/b.md");
  for (const path of ["a\\..\\..\\b", "C:\\a.md", "회의 10:30.md", "a?.md", "nul.md", "COM1", "a./b", "a /b"]) assert.throws(() => clean(path), /잘못된 경로/, path);
});

test("usage-log: 사용 기록을 쓰고 대화 기록을 모은다", async () => {
  const paths = await load("usage-log/server/paths.ts");
  paths.openPaths(context("usage-log"));
  const { localDay } = await load("usage-log/server/day.ts");
  const now = Date.now();
  await (await load("usage-log/server/log.ts")).writeEvents([{ t: now, e: "시험" }]);
  assert.deepEqual(readFileSync(join(paths.eventsDir, `${localDay(now)}.jsonl`), "utf8"), `${JSON.stringify({ t: now, e: "시험" })}\n`);

  const root = join(HOME, "work", "Acme");
  const line = (id, cwd) => [
    { type: "user", timestamp: new Date(now - 1000).toISOString(), cwd, message: { content: "안녕" } },
    { type: "assistant", timestamp: new Date(now).toISOString(), message: { id, model: "opus", usage: { input_tokens: 10, output_tokens: 5 } } },
  ].map((entry) => `${JSON.stringify(entry)}\n`).join("");
  const projects = join(HOME, ".claude/projects");
  put(join(projects, "acme/s1.jsonl"), line("m1", join(root, ".claude/worktrees/x")));
  put(join(projects, "other/s2.jsonl"), line("m2", join(HOME, "work", "Acme-2")));
  const { claudeTokens } = await load("usage-log/server/claude-tokens.ts");
  assert.equal((await claudeTokens(localDay(now), localDay(now)))[localDay(now)].opus.messages, 2);
  assert.ok(existsSync(join(paths.cacheDir, "claude-tokens.json")));

  const db = new DatabaseSync(put(join(HOME, ".paseo/paseo.db"), ""));
  db.exec("CREATE TABLE agents (id, title, workspace_id, record_json); CREATE TABLE workspaces (workspace_id, project_id)");
  db.close();
  put(join(HOME, ".paseo/projects/projects.json"), JSON.stringify([{ projectId: "p", rootPath: root, displayName: "에크미", customName: null }]));
  const { sessions } = await (await load("usage-log/server/sessions.ts")).sessionStats(2);
  assert.deepEqual(sessions.map((row) => [row.id, row.project]).sort(), [["s1", "에크미"], ["s2", "Acme-2"]]);
  const { usageStatsTool } = await load("usage-log/server/agent-tool.ts");
  const read = async (input) => (await usageStatsTool.execute({ days: 2, ...input }, {})).text;
  assert.match(await read({ view: "cost" }), /세션 2개, 호출 2회\n[^]*프로젝트별: [^\n]*에크미[^]*대화 기록: s1/);
  assert.match(await read({ view: "app" }), /Claude 출력 토큰: opus 10\n/);
});

test("claude-usage-labels: .credentials.json 에서 로그인을 찾고 임계 알림을 넣는다", async () => {
  const path = join(HOME, ".claude/.credentials.json");
  put(path, JSON.stringify({ claudeAiOauth: { accessToken: "fake", expiresAt: Date.now() + 3_600_000, accountUuid: "acc", organizationUuid: "org" } }));
  const { discover } = await load("claude-usage-labels/server/usage.ts");
  const noFetch = () => assert.fail("API 를 부르면 안 된다");
  // Windows 는 실제 운영체제를 그대로 쓰고, 나머지는 Keychain 에 닿지 않게 Windows 인 척한다.
  const accounts = await discover({ kind: "global" }, WINDOWS ? {} : { platform: "win32" }, noFetch);
  assert.deepEqual(accounts.map((account) => [account.key, account.input.route]), [["acc.org", { store: "claude", path }]]);

  (await load("claude-usage-labels/server/paths.ts")).openPaths(context("claude-usage-labels"));
  const { alertUsage } = await load("claude-usage-labels/server/usage-alerts.ts");
  await alertUsage({ status: "available", windows: [{ id: "weekly", label: "Weekly", usedPct: 91, resetsAt: null }] });
  const inbox = readdirSync(join(HOME, ".paseo/plugin-data/dispatch-board/notify-inbox"));
  assert.match(inbox.join(), /^claude-usage-weekly-90-\d+\.json$/);
});
