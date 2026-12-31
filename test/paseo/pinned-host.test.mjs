import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { load } from "./setup.mjs";

registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "react-native"
      ? { url: `data:text/javascript,/*${globalThis.reactNative.Platform.OS}*/export const { Platform, AppState, TurboModuleRegistry } = globalThis.reactNative;`, shortCircuit: true }
      : next(specifier, context),
});

const KEY = "sidebar-view";
globalThis.reactNative = { Platform: { OS: "web" }, AppState: { currentState: "active" }, TurboModuleRegistry: { get: () => null } };
globalThis.Storage = class {
  #values = new Map();
  getItem(key) {
    return this.#values.get(key) ?? null;
  }
  setItem(key, value) {
    this.#values.set(key, value);
  }
};
globalThis.window = { localStorage: new Storage() };
/** Paseo 의 사이드바 저장소처럼 호스트 거르기를 적는다. */
const pin = (...hostFilters) => window.localStorage.setItem(KEY, JSON.stringify({ state: { hostFilters }, version: 8 }));
const settled = () => new Promise((done) => setImmediate(done));

const { getPinnedHost, whileShown } = await load("dispatch-board/client/core/pinned-host.ts");

/** 호스트마다 도는 플러그인이 화면에 하나만 두고 함께 쓰는 것. 유령·공용 스타일처럼 멈출 때 누구 것인지 보지 않고 지운다. */
let style = null;

/** 호스트 하나에 붙은 플러그인. 지금 등록돼 있는 것을 items 에 둔다. */
function plugin(serverId, list = async () => ({ self: { serverId }, hosts: [] }), shown = whileShown) {
  const items = new Set();
  let starts = 0;
  const client = {
    paseo: { hosts: { list } },
    addScreen: ({ id }) => (items.add(id), () => items.delete(id)),
    addHeaderButton: ({ id }) => (items.add(id), { update() {}, remove: () => items.delete(id) }),
  };
  const stop = shown(client, (c) => {
    starts += 1;
    c.addScreen({ id: "screen" });
    c.addHeaderButton({ id: "button" });
    items.add("timer");
    style ??= serverId;
    return () => {
      items.delete("timer");
      style = null;
    };
  });
  return { items, stop, starts: () => starts };
}

test("한 호스트로 고정하면 그 호스트의 플러그인만 남고, 풀면 모두 돌아온다", async (t) => {
  const [here, there] = [plugin("here"), plugin("there")];
  t.after(() => (here.stop(), there.stop(), pin()));
  const all = ["screen", "button", "timer"];
  assert.deepEqual([[...here.items], [...there.items]], [all, all], "고정하지 않았으면 묻기 전에 바로 시작한다");
  await settled();

  // 먼저 뜬 쪽과 나중에 뜬 쪽 어느 쪽으로 옮겨도 함께 쓰는 것이 남는다.
  pin("here");
  await settled();
  assert.equal(getPinnedHost(), "here");
  assert.deepEqual([[...here.items], [...there.items], style], [all, [], "here"]);

  pin("there");
  await settled();
  assert.deepEqual([[...here.items], [...there.items], style], [[], all, "there"]);

  pin("here");
  await settled();
  assert.deepEqual([[...here.items], [...there.items], style], [all, [], "here"]);

  pin("here", "there");
  await settled();
  assert.deepEqual([[...here.items], [...there.items]], [all, all], "여러 호스트를 고르면 고정이 아니다");
});

test("고정한 채로 켜면 자기 호스트를 안 뒤에 시작하고, 끄면 다시 시작하지 않는다", async (t) => {
  pin("here");
  t.after(() => pin());
  const [here, there] = [plugin("here"), plugin("there")];
  assert.deepEqual([here.items.size, there.items.size], [0, 0]);
  await settled();
  assert.deepEqual([here.items.size, there.items.size], [3, 0]);

  there.stop();
  here.stop();
  pin("there");
  await settled();
  assert.deepEqual([here.items.size, there.items.size, there.starts()], [0, 0, 0]);
});

test("휴대폰: 앱 저장소의 고정값을 읽은 뒤에 시작하고, 호스트마다 도는 플러그인이 함께 바뀐다", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const state = (...hostFilters) => JSON.stringify({ state: { hostFilters }, version: 8 });
  let stored = state("here");
  let reads = 0;
  const storage = { multiGet: (keys, done) => queueMicrotask(() => (reads++, done(null, [[keys[0], stored]]))) };
  const appState = { currentState: "active" };
  const web = globalThis.reactNative;
  globalThis.reactNative = { Platform: { OS: "ios" }, AppState: appState, TurboModuleRegistry: { get: (name) => (name === "RNCAsyncStorage" ? storage : null) } };
  t.after(() => (globalThis.reactNative = web));

  // 앱은 플러그인과 호스트마다 묶음을 따로 평가하므로 모듈도 따로다.
  const modules = await Promise.all(["bot", "notes"].map((id) => load(`${id}/client/core/pinned-host.ts`)));
  const [here, there] = [plugin("here", undefined, modules[0].whileShown), plugin("there", undefined, modules[1].whileShown)];
  assert.deepEqual([here.items.size, there.items.size], [0, 0], "읽기 전에는 시작하지 않는다");
  await settled();
  assert.deepEqual([here.items.size, there.items.size, style, reads], [3, 0, "here", 1], "저장소는 한 번만 읽는다");

  const tick = async () => (t.mock.timers.tick(1_000), await settled());
  stored = state("there");
  appState.currentState = "background";
  await tick();
  assert.equal(modules[0].getPinnedHost(), "here", "앱이 뒤에 있으면 읽지 않는다");
  appState.currentState = "active";
  await tick();
  assert.deepEqual([here.items.size, there.items.size, style], [0, 3, "there"]);
  assert.deepEqual(modules.map((m) => m.getPinnedHost()), ["there", "there"]);

  stored = state();
  await tick();
  assert.deepEqual([here.items.size, there.items.size], [3, 3]);

  here.stop();
  there.stop();
  const before = reads;
  await tick();
  assert.deepEqual([here.items.size, there.items.size, reads], [0, 0, before], "모두 멈추면 더 읽지 않는다");
});

test("플러그인 하나가 멈추거나 시작하다 실패해도 나머지는 고정을 따르고, 등록한 것은 빠진다", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const items = new Set();
  let fail = false;
  const client = { paseo: { hosts: { list: async () => ({ self: { serverId: "here" }, hosts: [] }) } }, addScreen: ({ id }) => (items.add(id), () => items.delete(id)) };
  const stop = whileShown(client, (c) => {
    c.addScreen({ id: "screen" });
    if (fail) throw new Error("시작 실패");
    return () => {
      throw new Error("멈춤 실패");
    };
  });
  const other = plugin("there");
  t.after(() => (other.stop(), pin()));
  await settled();

  pin("there");
  await settled();
  assert.deepEqual([items.size, other.items.size], [0, 3]);
  fail = true;
  pin("here");
  await settled();
  assert.deepEqual([items.size, other.items.size, log.mock.callCount()], [0, 0, 2]);
  stop();
});
