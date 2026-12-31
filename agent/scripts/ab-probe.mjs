#!/usr/bin/env node
// 고친 뒤 같은 화면을 다시 확인할 때 쓰는 프로브. 페이지·뷰포트마다 열고 → 동작 → 화면이 조용해질 때까지 기다리고(ab-settle) → eval 한 값을 모아,
// 첫 실행은 전체를, 이후는 지난 실행과 달라진 값만 출력한다. Bash 한 번이 open·set viewport·sleep·eval 여러 번을 대신한다.
// 훅 ab-reopen(agent/hooks/src/before_tool.rs)이 고친 뒤 같은 URL 을 agent-browser 로 다시 열면 막고 이 스크립트로 보낸다.
//
// 쓰기: ~/.claude/scripts/ab-probe.mjs <프로브.json> [--full]
// 프로브 파일:
// {
//   "session": "f12",                       agent-browser 세션(없으면 파일 이름). 실행 뒤에도 닫지 않아 다음 실행이 빠르다.
//   "state": "/tmp/f12/auth.json",          세션이 아직 없을 때 불러올 로그인 상태(`agent-browser --session f12 state save <파일>` 로 저장)
//   "viewports": [[1440, 900], [390, 844]], 없으면 지금 크기 그대로
//   "settle": 10,                           페이지마다 화면 대기 상한 초(기본 10)
//   "eval": "check.js" 또는 "<JS 식>",      페이지마다 실행. JSON 으로 바꿀 수 있는 값을 돌려주는 식(Promise 도 됨). .js 파일이면 프로브 파일 기준 경로
//   "pages": [{ "name": "목록", "url": "http://localhost:3700/x",
//               "actions": [["click", "text=추가하기"], ["wait", "[role=dialog]"]],   agent-browser 명령 인자. @eN ref 는 실행마다 바뀌어 쓰지 않는다
//                                                                                    앞에 watch 를 붙이면(['watch','click','…']) 그동안 튀거나 깜빡인 것도 적는다
//               "eval": "..." }]                                                    페이지별 eval(없으면 위 eval)
// }
// 개발 화면(localhost)이면 어긋나 보이는 것(ab-look.mjs)도 함께 찾아, 첫 실행은 모두, 이후는 새로 생긴 것만 적는다. "odd": false 면 하지 않는다.
// 결과는 <프로브>.last.json 에 남는다. --full 은 바뀐 값 대신 전체를 출력한다.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { hasPageJs, oddLines, watched } from './ab-look.mjs';
import { agentBrowserPath, shellScript } from './host.mjs';

const [file, ...flags] = process.argv.slice(2);
if (!file) {
  console.error('쓰기: ab-probe.mjs <프로브.json> [--full]');
  process.exit(2);
}
const probe = JSON.parse(readFileSync(file, 'utf8'));
const session = probe.session ?? basename(file).replace(/\..*$/, '');
const lastFile = file.replace(/\.json$/, '') + '.last.json';
const started = Date.now();

// Paseo 세션의 AGENT_BROWSER_CONFIG 는 사용자 브라우저 탭(webview)에 붙는 설정이라, 프로브는 떼고 따로 헤드리스로 띄운다.
const AB = agentBrowserPath();
const env = { ...process.env };
delete env.AGENT_BROWSER_CONFIG;
const ab = (args, input) =>
  execFileSync(AB, ['--session', session, ...args], { encoding: 'utf8', input, env, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 1 << 26 })
    .split('\n')
    .filter((l) => !/^--- (END_)?AGENT_BROWSER_PAGE_CONTENT/.test(l))
    .join('\n')
    .trim();
const jsOf = (src) => (src.endsWith('.js') ? readFileSync(resolve(dirname(file), src), 'utf8') : src);
const errText = (e) => {
  const lines = (e.stderr?.toString() || e.message).trim().split('\n');
  return (lines.find((l) => /error/i.test(l)) ?? lines[0]).trim();
};

