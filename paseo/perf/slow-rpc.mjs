#!/usr/bin/env node
// 살아 있는 데몬 로그(~/.paseo/*daemon.log)의 느린 요청(ws_slow_request, 500ms 이상)이 왜 느렸는지 나눈다. 읽기만 하며 메서드 이름과 시간만 낸다.
//   멈춤: 그 요청이 끝난 30초 창에 데몬 이벤트 루프가 250ms 이상 멈춘 적이 있다(시스템 멈춤, 큰 동기 작업).
//   몰림: 멈춤은 없었지만 앞뒤 2초에 느린 요청이 5건 이상 함께 끝났다(대기열).
//   혼자: 둘 다 아니다. 그 요청의 처리 시간이나 그것이 기다린 바깥 작업(git·데몬 조회)이 느린 것이다.
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { quantile } from "./lib/stats.mjs";

const dir = join(homedir(), ".paseo");
const slow = [];
const windows = [];
for (const name of readdirSync(dir).filter((f) => f.endsWith("daemon.log")))
  for (const line of readFileSync(join(dir, name), "utf8").split("\n")) {
    const list = line.includes("ws_slow_request") ? slow : line.includes("ws_runtime_metrics") ? windows : null;
    if (!list) continue;
    try {
      list.push(JSON.parse(line));
    } catch {} // 회전 중 잘린 줄
  }
slow.sort((a, b) => a.time - b.time);
windows.sort((a, b) => a.time - b.time);

const reason = (r) => {
  const window = windows.find((w) => w.time >= r.time && w.time - r.time < 40_000);
  if ((window?.eventLoopDelay?.maxMs ?? 0) >= 250) return "멈춤";
  return slow.filter((o) => Math.abs(o.time - r.time) <= 2000).length >= 5 ? "몰림" : "혼자";
};
const groups = new Map();
for (const r of slow) {
  const key = r.pluginMethod ?? r.method ?? r.requestType;
  const g = groups.get(key) ?? groups.set(key, { ms: [], 멈춤: 0, 몰림: 0, 혼자: [] }).get(key);
  g.ms.push(r.durationMs);
  const why = reason(r);
  if (why === "혼자") g.혼자.push(r.durationMs);
  else g[why]++;
}
const day = (t) => new Date(t).toLocaleString("sv").slice(0, 16);
if (slow.length) console.log(`${day(slow[0].time)} ~ ${day(slow.at(-1).time)}, 느린 요청 ${slow.length}건\n`);
console.log("| 요청 | 건수 | p50 | p95 | 멈춤 | 몰림 | 혼자 | 혼자 p50 |\n| --- | --- | --- | --- | --- | --- | --- | --- |");
const s = (ms) => (ms === null ? "—" : `${(ms / 1000).toFixed(1)}초`);
for (const [key, g] of [...groups].sort((a, b) => b[1].ms.length - a[1].ms.length).slice(0, 25))
  console.log(`| ${key} | ${g.ms.length} | ${s(quantile(g.ms, 0.5))} | ${s(quantile(g.ms, 0.95))} | ${g.멈춤} | ${g.몰림} | ${g.혼자.length} | ${s(quantile(g.혼자, 0.5))} |`);
