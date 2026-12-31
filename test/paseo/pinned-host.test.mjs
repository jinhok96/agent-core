import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { load } from "./setup.mjs";

registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "react-native" ? { url: "data:text/javascript,export const Platform = { OS: 'web' };", shortCircuit: true } : next(specifier, context),
});

const KEY = "sidebar-view";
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
function plugin(serverId, list = async () => ({ self: { serverId }, hosts: [] })) {
  const items = new Set();
  let starts = 0;
  const client = {
    paseo: { hosts: { list } },
    addScreen: ({ id }) => (items.add(id), () => items.delete(id)),
    addHeaderButton: ({ id }) => (items.add(id), { update() {}, remove: () => items.delete(id) }),
  };
  const stop = whileShown(client, (c) => {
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
