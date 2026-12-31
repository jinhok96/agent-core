import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { WINDOWS } from '../../lib/platform.mjs';
import { HOME, hook, denyReason } from './helper.mjs';

mkdirSync(`${HOME}/.claude/state/dispatch`, { recursive: true });
writeFileSync(`${HOME}/.claude/state/dispatch/d1`, '');
const check = (tool_name, tool_input, extra = {}) =>
  denyReason(hook('pre-tool-use', { session_id: 'd1', tool_name, tool_input, cwd: '/w', ...extra }));
const edit = (file_path, extra) => check('Edit', { file_path }, extra);

test('분배 세션이 아니면 통과', () =>
  assert.equal(edit('/w/src/a.ts', { session_id: 'other' }), null));
test('코드 편집은 거부', () => {
  assert.match(edit('/w/src/a.ts'), /분배 세션은 계획 파일/);
  assert.ok(check('Write', { file_path: 'src/b.ts' }));
  assert.ok(check('NotebookEdit', { notebook_path: '/w/n.ipynb' }));
});
test('계획·메모리·compact 메모·스크래치패드는 통과', () => {
  assert.equal(edit(`${HOME}/.claude/dispatch/plan.md`), null);
  assert.equal(edit(`${HOME}/.claude/projects/p/memory/m.md`), null);
  assert.equal(edit(`${HOME}/.claude/state/compact/s.notes.md`), null);
  for (const dir of WINDOWS ? [`${tmpdir()}\\claude`] : ['/tmp/claude-1', '/private/tmp/claude-1']) assert.equal(edit(`${dir}/x.md`), null, dir);
});
test('.. 로 허용 폴더를 벗어나면 거부', () => assert.ok(edit(`${HOME}/.claude/dispatch/../settings.json`)));
test('compact 메모가 아닌 state 파일은 거부', () => assert.ok(edit(`${HOME}/.claude/state/compact/s.json`)));
test('브라우저 도구와 agent-browser 는 거부', () => {
  assert.match(check('mcp__Claude_Browser__computer', {}), /화면 검증/);
  assert.ok(check('mcp__claude-in-chrome__read_page', {}));
  assert.ok(check('mcp__paseo__browser_screenshot', {}));
  assert.ok(check('mcp__paseo__browser_click', {}));
  assert.ok(check('Bash', { command: 'agent-browser open http://x' }));
});
test('탭 열기·이동은 통과(미리 반영 서버를 사용자에게 띄움)', () => {
  assert.equal(check('mcp__paseo__browser_new_tab', { url: 'http://localhost:3102' }), null);
  assert.equal(check('mcp__paseo__browser_navigate', { url: 'http://localhost:3102' }), null);
  assert.equal(check('mcp__paseo__browser_list_tabs', {}), null);
});
test('다른 MCP 도구·일반 Bash·Read 는 통과', () => {
  assert.equal(check('mcp__paseo__send_agent_prompt', { agentId: 'x', serverId: 's' }), null);
  assert.equal(check('Bash', { command: 'ls' }), null);
  assert.equal(check('Read', { file_path: '/w/src/a.ts' }), null);
});
