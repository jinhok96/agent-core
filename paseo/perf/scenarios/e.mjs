// E 브라우저·미리보기.
import { DESIGNS, LIVE, workspaceId } from "../fixture/seed.mjs";
import { visible } from "../lib/bench.mjs";
import { sleep, until } from "../lib/daemon.mjs";
import { p95 } from "../lib/stats.mjs";

const TAB = visible('[data-testid^="workspace-tab-plugin_key"][data-testid*="ab-browser"]');
// 숨겨 둔 webview 도 크기를 그대로 가지므로, 화면에 내놓은 것(inert 가 아닌 것)만 고른다.
const WEBVIEW = `[...document.querySelectorAll("webview")].find((e) => !e.closest("[inert]"))`;

export default async function run(bench) {
  const { page } = bench;
  const out = {};
  const open = async (first = false) => {
    await page.click(visible("[data-testid=workspace-new-tab-button]"));
    const item = visible('[data-testid="workspace-new-tab-menu-plugin:ab-browser:browser"]');
    await until(() => page.eval(`!!${item}`), "새 탭 메뉴", 5_000, 50);
    await sleep(150);
    // 플러그인이 띄우는 빈 첫 화면까지다. 주소를 열지 않으므로 페이지 로드가 들지 않는다.
    // 한 번 연 워크스페이스는 webview 를 숨겨 두었다 다시 쓰므로 첫 열기에만 새로 뜬다.
    return bench.act(() => page.click(item), first ? `__perf.domReady > __perf.clickAt && ${WEBVIEW}` : WEBVIEW);
  };

  // 워크스페이스마다 처음 여는 브라우저 탭.
  let opens;
  if (bench.want("e.browser.open", "e.long", "e.idle")) {
    const names = LIVE.filter((n) => n !== "top-11").slice(0, bench.times(20, 6));
    opens = await bench.record(async () => {
      const list = [];
      for (const name of names) {
        await bench.openSession(name);
        await sleep(500);
        list.push(await open(true));
        await sleep(400);
      }
      return list;
    });
    out["e.browser.open"] = p95(opens.result.map((o) => o.to - o.from), { "그중 플러그인 JS": p95(opens.result.map((o) => opens.sum(o.from, o.to).plugin)) });
  }

  if (bench.want("e.html")) {
    out["e.html"] = await bench.rpc(DESIGNS.map((path, i) => ["dispatch-board", "html-file.read", { path }, `시안 ${i}`]), bench.times(15, 6));
    // 시안 카드처럼 셋을 한꺼번에 읽을 때(참고).
    const together = [];
    for (let i = 0; i < bench.times(10, 3); i++) {
      const at = performance.now();
      await Promise.all(DESIGNS.map((path) => bench.client.rpc("dispatch-board", "html-file.read", { path })));
      together.push(performance.now() - at);
      await sleep(50);
    }
    out["e.html"].detail["셋을 한꺼번에(참고)"] = p95(together);
  }
  const others = [["ab-browser", "ab-browser.native", { workspaceId: workspaceId("top-2") }], ["file-preview", "file-preview.url", { path: DESIGNS[0] }]];
  if (bench.want("e.rpc")) out["e.rpc"] = await bench.rpc(others, bench.times(30, 15));

  if (bench.want("e.idle")) {
    // 브라우저 탭을 띄워 둔 채로 잰다(연 직후에는 자리를 맞추느라 1초쯤 돈다).
    await sleep(5000);
    out["e.idle"] = bench.idleResult(await bench.quiet(), ["ab-browser", "file-preview"], ["ab-browser", "file-preview"]);
  }

  if (bench.want("e.leak")) {
    await bench.openSession("top-11");
    await sleep(1500);
    out["e.leak"] = await bench.leak(async () => {
      await open();
      await sleep(100);
      await page.click(`(${TAB})?.parentElement.querySelector('[data-testid^="workspace-plugin-close"]') ?? ${visible('[data-testid^="workspace-plugin-close"]')}`);
      await until(() => page.eval(`!${TAB}`), "브라우저 탭 닫힘", 5_000, 50);
      await sleep(100);
    });
  }
  if (bench.want("e.reload")) out["e.reload"] = await bench.reload([["dispatch-board", "html-file.read", { path: DESIGNS[0] }], ...others]);
  if (bench.want("e.long")) out["e.long"] = bench.longResult({ own: { "브라우저 탭 열기": [opens.long, opens.result] } });
  return out;
}
