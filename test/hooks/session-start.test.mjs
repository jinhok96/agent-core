// session-start: 세션 종류에 맞는 정책을 넣는다. check-config 는 설치할 때 설정을 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { BIN, configure, hook, tempHome } from './helper.mjs';

const start = (session_id, { home = tempHome(), env = {} } = {}) => hook('session-start', { session_id, source: 'startup' }, { home, env }).stdout;

test('작업 세션 정책을 넣고, Paseo 세션이면 도구 안내를 덧붙인다', () => {
  assert.match(start('w'), /^WORK SESSION POLICY/);
  assert.doesNotMatch(start('w'), /PASEO 환경/);
  assert.match(start('w', { env: { PASEO_AGENT_ID: 'a' } }), /^WORK SESSION POLICY[\s\S]*\n\nPASEO 환경/);
});
test('분배 표식이 있으면 분배 세션 정책을 넣는다', () => {
  const home = tempHome();
  mkdirSync(`${home}/.claude/state/dispatch`, { recursive: true });
  writeFileSync(`${home}/.claude/state/dispatch/d`, '');
  assert.match(start('d', { home }), /^DISPATCH SESSION POLICY/);
  assert.match(start('w', { home }), /^WORK SESSION POLICY/);
});
test('이름 자리에 채우지 못한 것이 남지 않는다', () => assert.doesNotMatch(start('w'), /\{(dir|doc|ask)\}/));
test('설정이 틀리면 check-config 가 실패하고 세션 시작에 한 번 기록한다', () => {
  const check = (home) => spawnSync(BIN, ['check-config'], { env: { HOME: home }, encoding: 'utf8' });
  assert.equal(check(tempHome()).status, 0);
  assert.equal(check(configure(tempHome())).status, 0);
  for (const bad of [{ typo: [] }, { hints: [{ name: 'x' }] }, { worktreeLabels: [{ repos: '(', label: 'a', reason: 'b' }] }])
    assert.equal(check(configure(tempHome(), bad)).status, 1, JSON.stringify(bad));
  const home = configure(tempHome(), { typo: [] });
  const log = `${home}/.claude/state/hook-failures.jsonl`;
  hook('pre-tool-use', { tool_name: 'Bash', tool_input: { command: 'ls' } }, { home });
  assert.equal(existsSync(log), false);
  assert.match(start('w', { home }), /^WORK SESSION POLICY/);
  assert.match(readFileSync(log, 'utf8'), /typo/);
});
