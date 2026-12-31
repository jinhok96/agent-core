// 이벤트 단위 동작: UserPromptSubmit 안내·child-inbox, 여러 훅이 함께 걸릴 때 하나로 합치기, 깨진 입력.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { BIN, hook, denyReason, blockReason, tempHome } from './helper.mjs';

const NOTICE = '답변·생각 요약·도구 설명 칸은 한국어로(코드·명령·에러 원문 제외), 결론부터 짧게 ~습니다체로(CLAUDE.md 「답변 문체」).\n';

test('UserPromptSubmit 은 답변 문체 안내를 낸다', () => assert.equal(hook('user-prompt-submit', { prompt: 'x' }).stdout, NOTICE));
test('child-inbox 는 한 번 넣고 비운다', () => {
  const h = tempHome();
  mkdirSync(`${h}/.claude/state/child-inbox`, { recursive: true });
  const f = `${h}/.claude/state/child-inbox/ag.md`;
  writeFileSync(f, '하위 세션 답\n');
  const env = { PASEO_AGENT_ID: 'ag' };
  assert.equal(
    hook('user-prompt-submit', { prompt: 'x' }, { home: h, env }).stdout,
    `${NOTICE}[하위 세션 직접 입력] 사용자가 하위 세션에 직접 보낸 지시·답입니다(플러그인 자동 전달). 계획·결정에 영향이 있으면 반영하고, 같은 것을 사용자에게 다시 묻지 않습니다.\n하위 세션 답\n`,
  );
  assert.equal(existsSync(f), false);
  assert.equal(hook('user-prompt-submit', { prompt: 'x' }, { home: h, env }).stdout, NOTICE);
});
test('PreToolUse 는 먼저 걸린 거부 하나만 낸다(분배 표식 > git-guard)', () => {
  const h = tempHome();
  mkdirSync(`${h}/.claude/state/dispatch`, { recursive: true });
  writeFileSync(`${h}/.claude/state/dispatch/d1`, '');
  const r = hook('pre-tool-use', { session_id: 'd1', tool_name: 'Bash', tool_input: { command: 'agent-browser x; git push -f' } }, { home: h });
  assert.match(denyReason(r), /분배 세션은 화면 검증/);
});
test('Stop 에서 ask-guard·korean-guard 가 함께 걸리면 이유를 이어 붙인다', () => {
  const r = blockReason(hook('stop', { last_assistant_message: 'All the tests pass and the build is green now, so 배포할까요?' }));
  assert.match(r, /^\[ask-guard\][\s\S]*\n\n\[korean-guard\]/);
});
test('깨진 입력·알 수 없는 인자는 출력 없이 통과', () => {
  for (const args of [['pre-tool-use'], ['stop'], ['nope']]) {
    const r = spawnSync(BIN, args, { input: '{not json', env: { PATH: process.env.PATH, HOME: tempHome() }, encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  }
});
