#!/usr/bin/env node
// 표준 시나리오 측정. 쓰는 법은 paseo/perf/README.md.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { seed } from "./fixture/seed.mjs";
import { createBench } from "./lib/bench.mjs";
import { allowPlugins, startBrowser, stopBrowser } from "./lib/browser.mjs";
import { CACHE, copyPlugins, paseoVersion, PERF, pluginPid, PLUGINS, REPO, sleep, startDaemon, stopDaemon } from "./lib/daemon.mjs";
import { round } from "./lib/stats.mjs";
import { METRICS } from "./metrics.mjs";
import { SHARED, sharedScenes } from "./scenarios/shared.mjs";

const AREAS = ["A", "B", "C", "E"];
const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: { area: { type: "string", default: AREAS.join() }, src: { type: "string", default: REPO }, runs: { type: "string", default: "1" }, throttle: { type: "string", default: "1" }, save: { type: "boolean", default: false }, quick: { type: "boolean", default: false }, only: { type: "string", default: "" }, detail: { type: "boolean", default: false } },
});

if (!process.env.PERF_LOCK_HELD) {
  // 측정은 기계에서 한 번에 하나만. 잠금을 쥔 채 자기를 다시 띄운다.
  process.exit(spawnSync(join(PERF, "lock.sh"), [process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: "inherit" }).status ?? 1);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => void cleanup().finally(() => process.exit(130)));

const BASELINE = join(PERF, "baseline.json");
const git = (...a) => spawnSync("git", ["-C", src, ...a], { encoding: "utf8" }).stdout.trim();
const src = resolve(args.src);
const count = Number(args.runs);
const throttle = Number(args.throttle);
if (!(Number.isInteger(count) && count > 0) || !(throttle >= 1)) throw new Error("--runs 는 1 이상의 정수, --throttle 은 1 이상의 수여야 합니다");
// 참고 값(.bare·.all)은 원래 지표와 함께 나온다.
const only = args.only ? args.only.split(",").map((id) => id.replace(/\.(bare|all)$/, "")) : [];
if (args.quick && args.save) throw new Error("빠른 측정은 기준값으로 적지 않습니다");
if (only.length && !args.quick) throw new Error("--only 는 --quick 과 함께 씁니다(정식 측정은 영역 단위로 돌립니다)");
const unknown = only.filter((id) => !METRICS.some((m) => m.id === id));
if (unknown.length) throw new Error(`없는 지표: ${unknown.join(", ")} (쓸 수 있는 값: ${METRICS.map((m) => m.id).join(", ")})`);
const areas = only.length ? AREAS.filter((area) => only.some((id) => METRICS.find((m) => m.id === id).area === area)) : args.area.toUpperCase().split(",");
const bad = areas.filter((a) => !AREAS.includes(a));
if (bad.length) throw new Error(`없는 영역: ${bad.join(", ")} (쓸 수 있는 값: ${AREAS.join(", ")})`);
/** 빠른 측정의 두 가지 손잡이. 정식 측정이면 want 는 늘 참이고 times 는 늘 full 이라 아무것도 바뀌지 않는다. */
const pace = { want: (...ids) => !only.length || ids.some((id) => only.some((o) => id === o || id.startsWith(`${o}.`))), times: (full, quick) => (args.quick ? quick : full) };
if (args.save && throttle > 1) throw new Error("--throttle 로 잰 값은 기준값으로 적지 않습니다");

async function cleanup() {
  await stopBrowser();
  await stopDaemon();
}

const probe = `${readFileSync(join(PERF, "lib/page-probe.js"), "utf8")}\nif (window.__perf) __perf.track = true;`;

/** 플러그인이 하나도 없는 앱에서 잰 같은 장면. 이 값을 뺀 나머지가 플러그인 몫이다. */
async function measureBare(area) {
  await seed();
  try {
    const client = await startDaemon([]);
    const page = await startBrowser({ preload: probe });
    if (throttle > 1) await page.send("Emulation.setCPUThrottlingRate", { rate: throttle });
    const bench = createBench({ client, page, pids: {}, bare: true, pace });
    await bench.waitRows();
    await sleep(pace.times(10_000, 3000));
    const out = await sharedScenes(bench, area);
    await client.close();
    return out;
  } finally {
    await cleanup();
  }
}

/** 영역마다 앱을 새로 띄운다. 앞 영역이 열어 둔 세션이 값에 섞이지 않아, 한 영역만 재도 기준값과 같은 조건이 된다. */
async function measure(area) {
  const at = Date.now();
  const compare = !!SHARED[area] && pace.want(...SHARED[area]);
  const off = compare ? await measureBare(area) : {};
  await seed();
  copyPlugins(src);
  try {
    const client = await startDaemon(PLUGINS);
    // composer-send 는 서버가 없어 프로세스도 없다.
    const pids = {};
    if (pace.want("b.idle", "e.idle")) for (const id of PLUGINS.filter((p) => p !== "composer-send")) pids[id] = await pluginPid(client, id);
    const page = await startBrowser({ preload: probe, storage: { "sidebar.view": "dispatch-board/dispatch" } });
    await allowPlugins(page, 4);
    if (throttle > 1) await page.send("Emulation.setCPUThrottlingRate", { rate: throttle });
    const bench = createBench({ client, page, pids, pace });
    await bench.waitRows();
    // E 는 브라우저 탭을 띄운 채로 따로 잰다.
    if (area !== "E" && pace.want(`${area.toLowerCase()}.idle`)) await bench.idle();
    if (compare) bench.shared = { on: await sharedScenes(bench, area), off };
    const out = await (await import(`./scenarios/${area.toLowerCase()}.mjs`)).default(bench);
    console.error(`${area} 영역 ${Math.round((Date.now() - at) / 1000)}초`);
    await client.close();
    return out;
  } finally {
    await cleanup();
  }
}

