// A 작업 사이드바·보드.
import { agentId } from "../fixture/seed.mjs";
import { row, visible } from "../lib/bench.mjs";
import { until, sleep } from "../lib/daemon.mjs";
import { areaOf } from "../metrics.mjs";
import { p95, quantile } from "../lib/stats.mjs";
import { gap, styles } from "./shared.mjs";

const D = "dispatch-board";
const BOARD = `document.querySelector('[role=button][aria-label="보드"]')`;

export default async function run(bench) {
  const { page, client } = bench;
  const out = {};

  // 세션 줄 클릭: 누른 때부터 대화가 보일 때까지 전체. 플러그인 없는 앱의 같은 값을 참고로 붙인다.
  const { on, off } = bench.shared ?? {};
  if (bench.want("a.click.first", "a.click.again")) {
    for (const kind of ["first", "again"]) {
      const { value, p50, n, detail } = gap(on.click[kind], off.click[kind], "ms", styles(on.click, off.click));
      out[`a.click.${kind}`] = { ...detail["플러그인 있음"], detail: { "플러그인이 늘린 시간": { value, p50, n }, ...detail } };
      out[`a.click.${kind}.bare`] = detail["플러그인 없음"];
    }
  }
  // 상태 변화: 판정은 호출 스택으로 잡힌 플러그인 코드, 플러그인 없는 앱보다 늘어난 전체는 참고.
  if (bench.want("a.change.js")) {
    const all = gap(on.change.list, off.change.list, "js", styles(on.change, off.change));
    out["a.change.js"] = { ...all.detail["스택으로 잡힌 플러그인 JS"], detail: { "많이 쓴 곳(20회 합)": on.change.top } };
    out["a.change.js.all"] = all;
  }

  // 보드 열기: 카드 메뉴 단추가 보이면 카드가 그려진 것이다. 대화 화면에서 열고 돌아가기를 거듭한다.
  let boards;
  if (bench.want("a.board.open", "a.long")) {
    const rounds = bench.times(20, 6);
    boards = await bench.record(async () => {
      const list = [];
      for (let i = 0; i < rounds; i++) {
        list.push(await bench.act(() => page.click(BOARD), visible('[aria-label="시험 todo-1, 메뉴"]')));
        await sleep(400);
        if (i < rounds - 1) await bench.openSession("top-2"), await sleep(300);
      }
      return list;
    });
    out["a.board.open"] = p95(boards.result.map((b) => b.to - b.from), { "그중 플러그인 JS": p95(boards.result.map((b) => boards.sum(b.from, b.to).plugin)) });
  }

  // 카드 메뉴: 보드 카드의 「…」 단추와 사이드바 줄 우클릭.
  let menus;
  if (bench.want("a.menu.open", "a.long")) {
    const rounds = bench.times(12, 5);
    menus = await bench.record(async () => {
      const list = [];
      const open = async (press) => {
        list.push(await bench.act(press, visible("[role=menu] [role=menuitem]")));
        await sleep(250);
        await page.press({ x: 3, y: 860 }); // 메뉴 바깥(왼쪽 아래 모서리)
        await until(() => page.eval("!document.querySelector('[role=menu]')"), "메뉴 닫힘", 5_000, 50);
        await sleep(150);
      };
      if (!(await page.eval(`!!${visible('[aria-label="시험 todo-1, 메뉴"]')}`))) {
        await page.click(BOARD);
        await until(() => page.eval(`!!${visible('[aria-label="시험 todo-1, 메뉴"]')}`), "보드", 5_000, 50);
        await sleep(400);
      }
      for (let i = 0; i < rounds; i++) await open(() => page.click(visible(`[aria-label="시험 todo-${1 + (i % 2)}, 메뉴"]`)));
      await bench.openSession("top-2");
      await sleep(400);
      for (let i = 0; i < rounds; i++) await open(() => page.click(row(`top-${3 + (i % 4)}`), "right"));
      return list;
    });
    const menuMs = menus.result.map((b) => b.to - b.from);
    out["a.menu.open"] = p95(menuMs, { "보드 카드": p95(menuMs.slice(0, rounds)), "사이드바 줄": p95(menuMs.slice(rounds)) });
  }

  if (bench.want("a.change.rows", "a.change.dup")) {
    const effects = await bench.changeEffects();
    out["a.change.rows"] = { value: Math.max(...effects.map((e) => e.extra.length)), n: effects.length, p50: quantile(effects.map((e) => e.extra.length), 0.5) };
    out["a.change.dup"] = await bench.changeCalls((call) => areaOf(call) === "A");
  }

  if (bench.want("a.rpc")) {
    const rpc = await bench.rpc([[D, "projects.list"], [D, "plans.list"], [D, "board.get"], [D, "board.get", { full: true }, "board.get(전체)"]]);
    // 완료는 되돌릴 수 없는 한 번짜리라 완료 → 되살리기 → 칸 되돌리기를 한 벌로 거듭한다.
    const complete = [];
    const cardOf = async () => (await client.rpc(D, "board.get")).cards.find((c) => c.sessionId === agentId("top-9"));
    const cardId = (await cardOf()).id;
    for (let i = 0; i < bench.times(12, 4); i++) {
      const at = performance.now();
      await client.rpc(D, "board.complete", { cardId });
      complete.push(performance.now() - at);
      await sleep(300);
      await client.rpc(D, "sessions.unarchive", { agentId: agentId("top-9") });
      await client.rpc(D, "board.move", { id: cardId, column: "doing" });
      await sleep(300);
    }
    rpc.detail["board.complete"] = p95(complete);
    if (rpc.detail["board.complete"].value > rpc.value) Object.assign(rpc, rpc.detail["board.complete"], { detail: { ...rpc.detail, 가장느린것: "board.complete" } });
    out["a.rpc"] = rpc;
  }

  if (bench.want("a.idle")) out["a.idle"] = bench.idleResult(await bench.idle(), [], [D]);
  if (bench.want("a.reload")) out["a.reload"] = await bench.reload([[D, "projects.list"], [D, "plans.list"], [D, "board.get"]]);
  if (bench.want("a.long")) out["a.long"] = bench.longResult({ shared: { "세션 열기": [on.click.long, off.click.long], "상태 변화": [on.change.long, off.change.long] }, own: { 보드: [boards.long, boards.result], 메뉴: [menus.long, menus.result] } });
  return out;
}
