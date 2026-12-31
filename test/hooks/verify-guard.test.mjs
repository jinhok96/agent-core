import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { HOME, hook, denyReason } from './helper.mjs';

const W = `${HOME}/repos/ws`, P = `${HOME}/repos/plain`;
for (const d of [W, P]) {
  mkdirSync(d, { recursive: true });
  execFileSync('git', ['init', '-q', d], { env: { PATH: process.env.PATH, HOME } });
}
writeFileSync(`${W}/pnpm-workspace.yaml`, 'packages: []\n');
mkdirSync(`${W}/apps/web`, { recursive: true });
const bash = (command, cwd = W, extra = {}) => denyReason(hook('pre-tool-use', { tool_name: 'Bash', tool_input: { command }, cwd, ...extra }));

test('pnpm 워크스페이스의 개별 검증은 거부', () => {
  assert.match(bash('pnpm --filter web check-types'), /verify\.sh/);
  assert.ok(bash('pnpm --filter web lint'));
  assert.ok(bash('cd apps/web && pnpm exec tsc --noEmit'));
  assert.ok(bash('pnpm --filter web exec biome check src'));
  assert.ok(bash(`cd ${W} && pnpm test`, '/'));
});
test('고치기·파일 지정 테스트·VERIFY_OK·verify.sh 는 통과', () => {
  assert.equal(bash('pnpm --filter web exec biome check --write src/a.ts'), null);
  assert.equal(bash('pnpm --filter web exec vitest run src/a.test.ts'), null);
  assert.equal(bash('VERIFY_OK=1 pnpm --filter web lint'), null);
  assert.equal(bash('export VERIFY_OK=1; pnpm --filter web lint'), null);
  assert.equal(bash('git status; VERIFY_OK=1 pnpm -s lint 2>&1 | tail -1'), null);
  assert.equal(bash('~/.claude/scripts/verify.sh web'), null);
  assert.equal(bash('pnpm install && pnpm build'), null);
});
test('pnpm 워크스페이스가 아니거나 서브에이전트면 통과', () => {
  assert.equal(bash('npm test', P), null);
  assert.equal(bash('pnpm --filter web lint', W, { agent_id: 'sub' }), null);
});
