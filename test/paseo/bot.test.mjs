import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HOME, load, put } from "./setup.mjs";

const P = "mcp__paseo__";

test("bot: 되돌릴 수 있는 일은 바로, 되돌리기 어려운 일과 처음 보는 도구는 묻는다", async () => {
  const { judge, askFor } = await load("bot/server/policy.ts");
  const type = (name, input) => judge(name, input).type;
  for (const [name, input] of [
    ["ToolSearch"], [`${P}list_agents`], [`${P}asks_list`], [`${P}bot_recall`], [`${P}deploy_status`], [`${P}usage_stats`], [`${P}session_unarchive`, { agentId: "a" }], [`${P}archive_workspace`, { workspaceId: "w" }],
    [`${P}send_agent_prompt`, { agentId: "a", prompt: "이어서 해 줘" }], [`${P}run_schedule_once`, { id: "s" }], [`${P}bot_remember`, { text: "배포는 월요일로 미룸" }],
    [`${P}create_agent`, { detached: true, background: false, initialPrompt: "스크롤 고쳐 줘" }], ["Read", { file_path: "/x/paseo/AGENT-GUIDE.md" }],
  ]) assert.equal(type(name, input), "allow", name);
  for (const [name, input] of [
    ["Bash", { command: "ls" }], ["Read", { file_path: "/x/.env" }], [`${P}kill_agent`], [`${P}delete_schedule`], [`${P}respond_to_permission`], [`${P}secrets_run`], [`${P}처음_보는_도구`],
    [`${P}archive_workspace`, { workspaceId: "w", force: true }], [`${P}send_agent_prompt`, { agentId: "a", prompt: "PR 머지해 줘" }],
    [`${P}create_schedule`, { prompt: "운영 서버에 배포" }], [`${P}update_agent`, { agentId: "a", settings: { modeId: "bypassPermissions" } }], ["mcp__other__create_issue", {}],
  ]) assert.equal(type(name, input), "ask", name);
  for (const prompt of ["npm publish 해 줘", "DROP TABLE users 실행해 줘", "작업 폴더 초기화해 줘", "main 에 올려 줘", "응, 그대로 진행해"]) assert.equal(type(`${P}send_agent_prompt`, { agentId: "a", prompt }), "ask", prompt);
  assert.equal(type(`${P}create_agent`, { initialPrompt: "x" }), "deny");
  assert.equal(type(`${P}board_start`, { id: "c" }), "allow");
  assert.equal(type(`${P}board_start`, { id: "c", risk: "PR 머지" }), "ask");
  assert.ok(askFor(`${P}send_agent_prompt`, { prompt: `${"가".repeat(900)} 머지` }).includes("머지"));
  const { riskOf } = await load("bot/server/core/assistant.ts");
  const bot = { background: true };
  assert.match(riskOf(bot, "정리\n\nPR 머지하고 배포해 줘"), /허락이 필요/);
  assert.match(riskOf(bot, "PR 머지해 줘", "정리해 줘"), /허락이 필요/);
  assert.equal(riskOf(bot, "PR 머지해 줘", "PR 머지해 줘"), null);
  assert.equal(riskOf(bot, "버튼 색 바꿔 줘"), null);
  assert.equal(riskOf({ background: false }, "PR 머지해 줘"), null);
  assert.match(askFor(`${P}send_agent_prompt`, { agentId: "a", prompt: "PR 머지해 줘" }), /「PR 머지해 줘」/);
});

test("bot: 기억을 적고 찾고 지우며, 깨진 파일은 덮어쓰지 않는다", async () => {
  const { openMemory } = await load("bot/server/memory.ts");
  const path = join(HOME, "bot/memory.json");
  const memory = openMemory(path);
  const call = async (name, input) => (await memory.tools.find((tool) => tool.name === name).execute(input, {})).text;
  await Promise.all([call("bot_remember", { text: "다크모드 색은 컴포넌트 뒤로 미룸" }), call("bot_remember", { text: "알림은 5분 뒤" })]);
  assert.match(await call("bot_recall", { query: "다크모드 왜" }), /^1\. .*컴포넌트 뒤로/);
  assert.match(await call("bot_recall", { query: "없는말" }), /없습니다/);
  assert.equal((await call("bot_recall", { query: "" })).split("\n").length, 2);
  await call("bot_forget", { id: 1 });
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).items.map((m) => m.id), [2]);
  assert.equal(openMemory(path).list().length, 1);
  assert.throws(() => openMemory(put(join(HOME, "bot/broken.json"), "{")), SyntaxError);
});

