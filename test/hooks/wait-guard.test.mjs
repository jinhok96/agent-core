import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hook, denyReason } from './helper.mjs';

const bash = (command) => denyReason(hook('pre-tool-use', { tool_name: 'Bash', tool_input: { command }, cwd: '/' }));

test('sleep 과 로컬 curl·lsof 대기는 거부', () => {
  assert.match(bash('sleep 5 && curl -s http://localhost:3000'), /wait-ready/);
  assert.ok(bash('for i in $(seq 30); do curl -s "http://127.0.0.1:4173" && break; sleep 1; done'));
  assert.ok(bash('until lsof -nP -iTCP:3000 -sTCP:LISTEN; do sleep 1; done'));
});
test('wait-ready·WAIT_OK·agent-browser·sleep 만은 통과', () => {
  assert.equal(bash('~/.claude/scripts/wait-ready.sh url http://localhost:3000'), null);
  assert.equal(bash('WAIT_OK=1 sleep 3 && curl localhost:3000'), null);
  assert.equal(bash('pkill -f vite; WAIT_OK=1 sleep 2; curl localhost:3000'), null);
  assert.equal(bash('agent-browser open http://localhost:3000 && sleep 2'), null);
  assert.equal(bash('sleep 30; gh run view 123'), null);
  assert.equal(bash('curl -s https://example.com/api'), null);
});
