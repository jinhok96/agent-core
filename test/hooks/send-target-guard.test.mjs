// ~/.local/bin/paseo 를 가짜 스크립트로 바꿔 inspect·ls·workspace ls 응답을 흉내 낸다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { hook, denyReason, tempHome } from './helper.mjs';

/** inspect·ls·workspace 응답(JSON 값, 문자열이면 그대로 출력)을 정한 가짜 paseo 가 있는 HOME. fail 이면 exit 1. */
function home({ inspect = {}, ls = [], workspaces = [], fail = false }) {
  const h = tempHome();
  mkdirSync(`${h}/.local/bin`, { recursive: true });
  const out = (v) => `'${JSON.stringify(v).replace(/'/g, `'\\''`)}'`;
  writeFileSync(
    `${h}/.local/bin/paseo`,
    `#!/bin/sh\n${fail ? 'exit 1\n' : ''}case "$1" in\n inspect) echo ${out(inspect)};;\n ls) echo ${out(ls)};;\n workspace) echo ${out(workspaces)};;\nesac\n`,
  );
  chmodSync(`${h}/.local/bin/paseo`, 0o755);
  return h;
}
const send = (h, tool_input = { agentId: 'a1', prompt: 'x' }) =>
  denyReason(hook('pre-tool-use', { tool_name: 'mcp__paseo__send_agent_prompt', tool_input }, { home: h }));

test('보관된 세션은 거부', () => {
  assert.match(send(home({ inspect: { Id: 'a1', Archived: true } })), /보관된 세션입니다/);
  assert.ok(send(home({ inspect: { Id: 'a1', ArchivedAt: '2026-12-01' } })));
});
test('작업 폴더가 지워진 세션은 거부', () =>
  assert.match(send(home({ inspect: { Id: 'a1', Cwd: '/nonexistent/claude-hooks-test' } })), /작업 폴더\(\/nonexistent/));
test('워크스페이스째 보관된 쉬는 세션은 거부', () =>
  assert.match(
    send(home({ inspect: { Id: 'a1', Cwd: '/tmp' }, ls: [{ id: 'a1', workspaceId: 'w1', status: 'closed' }], workspaces: [{ workspaceId: 'w2' }] })),
    /워크스페이스째/,
  ));
test('살아 있는 세션은 통과', () => {
  assert.equal(send(home({ inspect: { Id: 'a1', Cwd: '/tmp' }, ls: [{ id: 'a1', workspaceId: 'w1', status: 'closed' }], workspaces: [{ workspaceId: 'w1' }] })), null);
  assert.equal(send(home({ inspect: { Id: 'a1', Cwd: '/tmp' }, ls: [{ id: 'a1', workspaceId: 'w1', status: 'running' }] })), null);
  assert.equal(send(home({ inspect: { Id: 'a1', Cwd: '/tmp' }, ls: [] })), null);
});
test('serverId 가 있거나 paseo 가 실패하면 통과', () => {
  assert.equal(send(home({ inspect: { Archived: true } }), { agentId: 'a1', serverId: 's', prompt: 'x' }), null);
  assert.equal(send(home({ fail: true })), null);
});
