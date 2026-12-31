// 임시 HOME 에 git 레포와 가짜 paseo(ls 가 LABELS 환경 변수의 라벨을 돌려줌)를 두고 판정을 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { HOME, configure, hook, denyReason, tempHome } from './helper.mjs';

configure(HOME);

const R = `${HOME}/repos`;
const env0 = { PATH: process.env.PATH, HOME };
for (const name of ['acme-web', 'acme-api', 'widgets']) {
  mkdirSync(`${R}/${name}`, { recursive: true });
  execFileSync('git', ['init', '-q', `${R}/${name}`], { env: env0 });
}
mkdirSync(`${HOME}/.local/bin`, { recursive: true });
writeFileSync(
  `${HOME}/.local/bin/paseo`,
  `#!/bin/sh\nprintf '[{"id":"me","labels":%s}]' "$LABELS"\n`,
);
chmodSync(`${HOME}/.local/bin/paseo`, 0o755);

const check = (input, { labels = '{}', agent = 'me' } = {}) =>
  denyReason(hook('pre-tool-use', input, { env: { LABELS: labels, ...(agent ? { PASEO_AGENT_ID: agent } : {}) } }));
const ws = (cwd, extra = {}) => ({
  tool_name: 'mcp__paseo__create_workspace',
  tool_input: { isolation: 'worktree', ...extra },
  cwd,
});
const FE = `${R}/acme-web`;

test('대상 레포 워크트리 생성은 라벨 없으면 거부', () => assert.equal(check(ws(FE)), 'acme-web 작업은 이슈 키를 issue 라벨로 남긴 뒤 시작합니다(세션 me).'));
test('정규식에 맞는 다른 레포도 대상', () => assert.ok(check(ws(`${R}/acme-api`))));
test('issue 라벨이 있으면 통과', () => {
  assert.equal(check(ws(FE), { labels: '{"issue":"ACME-1"}' }), null);
  assert.equal(check(ws(FE), { labels: '{"issue":"none"}' }), null);
});
test('하위 세션은 통과', () => assert.equal(check(ws(FE), { labels: '{"paseo.parent-agent-id":"x"}' }), null));
test('Paseo 밖 세션은 통과', () => assert.equal(check(ws(FE), { agent: null }), null));
test('서브에이전트는 통과', () => assert.equal(check({ ...ws(FE), agent_id: 'sub' }), null));
test('대상 밖 레포는 통과', () => assert.equal(check(ws(`${R}/widgets`)), null));
test('local 격리는 통과', () => assert.equal(check(ws(FE, { isolation: 'local' })), null));
test('path 로 대상 레포를 주면 그 레포를 본다', () => assert.ok(check(ws(`${R}/widgets`, { path: FE }))));
test('EnterWorktree 도 본다', () => assert.ok(check({ tool_name: 'EnterWorktree', tool_input: {}, cwd: FE })));
test('Bash git worktree add 는 cd·-C 를 따라간다', () => {
  const bash = (command, cwd = HOME) => check({ tool_name: 'Bash', tool_input: { command }, cwd });
  assert.ok(bash(`cd ${FE} && git worktree add .claude/worktrees/x -b x origin/main`));
  assert.ok(bash(`git -C ${FE} worktree add /tmp/x`));
  assert.equal(bash(`git -C ${FE} worktree list`), null);
  assert.equal(bash(`git -C ${R}/widgets worktree add /tmp/x`), null);
});
test('설정이 없으면 어느 레포도 보지 않는다', () => {
  const bare = tempHome();
  const r = hook('pre-tool-use', ws(FE), { home: bare, env: { PASEO_AGENT_ID: 'me' } });
  assert.equal(r.stdout, '');
});