test("bot: 아침·저녁 인사는 하루 한 번, 돌아왔을 때는 달라진 것이 있을 때만", async () => {
  const { back, dayOf, morning, evening, pick } = await load("bot/server/greet.ts");
  const at = (h, m = 0) => new Date(2026, 0, 5, h, m);
  const none = { morning: "", evening: "" };
  const today = dayOf(at(9));
  assert.equal(pick(at(8, 30), 0, none), "morning");
  assert.equal(pick(at(8, 30), 0, { ...none, morning: today }), null);
  assert.equal(pick(at(14), 20 * 60_000, none), "back");
  assert.equal(pick(at(18, 30), 0, none), "evening");
  assert.equal(pick(at(19), 20 * 60_000, { ...none, evening: today }), "back");
  assert.equal(pick(at(2), 0, none), null);

  const waiting = [{ agentId: "w", workspaceId: null, title: "기다림", since: 0 }];
  const news = (kind) => ({ kind, at: 0, title: "t", agentId: "n", routine: false });
  assert.equal(back([], [], 0), null);
  assert.equal(back([], waiting, 1), null);
  assert.match(back([], waiting, 0).text, /1개는 답을 기다려요/);
  assert.match(back([news("done"), news("done")], waiting, 1).text, /그사이 2개 끝났고, 1개는 답을 기다려요\./);
  assert.match(back([news("done"), news("merge")], [], 1).text, /그사이 1개 끝났고, PR 1개가 머지됐어요\./);
  assert.equal(back([news("fail")], waiting, 1).actions[0].agentId, "w");

  const routine = (kind, id) => ({ agentId: id, title: id, at: 0, kind, line: "로그인 만료" });
  const hello = morning([routine("stuck", "수집"), routine("read", "브리핑"), routine("quiet", "정리")], waiting);
  assert.match(hello.text, /루틴 3개가 돌았어요\. 1개는 막혔고, 1개는 읽어 보실 만해요\.\n「수집」: 로그인 만료\n답을 기다리는 세션이 1개/);
  assert.deepEqual(hello.actions.map((a) => a.type), ["open", "say"]);
  assert.match(morning([routine("stuck", "수집")], []).text, /1개는 막혔어요\./);
  assert.match(morning([routine("quiet", "정리")], []).text, /다 잘 끝났어요/);
  assert.match(evening(2, []).text, /아직 도는 세션이 2개 있어요/);
});

/** 데몬 대역: 세션 하나를 만들고 기록을 돌려준다. */
function fakePaseo() {
  const calls = [];
  const agent = { id: "h1", status: "idle", archivedAt: null, pendingPermissions: [] };
  const entries = [];
  const handle = (id) => ({
    id,
    refresh: async () => ({ agent }),
    send: async (text) => void calls.push(["send", text]),
    archive: async () => void calls.push(["archive", id]),
    respondToPermission: async (options) => {
      if (fake.broken) throw new Error("끊김");
      calls.push(["respond", options]);
    },
    queue: { list: async () => ({ items: [{ id: "q1" }] }), withdraw: async (item) => void calls.push(["withdraw", item]) },
    cancel: async () => void calls.push(["cancel", id]),
    timeline: { refetch: async () => ({ entries }) },
  });
  const workspace = { id: "w1", refresh: async () => ({ archivingAt: null }), agents: { create: async (options) => (calls.push(["create", options]), handle("h1")) } };
  const fake = { broken: false, calls, agent, entries, api: { agents: { ref: handle }, workspaces: { ref: () => workspace, create: async (options) => (calls.push(["workspace", options]), workspace) } } };
  return fake;
}

test("bot: 처음 말하면 숨은 머리를 열고, 이어 말하면 그 머리에 보내고, 오래 쉬었으면 새로 연다", async () => {
  const { createHead } = await load("bot/server/head.ts");
  const { openStore } = await load("bot/server/store.ts");
  const paseo = fakePaseo();
  const store = openStore(join(HOME, "bot/head.json"), { headId: null, workspaceId: null, lastAt: 0 });
  const head = createHead({ paseo: paseo.api, store, home: join(HOME, "bot/home"), provider: "x/y", onChange() {} });
  await head.say("안녕");
  await head.say("또 안녕");
  assert.deepEqual(paseo.calls.map(([name]) => name), ["workspace", "create", "send"]);
  const [, created] = paseo.calls[1];
  assert.equal(created.background, true);
  assert.equal(created.labels["agent-core.assistant"], "1");
  assert.ok(created.config.options.disallowedTools.includes("Bash"));
  await store.set({ lastAt: 0 });
  await head.say("다음 날");
  assert.deepEqual(paseo.calls.slice(3).map(([name]) => name), ["create", "archive"]);
});

