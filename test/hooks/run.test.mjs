// claude-hooks run <이름> <제한초> -- <명령...>: 0·2 는 그대로 넘기고, 그 밖의 실패·시간 초과는 통과시키며 기록한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { BIN, tempHome } from './helper.mjs';

const EVENT = { hook_event_name: 'Stop', tool_name: null, session_id: 's1' };
function run(limit, script) {
  const home = tempHome();
  const r = spawnSync(BIN, ['run', 'h1', String(limit), '--', 'sh', '-c', script], {
    input: JSON.stringify(EVENT),
    env: { PATH: process.env.PATH, HOME: home },
    encoding: 'utf8',
  });
  const log = `${home}/.claude/state/hook-failures.jsonl`;
  const failures = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  return { ...r, failures };
}

test('exit 0 은 stdin 을 넘기고 stdout 을 그대로 낸다', () => {
  const r = run(4, 'cat; echo " ok"');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `${JSON.stringify(EVENT)} ok\n`);
  assert.deepEqual(r.failures, []);
});
test('exit 2 는 stderr 와 함께 그대로 넘긴다', () => {
  const r = run(4, 'echo 막음 >&2; exit 2');
  assert.equal(r.status, 2);
  assert.equal(r.stderr, '막음\n');
});
test('그 밖의 실패는 출력 없이 통과하고 기록한다', () => {
  const r = run(4, 'echo out; echo boom >&2; exit 3');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.equal(r.failures.length, 1);
  const f = r.failures[0];
  assert.deepEqual({ ...f, ts: undefined, ms: undefined }, { ts: undefined, ms: undefined, hook: 'h1', reason: 'exit 3', event: 'Stop', tool: null, session: 's1', stderr: 'boom\n' });
  assert.match(f.ts, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d{4}$/);
});
test('제한 시간을 넘기면 통과하고 기록한다', () => {
  const r = run(0.3, 'sleep 5');
  assert.equal(r.status, 0);
  assert.equal(r.failures[0].reason, 'timeout 0.3s');
  assert.ok(r.failures[0].ms < 2000);
});
test('명령이 없으면 통과하고 기록한다', () => {
  const home = tempHome();
  const r = spawnSync(BIN, ['run', 'h2', '4', '--', '/nonexistent/claude-hook'], { input: '{}', env: { HOME: home }, encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(readFileSync(`${home}/.claude/state/hook-failures.jsonl`, 'utf8'), /"hook":"h2","reason":"spawn/);
});
test('스크립트가 없으면 python3 의 exit 2 를 차단으로 보지 않는다', () => {
  const home = tempHome();
  const r = spawnSync(BIN, ['run', 'h3', '4', '--', 'python3', '/nonexistent/hook.py'], { input: '{}', env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(readFileSync(`${home}/.claude/state/hook-failures.jsonl`, 'utf8'), /"hook":"h3","reason":"missing/);
});
