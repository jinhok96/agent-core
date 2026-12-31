import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hook } from './helper.mjs';

const decide = (input) => hook('stop', input).json;
const isEnglish = (text) => decide({ last_assistant_message: text }) !== null;
const dir = mkdtempSync(join(tmpdir(), 'korean-guard-'));

test('영어 응답은 막는다', () => {
  assert.equal(decide({ last_assistant_message: 'Commit and push are done. Waiting for CI.' }).decision, 'block');
});
test('한국어 응답은 통과', () => {
  assert.equal(decide({ last_assistant_message: '커밋·푸시했습니다. CI 를 기다립니다.' }), null);
  assert.equal(decide({ last_assistant_message: '확인' }), null);
});
test('코드·경로·URL 이 많아도 본문이 한국어면 통과', () =>
  assert.equal(
    isEnglish('`~/.claude/hooks/korean-guard.js` 를 고쳤습니다.\n```js\nconst value = computeSomethingLong(input);\n```\nhttps://github.com/foo/bar/pull/1'),
    false,
  ));
test('짧은 영어(20자 미만)는 통과', () => assert.equal(decide({ last_assistant_message: 'OK, done.' }), null));
test('재진입은 통과', () => assert.equal(decide({ stop_hook_active: true, last_assistant_message: 'All tests pass and the PR is open.' }), null));
test('transcript 의 마지막 텍스트를 본다', () => {
  const p = join(dir, 't.jsonl');
  const msg = (text) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
  writeFileSync(p, [msg('한국어 보고입니다.'), msg('Now I will rewrite both functions with a shared helper.')].join('\n') + '\n');
  assert.equal(decide({ transcript_path: p }).decision, 'block');
});
