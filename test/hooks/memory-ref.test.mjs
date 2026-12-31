import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { hook, tempHome } from './helper.mjs';

const call = (home, tool_name, tool_input) =>
  hook('pre-tool-use', { session_id: 's1', tool_name, tool_input }, { home });
const lines = (home) => {
  const p = join(home, '.claude/memory-dream/refs.jsonl');
  return existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
};

test('Read 로 토픽 파일을 읽으면 프로젝트/파일 이름으로 남긴다', () => {
  const home = tempHome();
  const r = call(home, 'Read', { file_path: `${home}/.claude/projects/-Users-a-repo/memory/foo-bar.md` });
  assert.equal(r.stdout, '');
  const [l] = lines(home);
  assert.equal(l.file, '-Users-a-repo/foo-bar.md');
  assert.equal(l.session, 's1');
  assert.equal(l.tool, 'Read');
});

test('Bash 의 ~ 경로도 잡고 한 호출의 같은 파일은 한 줄, 다른 파일은 따로 남긴다', () => {
  const home = tempHome();
  call(home, 'Bash', { command: 'cat ~/.claude/projects/p/memory/a.md ~/.claude/projects/p/memory/a.md ~/.claude/projects/p/memory/b.md' });
  assert.deepEqual(lines(home).map((l) => l.file), ['p/a.md', 'p/b.md']);
});

test('MEMORY.md 색인과 메모리 밖 파일은 남기지 않는다', () => {
  const home = tempHome();
  call(home, 'Read', { file_path: `${home}/.claude/projects/p/memory/MEMORY.md` });
  call(home, 'Read', { file_path: `${home}/repo/memory/x.md` });
  assert.deepEqual(lines(home), []);
});

test('memory-dream 준비 스크립트 실행은 dream 표식으로 남긴다', () => {
  const home = tempHome();
  call(home, 'Bash', { command: 'python3 ~/.claude/scripts/memory-dream/prepare.py /tmp/x' });
  const [l] = lines(home);
  assert.equal(l.dream, true);
  assert.equal(l.file, undefined);
});