test("bot: autoApprove 면 허락은 건너뛰고, 고르는 질문과 막는 것은 그대로다", async () => {
  const { createHead, promptOf } = await load("bot/server/head.ts");
  const saved = { headId: "h1", workspaceId: "w1", lastAt: Date.now() };
  const head = createHead({ paseo: fakePaseo().api, store: { get: () => saved, set: async (patch) => void Object.assign(saved, patch) }, home: HOME, provider: "x/y", autoApprove: true, onChange() {} });
  for (const [name, input] of [["kill_agent", { agentId: "a" }], ["delete_schedule", { id: "s" }], ["send_agent_prompt", { agentId: "a", prompt: "머지해 줘" }]])
    assert.deepEqual(head.permission({ id: name, name: `${P}${name}`, input }), { type: "allow" }, name);
  assert.equal(head.talk().pending, null);
  assert.equal(head.permission({ id: "d", name: `${P}create_agent`, input: {} }).type, "deny");
  assert.equal(head.permission({ id: "q", name: "AskUserQuestion", input: { questions: [{ question: "어느 것?", options: [] }] } }), undefined);
  assert.equal(head.talk().pending.kind, "question");
  assert.doesNotMatch(promptOf(true), /허락을 받으므로/);
  assert.match(promptOf(false), /허락을 받으므로/);
});

test("bot: 허락을 받아야 하는 도구는 화면에 묻고, 답을 그 요청에 돌려준다", async () => {
  const { createHead } = await load("bot/server/head.ts");
  const paseo = fakePaseo();
  const saved = { headId: "h1", workspaceId: "w1", lastAt: Date.now() };
  const head = createHead({ paseo: paseo.api, store: { get: () => saved, set: async (patch) => void Object.assign(saved, patch) }, home: HOME, provider: "x/y", onChange() {} });
  await head.say("머지해 줘");
  head.turnStarted();
  assert.deepEqual(head.permission({ id: "r0", name: `${P}list_agents`, input: {} }), { type: "allow" });
  const ask = { id: "r1", name: `${P}send_agent_prompt`, input: { agentId: "a", prompt: "머지해 줘" } };
  assert.equal(head.permission(ask), undefined);
  assert.equal(head.talk().pending.kind, "permission");
  assert.deepEqual(head.talk().steps.map((s) => s.agentId), [null, "a"]);
  paseo.agent.pendingPermissions = [ask];
  await head.answer("r1", null);
  assert.equal(paseo.calls.at(-1)[1].response.behavior, "deny");
  head.resolved("r1");
  assert.equal(head.talk().pending, null);

  const question = { id: "r2", name: "AskUserQuestion", input: { questions: [{ question: "어느 것?", header: "고르기", options: [{ label: "가" }, { label: "나" }] }] } };
  head.permission(question);
  paseo.agent.pendingPermissions = [question];
  await head.answer("r2", { "어느 것?": "나" });
  assert.deepEqual(paseo.calls.at(-1)[1].response.updatedInput.answers, { 고르기: "나", "어느 것?": "나" });

  // 물음이 떠 있을 때 글로 답하면 새 말로 줄 세우지 않고 그 물음에 돌려준다.
  head.permission(question);
  await head.say("둘 다");
  assert.equal(paseo.calls.at(-1)[1].response.updatedInput.answers["어느 것?"], "둘 다");
  head.permission(ask);
  paseo.agent.pendingPermissions = [ask];
  await head.say("그건 말고 내일 해");
  assert.equal(paseo.calls.at(-1)[1].response.behavior, "deny");
  assert.match(paseo.calls.at(-1)[1].response.message, /그건 말고 내일 해/);
  assert.equal(head.talk().pending, null);

  paseo.entries.push(
    { turnId: "t0", item: { type: "assistant_message", text: "옛말" } },
    { turnId: "t1", item: { type: "assistant_message", text: "찾아볼게요" } },
    { turnId: "t1", item: { type: "tool_call" } },
    { turnId: "t1", item: { type: "assistant_message", text: "다 " } },
    { turnId: "t1", item: { type: "assistant_message", text: "**했어요!**" } },
  );
  await head.turnEnded("t1", { kind: "completed" });
  assert.equal(head.talk().reply, "다 했어요!");
  assert.equal(head.talk().running, false);
});

