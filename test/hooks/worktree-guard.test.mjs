// 임시 HOME 에 ~/repos/<레포> 를 만들어 원본 체크아웃(.git 폴더)·제외 레포·git 이 무시하는 파일을 흉내 낸다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { HOME, PROFILE_HOOKS, configure, hook, denyReason, tempHome } from './helper.mjs';

configure(HOME);

const R = `${HOME}/repos`;
mkdirSync(`${R}/acme-web`, { recursive: true });
// pre-commit 안에서는 GIT_DIR 등이 넘어오므로 환경을 비운다.
execFileSync('git', ['init', '-q', `${R}/acme-web`], { env: { PATH: process.env.PATH, HOME } });
writeFileSync(`${R}/acme-web/.gitignore`, 'CLAUDE.local.md\n');
const check = (input) => denyReason(hook('pre-tool-use', input));
const edit = (file_path, cwd = '/') => check({ tool_name: 'Edit', tool_input: { file_path }, cwd });

test('원본 체크아웃 편집은 거부', () => assert.ok(edit(`${R}/acme-web/apps/web/a.ts`)));
test('상대 경로도 cwd 기준으로 거부', () => assert.ok(edit('apps/web/a.ts', `${R}/acme-web`)));
test('레포 안 워크트리는 통과', () => assert.equal(edit(`${R}/acme-web/.claude/worktrees/x/apps/a.ts`), null));
test('레포 안 .claude 설정은 통과', () => assert.equal(edit(`${R}/acme-web/.claude/launch.json`), null));
test('git 이 무시하는 개인 파일은 통과', () => assert.equal(edit(`${R}/acme-web/CLAUDE.local.md`), null));
test('설정 editInPlace 의 레포만 통과', () => {
  const direct = PROFILE_HOOKS.editInPlace[0];
  const init = (home) => execFileSync('git', ['init', '-q', `${home}/repos/${direct}`], { env: { PATH: process.env.PATH, HOME } });
  init(HOME);
  assert.equal(edit(`${R}/${direct}/a.md`), null);
  const bare = tempHome();
  init(bare);
  assert.ok(denyReason(hook('pre-tool-use', { tool_name: 'Edit', tool_input: { file_path: `${bare}/repos/${direct}/a.md` }, cwd: '/' }, { home: bare })));
});
test('~/repos 밖은 통과', () => assert.equal(edit(`${HOME}/.claude/CLAUDE.md`), null));
test('Write 의 notebook_path 없음 등 경로 없으면 통과', () => assert.equal(check({ tool_name: 'Write', tool_input: {} }), null));
test('Write·NotebookEdit 도 본다', () => {
  assert.ok(check({ tool_name: 'Write', tool_input: { file_path: `${R}/acme-web/b.ts` } }));
  assert.ok(check({ tool_name: 'NotebookEdit', tool_input: { notebook_path: `${R}/acme-web/c.ipynb` } }));
});
test('Read 등 다른 도구는 보지 않는다', () =>
  assert.equal(check({ tool_name: 'Read', tool_input: { file_path: `${R}/acme-web/a.ts` } }), null));