/** 두 번 이상 재면 값은 평균(개수로 세는 지표는 큰 쪽), spread 는 (최대-최소)/평균 %, p50 은 회차별 값. */
function merge(runs) {
  const out = {};
  for (const { id, unit } of METRICS) {
    const values = runs.map((r) => r[id]).filter(Boolean);
    if (!values.length) continue;
    const list = values.map((v) => v.value);
    const mean = list.reduce((s, v) => s + v, 0) / list.length;
    out[id] = { value: ["건", "줄", "회", "개"].includes(unit) ? Math.max(...list) : round(mean, 3), runs: list, spread: list.length > 1 ? (mean ? round(((Math.max(...list) - Math.min(...list)) / mean) * 100) : 0) : null, n: values[0].n, ...(values[0].p50 === undefined ? {} : { p50: values.map((v) => v.p50) }), detail: values.at(-1).detail };
  }
  return out;
}

/** 이미 목표 안인 지표는 기준값보다 10% 넘게 나빠져도 실패다(지표마다 정한 흔들림 폭 안이면 봐준다). */
function judge(metric, value, base) {
  if (metric.target === null) return metric.note;
  if (value > metric.target) return "FAIL";
  if (base !== undefined && base <= metric.target && value > base * 1.1 && value - base > metric.noise) return "나빠짐";
  return "통과";
}

if (positionals[0] === "clean") {
  await cleanup();
  console.log("시험용 데몬과 화면을 껐습니다.");
  process.exit(0);
}

const started = loadavg()[0];
const runs = [];
for (let i = 0; i < count; i++) {
  if (count > 1) console.error(`${i + 1}번째 측정`);
  const out = {};
  for (const area of areas) Object.assign(out, await measure(area));
  runs.push(out);
}
const metrics = merge(runs);
const report = { at: new Date().toISOString(), src, commit: git("rev-parse", "--short", "HEAD"), dirty: git("status", "--porcelain", "--", ...PLUGINS.map((id) => `paseo/${id}`)) !== "", paseo: paseoVersion(), throttle, quick: args.quick, load: [round(started), round(loadavg()[0])], runs: runs.length, metrics };
mkdirSync(join(CACHE, "results"), { recursive: true });
const file = join(CACHE, "results", `${report.at.replace(/[:.]/g, "-")}-${areas.join("")}${args.quick ? "-quick" : ""}.json`);
writeFileSync(file, JSON.stringify(report, null, 1));

const saved = existsSync(BASELINE) && throttle === 1 ? JSON.parse(readFileSync(BASELINE, "utf8")) : { metrics: {} };
const show = (v, unit) => (v === undefined || v === null ? "—" : `${round(v, 2)}${unit}`);
const rows = METRICS.filter((m) => metrics[m.id] && pace.want(m.id)).map((m) => {
  const r = metrics[m.id];
  return [m.area, m.id, m.name, show(saved.metrics[m.id]?.value, m.unit), m.target === null ? "—" : `≤${m.target}${m.unit}`, show(r.value, m.unit), r.spread === null ? "" : `±${round(r.spread / 2)}%`, `${args.quick && m.target !== null ? "참고 " : ""}${judge(m, r.value, saved.metrics[m.id]?.value)}`];
});
const NOT_PROOF = "빠른 측정, 통과 근거 아님(반복을 줄여 방향만 봅니다. 통과 여부는 --quick 없이 그 영역을 잰 값으로 정합니다)";
if (args.quick) console.log(`${NOT_PROOF}\n`);
console.log(["", "영역", "지표", "내용", "기준값", "목표", "이번 값", "흔들림", "판정", ""].join(" | ").trim());
console.log(`|${" --- |".repeat(8)}`);
for (const r of rows) console.log(`| ${r.join(" | ")} |`);
if (args.detail) for (const m of METRICS.filter((x) => metrics[x.id]?.detail)) console.log(`\n${m.id}\n${JSON.stringify(metrics[m.id].detail, null, 1)}`);
console.log(`\n자세한 값: ${file}`);
if (report.load[0] > 8) console.log(`시작할 때 시스템 부하가 ${report.load[0]} 로 높았습니다. 값이 흔들렸을 수 있습니다.`);

if (args.save) {
  const { metrics: _all, src: _src, ...info } = report;
  const next = { ...saved, metrics: { ...saved.metrics } };
  for (const [id, r] of Object.entries(metrics)) next.metrics[id] = { ...r, from: info };
  writeFileSync(BASELINE, `${JSON.stringify(next, null, 1)}\n`);
  console.log(`기준값을 ${BASELINE} 에 적었습니다.`);
}
if (args.quick) {
  console.log(NOT_PROOF);
  process.exit(0);
}
process.exit(METRICS.some((m) => m.target !== null && metrics[m.id] && judge(m, metrics[m.id].value, saved.metrics[m.id]?.value) !== "통과") ? 1 : 0);
