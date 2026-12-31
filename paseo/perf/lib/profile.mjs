// CPU 프로파일을 플러그인 몫과 나머지로 나눈다.
// 앱은 플러그인 번들을 `paseo-plugin://<서버>/<플러그인 id>/index.client.js` 라는 출처로 실행하므로, 표본의 호출 스택에 이 출처가 있으면
// 그 플러그인이 시킨 일이다(플러그인이 부른 본체·React·브라우저 함수의 시간도 포함).
const PLUGIN = /^paseo-plugin:\/\/[^/]+\/([^/]+)\//;
const NOT_JS = new Set(["(idle)", "(program)", "(root)"]);

/** 표본마다 { t, ms, plugin, frame, sync, busy }. t 는 performance.now 가 아닌 프로파일 시계(ms)이고, sync 는 시계 맞춤 함수 안이라는 뜻이다. */
export function samplesOf(profile) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const memo = new Map();
  const info = (id) => {
    if (memo.has(id)) return memo.get(id);
    const n = nodes.get(id);
    const own = PLUGIN.exec(n.callFrame.url)?.[1] ?? null;
    const up = parent.has(id) ? info(parent.get(id)) : { plugin: null, frame: null, sync: false };
    const name = n.callFrame.functionName || "(anonymous)";
    const out = { plugin: own ?? up.plugin, frame: own ? `${name}:${n.callFrame.lineNumber + 1}:${n.callFrame.columnNumber}` : up.frame, name, sync: up.sync || name === "__perfSync" };
    memo.set(id, out);
    return out;
  };
  let t = profile.startTime;
  return profile.samples.map((id, i) => {
    t += profile.timeDeltas[i];
    const ms = Math.max(0, (profile.timeDeltas[i + 1] ?? 0) / 1000);
    const { plugin, frame, name, sync } = info(id);
    return { t: t / 1000, ms, plugin, frame, sync, busy: !NOT_JS.has(name) };
  });
}

/** [from, to) 구간의 { js, plugin, byPlugin, top }. 시각은 CDP 단조 시계(ms). */
export function sum(samples, from = -Infinity, to = Infinity) {
  const out = { js: 0, plugin: 0, byPlugin: {}, top: {} };
  for (const s of samples) {
    if (s.t < from || s.t >= to || !s.busy) continue;
    out.js += s.ms;
    if (!s.plugin) continue;
    out.plugin += s.ms;
    out.byPlugin[s.plugin] = (out.byPlugin[s.plugin] ?? 0) + s.ms;
    const key = `${s.plugin} ${s.frame}`;
    out.top[key] = (out.top[key] ?? 0) + s.ms;
  }
  return out;
}

export const topFrames = (top, n = 8) => Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, n).map(([frame, ms]) => ({ frame, ms: +ms.toFixed(1) }));

export async function profiled(page, run, interval = 200) {
  await page.send("Profiler.enable");
  await page.send("Profiler.setSamplingInterval", { interval });
  await page.send("Profiler.start");
  let result;
  let profile;
  try {
    result = await run();
  } finally {
    profile = (await page.send("Profiler.stop")).profile;
    await page.send("Profiler.disable");
  }
  return { result, profile, samples: samplesOf(profile) };
}
