import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { HOME, hook, denyReason } from './helper.mjs';

const check = (tool_name, extra = {}) => denyReason(hook('pre-tool-use', { tool_name, tool_input: {}, session_id: 's1', ...extra }));

test('메인 세션의 화면 읽기·조작은 거부', () => {
  assert.match(check('mcp__paseo__browser_screenshot'), /browser-guard/);
  assert.ok(check('mcp__paseo__browser_click'));
  assert.ok(check('mcp__Claude_Browser__computer'));
});
test('탭 열기·이동·목록은 통과', () => {
  for (const t of ['mcp__paseo__browser_new_tab', 'mcp__paseo__browser_navigate', 'mcp__paseo__browser_list_tabs', 'mcp__Claude_Browser__preview_start'])
    assert.equal(check(t), null, t);
});
test('서브에이전트는 통과', () => assert.equal(check('mcp__paseo__browser_screenshot', { agent_id: 'sub' }), null));
test('허용 표식이 있는 세션은 통과', () => {
  mkdirSync(`${HOME}/.claude/state/browser-ok`, { recursive: true });
  writeFileSync(`${HOME}/.claude/state/browser-ok/ok1`, '');
  assert.equal(check('mcp__paseo__browser_screenshot', { session_id: 'ok1' }), null);
});