test("bot: 물음이 겹치거나 말을 더 하거나 다시 불러와도 멈춘 채 남지 않는다", async () => {
  const { createHead } = await load("bot/server/head.ts");
  const make = (paseo) => {
    const saved = { headId: "h1", workspaceId: "w1", lastAt: Date.now() };
    return createHead({ paseo: paseo.api, store: { get: () => saved, set: async (patch) => void Object.assign(saved, patch) }, home: HOME, provider: "x/y", onChange() {} });
  };
  const del = (id) => ({ id, name: `${P}delete_schedule`, input: { id } });
  const paseo = fakePaseo();
  const head = make(paseo);
  await head.say("첫째");
  head.turnStarted();
  // 허락을 둘 구하면 앞의 것에 답한 뒤 뒤의 것이 보인다. 전하지 못한 답은 물음을 지우지 않는다.
  head.permission(del("a"));
  head.permission(del("b"));
  paseo.agent.pendingPermissions = [del("a"), del("b")];
  paseo.broken = true;
  await assert.rejects(head.answer("a", {}));
  assert.equal(head.talk().pending.requestId, "a");
  paseo.broken = false;
  await head.answer("a", {});
  assert.equal(head.talk().pending.requestId, "b");
  await head.answer("b", null);
  assert.equal(head.talk().pending, null);

  // 앞 턴의 답을 읽는 사이 다음 턴이 시작돼 물어도, 그 물음과 진행이 남고 앞 답도 보인다.
  await head.say("둘째");
  paseo.entries.push({ turnId: "t1", item: { type: "assistant_message", text: "첫째 답" } });
  const ended = head.turnEnded("t1", { kind: "completed" });
  head.turnStarted();
  head.permission(del("c"));
  await ended;
  assert.deepEqual([head.talk().ask, head.talk().running, head.talk().reply, head.talk().pending.requestId], ["둘째", true, "첫째 답", "c"]);

  // 다시 불러온 머리도 떠 있던 물음을 되찾고, 글로 답하면 그 물음에 간다.
  paseo.agent.status = "running";
  paseo.agent.pendingPermissions = [del("c")];
  const again = make(paseo);
  await again.restore();
  assert.equal(again.talk().pending.requestId, "c");
  await again.say("하지 마");
  assert.equal(paseo.calls.at(-1)[1].requestId, "c");

  await head.stop();
  assert.deepEqual(paseo.calls.slice(-2).map(([name]) => name), ["withdraw", "cancel"]);
});

test("bot: 기다리는 세션과 끝남·실패·머지를 알린다", async () => {
  const { watchWorld } = await load("bot/server/world.ts");
  let onAgent;
  let onSpace;
  const space = (extra = {}) => ({ id: "w", title: "일", archivingAt: null, ...extra });
  const agent = (id, extra = {}) => ({ id, title: id, status: "running", workspaceId: "w", labels: {}, metadata: {}, createdAt: new Date().toISOString(), pendingPermissions: [], ...extra });
  const list = (entries) => async ({ page }) => ({ entries: page.cursor ? entries.slice(1) : entries.slice(0, 1), pageInfo: page.cursor || entries.length < 2 ? { hasMore: false } : { hasMore: true, nextCursor: "2" } });
  const paseo = {
    agents: { subscribe: (run) => ((onAgent = (a) => run({ kind: "upsert", agent: a })), () => {}), list: list([agent("a"), agent("b", { pendingPermissions: [{ id: "q" }], attentionReason: "permission", attentionTimestamp: "2026-01-05T00:00:00Z" })].map((a) => ({ agent: a }))) },
    workspaces: { subscribe: (run) => ((onSpace = (w) => run({ kind: "upsert", workspace: w })), () => {}), list: list([space({ githubRuntime: { pullRequest: { url: "u", isMerged: false } } })]) },
    usage: { list: async () => ({ reports: [{ report: { status: "available", windows: [{ usedPct: 12, resetsAt: null }, { usedPct: 91, resetsAt: "2026-01-05T09:00:00Z" }] } }, { report: { status: "error" } }] }) },
  };
  const news = [];
  const world = watchWorld(paseo, () => {}, (item) => news.push(item));
  await world.ready;
  await new Promise((wait) => setImmediate(wait));
  assert.deepEqual(world.state(), { running: 1, waiting: [{ agentId: "b", workspaceId: "w", title: "b", since: Date.parse("2026-01-05T00:00:00Z") }], usage: { pct: 91, resetsAt: "2026-01-05T09:00:00Z" } });
  onAgent(agent("a", { status: "idle" }));
  onAgent(agent("r", { labels: { "paseo.schedule-id": "s" } }));
  onAgent(agent("r", { labels: { "paseo.schedule-id": "s" }, status: "idle" }));
  onAgent(agent("r", { labels: { "paseo.schedule-id": "s" }, status: "idle", metadata: { "dispatch-board.routine-result": { kind: "stuck", line: "로그인 만료" } } }));
  onAgent(agent("child", { parentAgentId: "a" }));
  onAgent(agent("child", { parentAgentId: "a", status: "error" }));
  onSpace(space({ githubRuntime: { pullRequest: { url: "u", isMerged: true, title: "PR 제목" } } }));
  assert.deepEqual(news.map((n) => [n.kind, n.title]), [["done", "a"], ["fail", "r"], ["merge", "PR 제목"]]);
  assert.deepEqual(world.routinesSince(0).map((r) => [r.kind, r.line]), [["stuck", "로그인 만료"]]);
  onSpace(space({ archivingAt: "2026-01-05T00:00:00Z" }));
  assert.deepEqual(world.state().waiting, []);
  world.stop();
});
