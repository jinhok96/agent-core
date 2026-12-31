// 평일에만 막으므로 기대값을 오늘 요일로 정한다(주말에 돌리면 모두 통과가 기대값).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hook, tempHome } from './helper.mjs';

const weekday = ![0, 6].includes(new Date().getDay());
const RESET = new Date(Date.now() + 2 * 864e5).toISOString();
function home(usage) {
  const h = tempHome();
  mkdirSync(`${h}/.claude/state`, { recursive: true });
  if (usage) writeFileSync(`${h}/.claude/state/claude-usage.json`, JSON.stringify(usage));
  return h;
}
const reason = (pct) =>
  `평일 주간 사용량 한도(98%)에 닿았습니다(현재 ${pct}%, 초기화 ${new Date(RESET).toLocaleString('ko-KR')}). 남은 사용량은 주말 루틴 몫입니다.`;

test('98% 이상이면 PreToolUse 는 턴을 멈춘다', () => {
  const r = hook('pre-tool-use', { tool_name: 'Read', tool_input: {} }, { home: home({ weeklyPct: 98.5, resetsAt: RESET }) });
  assert.deepEqual(r.json, weekday ? { continue: false, stopReason: reason(98.5) } : null);
});
test('98% 이상이면 UserPromptSubmit 은 프롬프트를 막고 안내를 내지 않는다', () => {
  const r = hook('user-prompt-submit', { prompt: 'x' }, { home: home({ weeklyPct: 99, resetsAt: RESET }) });
  if (weekday) assert.deepEqual(r.json, { decision: 'block', reason: reason(99) });
  else assert.match(r.stdout, /^답변·생각 요약/);
});
test('Paseo 세션이면 멈춘 기록을 남기고, session-keeper 핑은 남기지 않는다', { skip: !weekday }, () => {
  const h = home({ weeklyPct: 99, resetsAt: RESET });
  hook('user-prompt-submit', { prompt: '[session-keeper] 캐시 유지용' }, { home: h, env: { PASEO_AGENT_ID: 'ag' } });
  assert.equal(existsSync(`${h}/.claude/state/budget-stops/ag.json`), false);
  hook('pre-tool-use', { tool_name: 'Bash', tool_input: { command: 'ls' } }, { home: h, env: { PASEO_AGENT_ID: 'ag' } });
  const rec = JSON.parse(readFileSync(`${h}/.claude/state/budget-stops/ag.json`, 'utf8'));
  const sat = new Date();
  sat.setDate(sat.getDate() + (6 - sat.getDay()));
  sat.setHours(0, 0, 0, 0);
  assert.equal(rec.error, reason(99));
  assert.equal(rec.until, new Date(Math.min(sat.getTime(), Date.parse(RESET))).toISOString());
  assert.ok(Math.abs(Date.parse(rec.stoppedAt) - Date.now()) < 60e3);
});
test('98% 미만·초기화 지남·파일 없음은 통과', () => {
  const pass = (h) => assert.equal(hook('pre-tool-use', { tool_name: 'Read', tool_input: {} }, { home: h }).json, null);
  pass(home({ weeklyPct: 97.9, resetsAt: RESET }));
  pass(home({ weeklyPct: 99, resetsAt: '2020-01-01T00:00:00.000Z' }));
  pass(home(null));
});
test('초기화 시각이 없으면 안내에서 뺀다', { skip: !weekday }, () =>
  assert.equal(
    hook('pre-tool-use', { tool_name: 'Read', tool_input: {} }, { home: home({ weeklyPct: 100 }) }).json.stopReason,
    '평일 주간 사용량 한도(98%)에 닿았습니다(현재 100%). 남은 사용량은 주말 루틴 몫입니다.',
  ));
