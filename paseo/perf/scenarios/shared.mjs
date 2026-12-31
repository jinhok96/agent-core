// 플러그인이 없어도 똑같이 할 수 있는 장면. 플러그인 있는 화면과 없는 화면에서 한 번씩 재서 그 차이를 플러그인 몫으로 삼는다.
import { LIVE } from "../fixture/seed.mjs";
import { visible } from "../lib/bench.mjs";
import { sleep, until } from "../lib/daemon.mjs";
import { topFrames } from "../lib/profile.mjs";
import { p95, quantile, round } from "../lib/stats.mjs";

export const INPUT = visible("[data-composer-input]");
// 긴 대화(top-11)는 본체 몫이 커서 뺀다. kid-9~11 은 내장 사이드바가 접어 두어 뺀다.
const CLICKED = LIVE.filter((n) => !["top-0", "top-11", "kid-9", "kid-10", "kid-11"].includes(n));

/** 이 장면들에서 나오는 지표. */
export const SHARED = { A: ["a.click.first", "a.click.again", "a.change.js", "a.long"], C: ["c.type.js", "c.stream", "c.long"] };

/** 세션 줄을 차례로 세 바퀴 누른다. 첫 바퀴는 처음 여는 세션(먼저 열어 둔 top-2 는 뺀다), 나머지는 이미 연 세션이다. */
async function click(bench) {
  const { result, sum, long, style } = await bench.record(async () => {
    const list = [];
    for (const name of Array(bench.times(3, 2)).fill(CLICKED).flat()) {
      list.push(await bench.holdSession(name));
      await sleep(350);
    }
    return list;
  });
  const all = result.map(({ from, to }) => ({ ms: to - from, ...sum(from, to) }));
  return { long, style, first: all.slice(0, CLICKED.length).filter((_, i) => CLICKED[i] !== "top-2"), again: all.slice(CLICKED.length) };
}

/** 상태 변화 40건. */
async function change(bench) {
  const { result, sum, all, long, style } = await bench.record(() => bench.changes(Array.from({ length: bench.times(20, 8) }, (_, i) => ["kid-3", "kid-7", "top-5", "top-7"][i % 4])));
  return { long, style, list: result.map(({ from, to }) => sum(from, to)), top: topFrames(all().top) };
}

/** 글자 120개를 50ms 간격(빠른 타자)으로 넣고, 글자마다 다음 글자 전까지의 JS 를 센다. */
async function type(bench) {
  const { page } = bench;
  await page.click(INPUT);
  const { result, sum, all, long, style } = await bench.record(async () => {
    const at = [];
    for (let i = 0; i < 121; i++) {
      const ch = "perf typing "[i % 12];
      await page.key(ch, ch === " " ? "Space" : `Key${ch.toUpperCase()}`, ch === " " ? 32 : ch.toUpperCase().charCodeAt(0), 0, ch);
      at.push(await page.eval("__perf.keyAt"));
      await sleep(50);
    }
    return at;
  });
  const typed = await page.eval(`(${INPUT}).value.length`);
  if (typed < 120) throw new Error(`작성창에 글자가 ${typed}개만 들어갔습니다`);
  await page.eval(`(${INPUT}).select()`);
  await page.key("Backspace", "Backspace", 8);
  return { long, style, list: result.slice(0, -1).map((from, i) => sum(from, result[i + 1])), top: topFrames(all().top, 5) };
}

/** 50ms 마다 글이 늘어나는 답변 15초(빠른 측정은 6초). 앞뒤 0.5초는 뺀다. */
async function stream(bench) {
  const { page } = bench;
  const total = bench.times(15_000, 6000);
  const written = () => page.eval("document.body.innerText.length");
  const { result, sum, long, style } = await bench.record(async () => {
    const length = await written();
    const from = await page.eval("performance.now()");
    await bench.prompt("top-2", { do: "stream", ms: total, intervalMs: 50 });
    await until(() => page.eval(`performance.now() - ${from} > ${total - 100}`), "스트리밍", 30_000, 200);
    const grown = (await written()) - length;
    if (grown < total / 15) throw new Error(`스트리밍 답변이 화면에 ${grown}자만 늘었습니다`);
    return from;
  });
  await sleep(1000);
  return { long, style, ms: total - 1000, flow: sum(result + 500, result + total - 500) };
}

/** 그 영역의 장면을 모두 돌린다. 세션을 많이 열어 둘수록 다른 장면도 느려지므로 세션 열기는 맨 뒤에 둔다. */
export async function sharedScenes(bench, area) {
  await bench.openSession("top-2");
  await sleep(1500);
  const out = {};
  const scenes = area === "A" ? [["change", change, "a.change.js", "a.long"], ["click", click, "a.click.first", "a.click.again", "a.long"]] : [["type", type, "c.type.js", "c.long"], ["stream", stream, "c.stream", "c.long"]];
  for (const [name, run, ...ids] of scenes) if (bench.want(...ids)) out[name] = await run(bench);
  return out;
}

/** 장면 동안 스타일 다시 계산에 든 시간. 플러그인이 있을 때 크게 늘면 전역 CSS(:has 등)를 본다. */
export const styles = (on, off) => ({ "스타일 계산(장면 전체)": { "플러그인 있음": on.style, "플러그인 없음": off.style } });

/** p95(있음) − p95(없음). 음수는 0 으로 본다. detail 에 양쪽 값과 호출 스택으로 잡힌 플러그인 JS 를 남긴다. */
export function gap(on, off, key, detail = {}) {
  const pick = (list) => list.map((x) => x[key]);
  const at = (q) => Math.max(0, quantile(pick(on), q) - quantile(pick(off), q));
  return { value: round(at(0.95), 2), p50: round(at(0.5), 2), n: on.length, detail: { "플러그인 있음": p95(pick(on)), "플러그인 없음": p95(pick(off)), "스택으로 잡힌 플러그인 JS": p95(on.map((x) => x.plugin)), ...detail } };
}
