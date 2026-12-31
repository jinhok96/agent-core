// B 세션 수명·자동화.
import { agentId, LIVE } from "../fixture/seed.mjs";
import { pluginPid, sleep } from "../lib/daemon.mjs";
import { usage } from "../lib/proc.mjs";
import { round } from "../lib/stats.mjs";
import { areaOf } from "../metrics.mjs";

const D = "dispatch-board";
const LIST = [[D, "sessions.archived-ids"], [D, "sessions.pending"], [D, "schedules.list", { runs: 20, liveOnly: true }]];

export default async function run(bench) {
  const out = {};
  if (bench.want("b.rpc")) out["b.rpc"] = await bench.rpc(LIST);
  if (bench.want("b.change.dup")) out["b.change.dup"] = await bench.changeCalls((call) => areaOf(call) === "B");
  if (bench.want("b.idle")) out["b.idle"] = bench.idleResult(await bench.idle(), [D, "session-keeper"], ["session-keeper"]);
  if (bench.want("b.reload")) out["b.reload"] = await bench.reload(LIST);
  if (bench.want("b.memory")) out["b.memory"] = await soak(bench);
  return out;
}

/**
 * 3시간 가동을 흉내 낸 메모리. 프로세스를 새로 띄운 뒤, 실사용 3시간치(2026-12-22~24 데몬 로그)에 맞춘 일을 몰아 시킨다:
 * 세션 턴 240번(상태 변화 480건)과 화면이 부르는 RPC 1,500번. 프로세스가 뜬 뒤 35초가 지났고 일이 끝난 지 10초도 지난 때 잰다.
 * V8 의 쉬는 중 수거(Memory reducer)가 뜬 뒤 30.2초에 돌아, 그 전에 재면 수거 여부에 따라 값이 두 배로 갈린다.
 */
async function soak(bench) {
  const { client } = bench;
  const pid = await pluginPid(client, D);
  bench.pids[D] = pid;
  await sleep(3000);
  const start = usage([pid])[pid];
  const names = LIVE.filter((n) => n.startsWith("top-"));
  const calls = [["sessions.archived-ids"], ["sessions.pending"], ["schedules.list", { runs: 20, liveOnly: true }], ["projects.list"], ["plans.list"], ["board.get"]];
  let peak = 0;
  for (let turn = 0; turn < bench.times(20, 6); turn++) {
    await Promise.all(names.map((name) => client.send(agentId(name), 'perf:{"do":"hold","ms":300}')));
    for (let i = 0; i < 75; i++) await client.rpc(D, ...calls[i % calls.length]);
    await sleep(300);
    peak = Math.max(peak, usage([pid])[pid].rssMB);
  }
  await sleep(Math.max(10_000, 35_000 - usage([pid])[pid].ageMs));
  const end = usage([pid])[pid];
  return { value: round(end.footprintMB), detail: { "막 띄운 뒤 footprint": round(start.footprintMB), "막 띄운 뒤 RSS(참고)": round(start.rssMB), "몰아 하는 동안 최대 RSS(참고)": round(peak), "끝 RSS(참고)": round(end.rssMB), "잰 때(뜬 뒤 초)": round(end.ageMs / 1000) } };
}
