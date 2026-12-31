// C 채팅 안 기능.
import { PLAYGROUND, writeCardDesigns } from "../fixture/seed.mjs";
import { visible, worst } from "../lib/bench.mjs";
import { sleep, until } from "../lib/daemon.mjs";
import { topFrames } from "../lib/profile.mjs";
import { p95, round } from "../lib/stats.mjs";
import { gap, INPUT, styles } from "./shared.mjs";

const PILL = visible('[data-testid="plugin-composer-pill-dispatch-board-card-menu"]');
/** [종류, 프레임 수, 도구, 입력, 결과 이름]. fresh·same 은 처음 띄우는 시안과 다시 띄우는 시안의 경로다. */
const cardsOf = (fresh, same) => [
  ["ask-form", 1, "ask_form", { title: "시험 폼", html: '<label>이름<input name="name" value="가"></label><label>크기<input type="range" name="size" min="1" max="9"></label>' }],
  ["design-pick", 3, "design_pick", { question: "어느 쪽으로 할까요?", paths: fresh }, "처음 띄우는 시안"],
  ["design-pick", 3, "design_pick", { question: "어느 쪽으로 할까요?", paths: same }, "다시 띄우는 시안"],
  ["component-playground", 1, "component_playground", { title: "단추", entry: `${PLAYGROUND}/Button.tsx`, controls: [{ name: "label", type: "text", default: "저장" }] }],
];

export default async function run(bench) {
  const { page } = bench;
  const out = {};
  const { on, off } = bench.shared ?? {};
  if (bench.want("c.type.js")) out["c.type.js"] = gap(on.type.list, off.type.list, "js", { ...styles(on.type, off.type), "많이 쓴 곳(120자 합)": on.type.top });
  if (bench.want("c.stream")) {
    const share = ({ flow, ms }) => (flow.js / ms) * 100;
    out["c.stream"] = { value: round(Math.max(0, share(on.stream) - share(off.stream)), 2), detail: { "플러그인 있음 %": round(share(on.stream), 2), "플러그인 없음 %": round(share(off.stream), 2), "스택으로 잡힌 플러그인 JS %": round((on.stream.flow.plugin / on.stream.ms) * 100, 2), ...styles(on.stream, off.stream), "많이 쓴 곳": topFrames(on.stream.flow.top, 5) } };
  }

  // 카드: 행이 화면에 도착한 때부터 그 카드의 프레임이 모두 뜨고(스크립트·이미지 포함) 준비됨을 알린 뒤 그려질 때까지.
  const kinds = {};
  let cards;
  if (bench.want("c.card.first", "c.card.again", "c.card.other", "c.long", "c.leak")) {
    await bench.openSession("top-6");
    await sleep(1000);
    const show = async ([kind, frames, name, args]) => {
      const done = page.eval(`__perf.card(${JSON.stringify(kind)}, ${frames})`);
      await bench.prompt("top-6", { do: "tool", name, args });
      const at = await done;
      await sleep(300);
      return at;
    };
    const rounds = Array.from({ length: bench.times(12, 4) }, (_, i) => writeCardDesigns(`new-${i}`));
    const same = writeCardDesigns("same");
    // 종류마다 한 번씩 띄워 데운다(버림). 다시 띄우는 시안은 이때 처음 뜬다.
    for (const card of cardsOf(writeCardDesigns("warm"), same)) await show(card);
    cards = await bench.record(async () => {
      for (const fresh of rounds) for (const card of cardsOf(fresh, same)) (kinds[card[4] ?? card[0]] ??= []).push(await show(card));
    });
    const detail = Object.fromEntries(Object.entries(kinds).map(([kind, list]) => [kind, p95(list.map((c) => c.to - c.from), { "첫 프레임이 붙을 때까지": p95(list.map((c) => c.mounted - c.from)), "그중 플러그인 JS": p95(list.map((c) => cards.sum(c.from, c.to).plugin)) })]));
    const { "처음 띄우는 시안": first, "다시 띄우는 시안": again, ...others } = detail;
    out["c.card.first"] = first;
    out["c.card.again"] = again;
    out["c.card.other"] = worst(others);
  }

  if (bench.want("c.idle")) out["c.idle"] = bench.idleResult(await bench.idle(), [], ["composer-send"]);

  // 작성창 메뉴를 열고 닫고, 카드가 있는 세션을 떠났다 돌아온다.
  if (bench.want("c.leak")) out["c.leak"] = await bench.leak(async () => {
    await page.click(PILL);
    await until(() => page.eval(`!!${visible("[role=menuitem]")}`), "작성창 메뉴", 5_000, 50);
    await page.click(INPUT);
    await until(() => page.eval(`!${visible("[role=menuitem]")}`), "작성창 메뉴 닫힘", 5_000, 50);
    await bench.openSession("top-2");
    await sleep(150);
    await bench.openSession("top-6");
    await sleep(150);
  });
  if (bench.want("c.long")) out["c.long"] = bench.longResult({ shared: { 글자: [on.type.long, off.type.long], 스트리밍: [on.stream.long, off.stream.long] }, own: { 카드: [cards.long, Object.values(kinds).flat()] } });
  return out;
}