// 로그인 상태(--state)는 브라우저를 띄울 때만 먹으므로, 세션이 없으면 빈 페이지로 먼저 띄운다.
if (!execFileSync(AB, ['session', 'list'], { encoding: 'utf8' }).split('\n').some((l) => l.trim() === session)) {
  ab([...(probe.state ? ['--state', probe.state] : []), 'open', 'about:blank']);
}
const results = {};
const odds = {};
const motions = [];
for (const vp of probe.viewports ?? [null]) {
  // 크기를 먼저 정하고 연다. 연 뒤에 바꾸면 반응형 화면이 다시 그려지는 것까지 기다려야 한다.
  if (vp) ab(['set', 'viewport', String(vp[0]), String(vp[1])]);
  for (const page of probe.pages) {
    const key = page.name + (vp ? `@${vp[0]}x${vp[1]}` : '');
    try {
      ab(['open', page.url]);
      for (const action of page.actions ?? []) {
        if (action[0] !== 'watch') ab(action);
        else if (!hasPageJs()) ab(action.slice(1));
        else for (const line of watched(ab, action.slice(1)) ?? ['페이지가 새로 열려 지켜보지 못함']) motions.push(`${key} ${action.slice(1).join(' ')}: ${line}`);
      }
      execFileSync(...shellScript(`${homedir()}/.claude/scripts/ab-settle.sh`, [String(probe.settle ?? 10), '--session', session]), { stdio: 'ignore', env });
      const js = jsOf(page.eval ?? probe.eval);
      const out = ab(['eval', '--stdin'], `(async () => JSON.stringify(await (${js})))()`);
      results[key] = JSON.parse(JSON.parse(out));
      if (probe.odd !== false && hasPageJs() && /^https?:\/\/(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(page.url)) {
        try {
          odds[key] = oddLines(ab);
        } catch {}
      }
    } catch (e) {
      results[key] = { error: errText(e) };
    }
  }
}

const flat = (v, p, out) => {
  if (v && typeof v === 'object' && Object.keys(v).length) for (const [k, x] of Object.entries(v)) flat(x, p ? `${p}.${k}` : k, out);
  else out.set(p, JSON.stringify(v));
  return out;
};
const cut = (s) => (s === undefined ? '(없음)' : s.length > 160 ? s.slice(0, 157) + '…' : s);
const last = existsSync(lastFile) ? JSON.parse(readFileSync(lastFile, 'utf8')) : null;
writeFileSync(lastFile, JSON.stringify(results, null, 1));

const head = `ab-probe: 페이지 ${probe.pages.length}개 × 뷰포트 ${(probe.viewports ?? [null]).length}개, ${((Date.now() - started) / 1000).toFixed(1)}초`;
if (!last || flags.includes('--full')) {
  const all = JSON.stringify(results, null, 1);
  console.log(`${head}${last ? '' : ', 첫 실행'}\n${all.length > 8000 ? all.slice(0, 8000) + `\n… 잘림, 전체는 ${lastFile}` : all}`);
} else {
  const [a, b] = [flat(last, '', new Map()), flat(results, '', new Map())];
  const lines = [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).map((k) => `${k}: ${cut(a.get(k))} ⇒ ${cut(b.get(k))}`);
  console.log(`${head}, 바뀐 값 ${lines.length}개${lines.length ? '' : ' (변화 없음)'}`);
  if (lines.length) console.log(lines.slice(0, 80).join('\n') + (lines.length > 80 ? `\n… ${lines.length - 80}개 더, 전체는 ${lastFile}` : ''));
}

if (motions.length) console.log(`\n조작하는 동안:\n${motions.slice(0, 20).map((l) => `- ${l}`).join('\n')}`);
// 글이나 선택자 가운데 하나라도 지난번에 있던 것이면 새것이 아니다.
const oddFile = file.replace(/\.json$/, '') + '.odd.json';
const oddLast = existsSync(oddFile) ? JSON.parse(readFileSync(oddFile, 'utf8')) : null;
const marks = (line) => [line.slice(0, line.indexOf(': ')) + line.slice(line.lastIndexOf(' · ')), line.slice(0, line.lastIndexOf(' · '))];
const fresh = Object.entries(odds).flatMap(([key, lines]) => {
  const had = new Set((oddLast?.[key] ?? []).flatMap(marks));
  return lines.filter((l) => !marks(l).some((m) => had.has(m))).map((l) => `- ${key} ${l}`);
});
if (Object.keys(odds).length) writeFileSync(oddFile, JSON.stringify({ ...oddLast, ...odds }, null, 1));
if (fresh.length) console.log(`\n${oddLast ? '새로 어긋나 보이는 것' : '어긋나 보이는 것'}(일부러 그렇게 둔 것이면 두고, 이번 일과 관련된 것은 고칩니다):\n${fresh.slice(0, 15).join('\n')}${fresh.length > 15 ? `\n… ${fresh.length - 15}개 더, 전체는 ${oddFile}` : ''}`);
