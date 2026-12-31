import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hook } from './helper.mjs';

const dir = mkdtempSync(join(tmpdir(), 'autofix-guard-'));
let n = 0;
const prompt = (text) => ({ type: 'user', message: { role: 'user', content: text } });
const use = (id, name, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, content, is_error = false) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } });
const said = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const run = (msgs, { env = { PASEO_AGENT_ID: 'a' }, extra = {} } = {}) => {
  const p = join(dir, `t${n++}.jsonl`);
  writeFileSync(p, msgs.map((m) => JSON.stringify(m)).join('\n') + '\n');
  return hook('stop', { transcript_path: p, last_assistant_message: '열었습니다.', ...extra }, { env }).json;
};
const pr = [use('b1', 'Bash', { command: 'gh pr create --title x' }), result('b1', 'https://github.com/o/r/pull/12')];

test('PR 을 열고 구독하지 않으면 막는다', () => assert.match(run([prompt('PR 열어 줘'), ...pr, said('열었습니다.')]).reason, /autofix-guard/));
test('구독했으면 통과', () =>
  assert.equal(run([prompt('PR 열어 줘'), ...pr, use('s1', 'mcp__paseo__subscribe_change_request', {}), result('s1', 'ok'), said('열었습니다.')]), null));
test('PR 생성이 실패했으면 통과', () =>
  assert.equal(run([prompt('x'), use('b1', 'Bash', { command: 'gh pr create' }), result('b1', 'error', true), said('실패')]), null));
test('지난 턴의 PR 은 보지 않는다', () => assert.equal(run([prompt('a'), ...pr, prompt('다른 일'), said('했습니다.')]), null));
test('Paseo 밖·재진입은 통과', () => {
  assert.equal(run([prompt('x'), ...pr, said('열었습니다.')], { env: {} }), null);
  assert.equal(run([prompt('x'), ...pr, said('열었습니다.')], { extra: { stop_hook_active: true } }), null);
});
