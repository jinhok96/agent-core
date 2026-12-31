// 시나리오들이 함께 쓰는 재는 방법.
import { agentId, LIVE, parentOf, workspaceId } from "../fixture/seed.mjs";
import { sleep, until } from "./daemon.mjs";
import { profiled, sum, topFrames } from "./profile.mjs";
import { usage } from "./proc.mjs";
import { p95, round } from "./stats.mjs";

/** 화면에 보이는 요소만 찾는 선택 식. 숨겨 둔 워크스페이스 화면이 DOM 에 남아 있다. */
export const visible = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right > 0 && r.left < innerWidth; })`;
/** 작업 사이드바의 줄. 플러그인 없는 화면이면 내장 사이드바의 줄. */
export const row = (name) => `(document.querySelector('[aria-label^="시험 ${name},"]') ?? [...document.querySelectorAll('[data-testid^="sidebar-workspace-title-"]')].find((e) => e.textContent.trim() === "시험 ${name}"))`;
/** 그 세션 자신의 대화가 화면에 그려졌는지. 옆 칸에 뜨는 다른 세션(상위 세션)의 대화는 플러그인이 `db-chat:<세션 id>` 로 감싸므로 뺀다. */
const chatShown = (name) => `(location.href.includes("${workspaceId(name)}") && [...document.querySelectorAll('[data-testid$="${workspaceId(name)}"][data-testid^="workspace-deck-entry"] [data-testid=user-message]')].some((e) => !e.closest('[data-testid^="db-chat:"]') && e.getBoundingClientRect().width > 0))`;

/** bare: 플러그인 없는 화면. pace: 빠른 측정이 고른 지표(want)와 줄인 횟수(times). */
export function createBench({ client, page, pids, pace, bare = false }) {
  const cache = new Map();
  // 플러그인 CSS 가 느리게 만든 스타일 계산은 어느 함수의 몫으로도 잡히지 않아 따로 센다.
  const styleCost = async () => {
    await page.send("Performance.enable");
    const { metrics } = await page.send("Performance.getMetrics");
    const of = (name) => metrics.find((m) => m.name === name).value;
    return { ms: of("RecalcStyleDuration") * 1000, count: of("RecalcStyleCount") };
  };

  const bench = {
    client, page, pids, ...pace,
    /** 두 영역이 같은 장면을 쓰면 한 번만 잰다. */
    once: (key, run) => cache.get(key) ?? cache.set(key, run()).get(key),

    /** run 동안의 CPU 프로파일. 돌려주는 sum(from, to) 은 화면의 performance.now 시각을 받는다. long 은 그동안의 50ms 이상 긴 작업, style 은 스타일 다시 계산에 든 시간이다. */
    async record(run, interval = 200) {
      const from = await page.eval("performance.now()");
      const marks = [];
      const before = await styleCost();
      const { result, samples } = await profiled(page, async () => {
        // 프로파일러가 막 켜진 때는 표본이 빠질 수 있어 시계 맞춤을 앞뒤로 두 번 남긴다.
        await sleep(100);
        marks.push(await page.eval("__perf.sync()"));
        const value = await run();
        await sleep(200);
        marks.push(await page.eval("__perf.sync()"));
        return value;
      }, interval);
      const hits = samples.filter((s) => s.sync);
      if (!hits.length) throw new Error("프로파일 시계를 맞추지 못했습니다(__perfSync 표본 없음)");
      // 뒤쪽 표시만 잡혔으면 그 묶음의 첫 표본을 뒤쪽 시각과 맞춘다.
      const span = marks[1] - marks[0];
      const late = samples.at(-1).t - hits[0].t < span / 2;
      const shift = hits[0].t - marks[late ? 1 : 0];
      const within = (a, b) => sum(samples, a + shift, b + shift);
      const long = (await page.eval(`JSON.stringify(__perf.long.filter((l) => l.at >= ${from}))`).then(JSON.parse)).map((l) => {
        const part = within(l.at, l.at + l.ms);
        return { at: l.at, ms: round(l.ms), plugin: round(part.plugin), top: topFrames(part.top, 2) };
      });
      const after = await styleCost();
      const style = { ms: round(after.ms - before.ms), 횟수: after.count - before.count };
      return { result, sum: within, all: () => sum(samples), long, style };
    },

    /**
     * 플러그인이 원인인 200ms 이상 긴 작업 수.
     * shared: { 장면: [있음, 없음] } 본체도 하는 장면이라 플러그인 없을 때보다 늘어난 건수만 센다.
     * own: { 장면: [긴 작업, 창들] } 플러그인 화면을 여는 창에 걸친 것은 모두 센다.
     */
    longResult({ shared = {}, own = {} }) {
      const slow = (list) => list.filter((l) => l.ms >= 200);
      const count = {};
      for (const [name, [on, off]] of Object.entries(shared)) count[name] = Math.max(0, slow(on).length - slow(off).length);
      const mine = Object.entries(own).map(([name, [list, windows]]) => [name, list.filter((l) => windows.some((w) => l.at < w.to && l.at + l.ms > w.from))]);
      for (const [name, list] of mine) count[name] = slow(list).length;
      const seen = [...Object.values(shared).flatMap(([on]) => on), ...mine.flatMap(([, list]) => list)];
      return { value: Object.values(count).reduce((s, n) => s + n, 0), n: seen.length, detail: { 장면별: count, "플러그인 없을 때": Object.fromEntries(Object.entries(shared).map(([name, [, off]]) => [name, slow(off).length])), 가장긴것: seen.sort((a, b) => b.ms - a.ms).slice(0, 5) } };
    },

    /** 누르고(진짜 입력) 조건이 화면에 그려질 때까지. { from, to } 는 화면 시각. since: clickAt 은 뗀 때, downAt 은 누른 때부터. */
    async act(press, shown, since = "clickAt") {
      await page.eval(`void (__perf.${since} = null)`);
      const done = page.eval(`__perf.when(() => __perf.${since} !== null && (${shown})).then((to) => ({ from: __perf.${since}, to }))`);
      done.catch(() => {});
      await press();
      return done;
    },
    openSession: (name) => bench.act(() => page.click(row(name)), chatShown(name)),
    /** 사람처럼 80ms 누르고 있다가 떼며 세션을 열고, 누른 때부터 잰다. 누를 때 여는 화면이면 떼기 전에 대화가 뜰 수 있다. */
    holdSession: (name) => bench.act(() => page.click(row(name), "left", 80), chatShown(name), "downAt"),

    prompt: (name, directive) => client.send(agentId(name), `perf:${JSON.stringify(directive)}`),

    /**
     * 세션 상태 변화. 쉬는 세션을 돌게 했다가 800ms 뒤 끝낸다(변화 2건). 변화마다 { name, from, to } 를 돌려준다.
     * 끝 변화의 창은 1.5초를 둬 늦게 도는 일도 그 변화의 몫이 되게 한다. 줄의 상태 표시가 바뀌지 않으면 장면이 일어나지 않은 것이라 멈춘다.
     */
    async changes(names) {
      const out = [];
      for (const name of names) {
        const label = () => page.eval(`${row(name)}?.getAttribute("aria-label") ?? null`);
        const quiet = await label();
        const from = await page.eval("performance.now()");
        await bench.prompt(name, { do: "hold", ms: 800 });
        await sleep(600);
        const busy = await label();
        if (!bare && (!quiet || busy === quiet)) throw new Error(`${name} 줄의 상태가 바뀌지 않았습니다(${quiet})`);
        await sleep(1700);
        out.push({ name, from, to: from + 780 }, { name, from: from + 780, to: from + 2300 });
      }
      return out;
    },

    /** 상태 변화마다 다시 그린 줄과 플러그인 RPC. 다시 그린 줄 세기는 값이 들어 프로파일과 따로 돈다. */
    changeEffects: () =>
      bench.once("effects", async () => {
        await page.eval("void (__perf.commits.length = 0, __perf.calls.length = 0, __perf.render = true)");
        const list = await bench.changes(["kid-3", "kid-7", "top-5", "kid-3", "kid-7", "top-5"].slice(0, pace.times(6, 3)));
        const { commits, calls } = await page.eval("__perf.render = false, JSON.stringify({ commits: __perf.commits, calls: __perf.calls })").then(JSON.parse);
        const effects = list.map(({ name, from, to }) => {
          const lineage = new Set();
          for (let at = name; at; at = parentOf(at)) lineage.add(at);
          const rows = new Set(commits.filter((c) => c.at >= from && c.at < to).flatMap((c) => c.rows));
          return { name, own: [...rows].filter((r) => lineage.has(r)), extra: [...rows].filter((r) => !lineage.has(r)), calls: calls.filter((c) => c.at >= from && c.at < to) };
        });
        // 바뀐 줄조차 잡히지 않으면 줄 찾기가 깨진 것이라, 0줄로 통과시키지 않는다.
        const blind = effects.filter((e) => !e.own.length);
        if (blind.length) throw new Error(`다시 그린 줄을 세지 못했습니다(${blind.map((e) => e.name).join(", ")}). lib/page-probe.js 의 줄 찾기를 사이드바에 맞추세요.`);
        return effects;
      }),

    /** 영역의 RPC 가 변화 1건에 몇 번 나갔는지. 같은 입력으로 거듭 부른 횟수가 중복이다. */
    async changeCalls(owner) {
      const per = (await bench.changeEffects()).map(({ calls }) => {
        const count = {};
        for (const c of calls) if (owner(c)) count[`${c.method} ${c.input}`] = (count[`${c.method} ${c.input}`] ?? 0) + 1;
        return count;
      });
      const dup = per.map((count) => Object.values(count).reduce((s, n) => s + n - 1, 0));
      const total = {};
      for (const count of per) for (const [k, n] of Object.entries(count)) total[k] = (total[k] ?? 0) + n;
      return { value: Math.max(...dup), n: per.length, detail: { "변화 1건당 평균": Object.fromEntries(Object.entries(total).map(([k, n]) => [k, round(n / per.length, 2)])) } };
    },

    /** RPC 를 하나씩 이어 부른 왕복 시간. 첫 회(캐시 채우기)는 버린다. */
    async rpc(list, n = pace.times(40, 15)) {
      const detail = {};
      for (const [pluginId, method, input = {}, label = method] of list) {
        const times = [];
        for (let i = 0; i <= n; i++) {
          const at = performance.now();
          await client.rpc(pluginId, method, input);
          if (i) times.push(performance.now() - at);
          await sleep(15);
        }
        detail[label] = p95(times);
      }
      return worst(detail);
    },

    /**
     * 리로드가 끝난 직후 첫 RPC. 화면도 붙어 있어 실제처럼 화면의 다시 읽기와 겹친다.
     * RPC 마다 rounds 번 리로드하고 그 RPC 를 맨 먼저 부른다. 저수준 클라이언트는 리로드가 끝나야 답하므로 기동 시간은 따로 적는다.
     */
    async reload(list, rounds = pace.times(4, 1)) {
      const detail = {};
      const boot = [];
      for (const [pluginId, method, input = {}] of list) {
        const times = [];
        for (let i = 0; i < rounds; i++) {
          let at = performance.now();
          await client.reload(pluginId);
          boot.push(performance.now() - at);
          at = performance.now();
          await client.rpc(pluginId, method, input);
          times.push(performance.now() - at);
          await sleep(700);
        }
        detail[method] = p95(times);
      }
      return { ...worst(detail), detail: { ...detail, "리로드 자체": p95(boot) } };
    },

    /**
     * 아무것도 하지 않는 60초: 화면의 플러그인별 JS 와 플러그인 프로세스 CPU(한 코어 대비 %).
     * 세션 턴이 끝난 뒤 20초쯤 뒷일이 남으므로 run.mjs 가 다른 장면보다 먼저 부른다. 60초는 분 단위로 도는 일을 한 번은 담는 길이다.
     */
    idle: () =>
      bench.once("idle", async () => {
        await sleep(20_000);
        return bench.quiet();
      }),
    async quiet() {
      const before = usage(Object.values(pids));
      const at = performance.now();
      const { all } = await bench.record(() => sleep(pace.times(60_000, 20_000)), 1000);
      const ms = performance.now() - at;
      const after = usage(Object.values(pids));
      return {
        process: Object.fromEntries(Object.entries(pids).map(([id, pid]) => [id, ((after[pid].cpuMs - before[pid].cpuMs) / ms) * 100])),
        screen: Object.fromEntries(Object.entries(all().byPlugin).map(([id, cpu]) => [id, (cpu / ms) * 100])),
      };
    },
    idleResult({ process, screen }, processes, screens) {
      const detail = { ...Object.fromEntries(processes.map((id) => [`${id} 프로세스`, round(process[id] ?? 0, 3)])), ...Object.fromEntries(screens.map((id) => [`${id} 화면`, round(screen[id] ?? 0, 3)])) };
      return { value: round(Object.values(detail).reduce((s, v) => s + v, 0), 3), detail };
    },

    /** 쓰레기를 치운 뒤 플러그인이 붙들고 있는 것과 분리된 DOM. */
    async held() {
      for (let i = 0; i < 2; i++) await page.send("HeapProfiler.collectGarbage"), await sleep(300);
      const counts = await page.eval("JSON.stringify(__perf.counts())").then(JSON.parse);
      // DOM.getDetachedDomNodes 는 노드를 통째로 돌려줘 연결이 끊길 만큼 크다. 살아 있는 노드 수에서 문서에 붙은 수를 뺀다.
      const { nodes } = await page.send("Memory.getDOMCounters");
      return { ...counts, detached: nodes - (await page.eval("__perf.attached()")) };
    },
    /**
     * 한 번 열고 닫아 데운 뒤 20회 거듭하고, 늘어난 수를 센다. webview 는 데우기 전과 견준다(하나만 남아도 남은 것이다).
     */
    async leak(cycle, rounds = pace.times(20, 6)) {
      const start = await bench.held();
      for (let i = 0; i < 3; i++) await cycle();
      const before = await bench.held();
      for (let i = 0; i < rounds; i++) await cycle();
      const after = await bench.held();
      const grown = Object.fromEntries(Object.keys(after).map((k) => [k, Math.max(0, after[k] - (k === "webview" ? start : before)[k])]));
      return { value: Object.values(grown).reduce((s, v) => s + v, 0), n: rounds, detail: { "늘어난 수": grown, 처음: start, 데운뒤: before, 끝: after } };
    },
    waitRows: () => until(() => page.eval([...(bare ? ["top-2", "top-3"] : LIVE)].map((n) => `!!${row(n)}`).join(" && ")), "사이드바의 세션 줄", 60_000),
  };
  return bench;
}

/** 종류별 결과 중 가장 느린 것을 값으로 삼는다. */
export function worst(detail) {
  const [name, top] = Object.entries(detail).sort((a, b) => b[1].value - a[1].value)[0];
  return { ...top, detail: { 가장느린것: name, ...detail } };
}
