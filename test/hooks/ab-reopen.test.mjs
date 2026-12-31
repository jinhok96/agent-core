import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hook, denyReason, tempHome } from './helper.mjs';

const call = (home, tool_name, tool_input, extra = {}) =>
  denyReason(hook('pre-tool-use', { session_id: 's1', tool_name, tool_input, cwd: '/tmp', ...extra }, { home }));
const open = (home, url, extra) => call(home, 'Bash', { command: `agent-browser --session a open "${url}" >/dev/null` }, extra);
const edit = (home, extra) => call(home, 'Edit', { file_path: '/tmp/x.ts', old_string: 'a', new_string: 'b' }, extra);

test('고친 뒤 같은 URL 을 다시 열면 막는다', () => {
  const h = tempHome();
  assert.equal(open(h, 'http://localhost:3700/a'), null);
  assert.equal(open(h, 'http://localhost:3700/a/'), null, '고치기 전 다시 열기는 통과');
  edit(h);
  assert.match(open(h, 'http://localhost:3700/a'), /ab-probe\.mjs/);
  assert.equal(open(h, 'http://localhost:3700/b'), null, '처음 여는 URL 은 통과');
});

test('AB_PROBE_SKIP=1 은 통과하고 기록한다', () => {
  const h = tempHome();
  open(h, 'http://localhost:3700/a');
  edit(h);
  assert.equal(call(h, 'Bash', { command: 'AB_PROBE_SKIP=1 agent-browser open http://localhost:3700/a' }), null);
  assert.match(readFileSync(`${h}/.claude/state/ab-reopen.jsonl`, 'utf8'), /"action":"skip"/);
  assert.equal(open(h, 'http://localhost:3700/a'), null, '통과한 뒤에는 다시 고치기 전까지 통과');
});

test('AB_PROBE_SKIP=1 이 명령 중간이나 export 에 있어도 통과', () => {
  const h = tempHome();
  open(h, 'http://localhost:3700/a');
  edit(h);
  assert.equal(call(h, 'Bash', { command: 'cd /tmp; AB_PROBE_SKIP=1 agent-browser open http://localhost:3700/a' }), null);
  edit(h);
  assert.equal(call(h, 'Bash', { command: 'export AB_PROBE_SKIP=1; agent-browser open http://localhost:3700/a' }), null);
});

test('로그인 화면은 다시 열어도 통과', () => {
  const h = tempHome();
  open(h, 'http://localhost:3001/login/email');
  edit(h);
  assert.equal(open(h, 'http://localhost:3001/login/email'), null);
});

test('서브에이전트는 보지 않는다', () => {
  const h = tempHome();
  open(h, 'http://localhost:3700/a', { agent_id: 'x' });
  edit(h, { agent_id: 'x' });
  assert.equal(open(h, 'http://localhost:3700/a', { agent_id: 'x' }), null);
});

test('브라우저를 열기 전 고침은 세지 않는다', () => {
  const h = tempHome();
  edit(h);
  assert.equal(open(h, 'http://localhost:3700/a'), null);
  assert.equal(open(h, 'http://localhost:3700/a'), null);
});
