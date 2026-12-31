// 설치된 자리에서 settings.json 의 훅 명령을 셸로 그대로 돌린다(Windows 는 Git Bash). 셸 훅 claude-hooks-failed·memory-snapshot.sh 도 함께 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exe } from '../../lib/platform.mjs';
import { BASH, BIN, denyReason, tempHome } from './helper.mjs';

const ROOT = new URL('../../adapters/claude/', import.meta.url);
const { hooks } = JSON.parse(readFileSync(new URL('settings.json', ROOT), 'utf8'));
const command = (event, part) => hooks[event].flatMap((group) => group.hooks).map((h) => h.command).find((text) => text.includes(part));

function install({ binary = true } = {}) {
  const home = tempHome();
  const dir = join(home, '.claude/hooks');
  mkdirSync(join(dir, 'bin'), { recursive: true });
  for (const name of ['claude-hooks-failed', 'memory-snapshot.sh']) {
    copyFileSync(new URL(`hooks/shell/${name}`, ROOT), join(dir, name));
    chmodSync(join(dir, name), 0o755);
  }
  if (binary) copyFileSync(BIN.endsWith('.exe') ? BIN : exe(BIN), join(dir, 'bin', exe('claude-hooks')));
  return home;
}
const env = (home) => ({ PATH: process.env.PATH, HOME: home });
const run = (home, text, input = {}) => {
  const r = spawnSync(BASH, ['-c', text], { input: JSON.stringify(input), env: env(home), encoding: 'utf8' });
  if (r.error) throw r.error;
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {}
  const log = join(home, '.claude/state/hook-failures.jsonl');
  return { ...r, json, failures: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [] };
};

test('PreToolUse 명령이 시크릿 읽기를 막는다', () => {
  const r = run(install(), command('PreToolUse', 'pre-tool-use'), { tool_name: 'Bash', tool_input: { command: 'cat .env' } });
  assert.match(denyReason(r), /secret-guard/);
  assert.deepEqual([r.status, r.failures], [0, []]);
});
test('바이너리가 없으면 통과하고 기록한다', () => {
  const r = run(install({ binary: false }), command('PreToolUse', 'pre-tool-use'));
  assert.deepEqual([r.status, r.stdout], [0, '']);
  assert.equal(r.failures.length, 1);
  assert.equal(r.failures[0].hook, 'pre-tool-use');
  assert.equal(r.failures[0].reason, 'exit 127');
  assert.match(r.failures[0].ts, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d{4}$/);
});
test('감싼 Python 훅을 돌리고 의도한 차단(2)은 그대로 넘긴다', () => {
  const home = install();
  mkdirSync(join(home, '.claude/scripts/compact'), { recursive: true });
  const script = join(home, '.claude/scripts/compact/hook.py');
  const text = command('Stop', 'compact-stop');
  writeFileSync(script, 'import sys\nsys.stdin.read()\nprint(sys.argv[1])\n');
  assert.equal(run(home, text).stdout.trim(), 'stop');
  writeFileSync(script, 'import sys\nsys.exit(2)\n');
  assert.equal(run(home, text).status, 2);
  assert.deepEqual(run(home, text).failures, []);
});
test('없는 Python 훅은 통과하고 기록한다', () => {
  const r = run(install(), command('Stop', 'compact-stop'));
  assert.equal(r.status, 0);
  assert.match(r.failures[0].reason, /^missing .*hook\.py$/);
});
test('memory-snapshot 은 메모리 레포의 변경만 커밋한다', () => {
  const home = install();
  const memory = join(home, '.claude/projects/-a b/memory');
  mkdirSync(memory, { recursive: true });
  mkdirSync(join(home, '.claude/projects/-c/memory'), { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', memory, '-c', 'core.quotePath=false', ...args], { env: env(home), encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.com');
  writeFileSync(join(memory, '메모.md'), '한글\n');
  const text = command('Stop', 'memory-snapshot');
  assert.equal(run(home, text).status, 0);
  assert.match(git('log', '--format=%s', '--name-only'), /^스냅샷 \d{4}-\d\d-\d\d \d\d:\d\d:\d\d\n\n메모\.md\n$/);
  run(home, text);
  assert.equal(git('rev-list', '--count', 'HEAD').trim(), '1', '바뀐 것이 없으면 커밋하지 않는다');
});
