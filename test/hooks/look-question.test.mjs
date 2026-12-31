// look-question: 컴포넌트 모양을 글 선택지로 물으면 한 번만 막고, 다시 물으면 통과한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configure, hook, denyReason, tempHome } from './helper.mjs';

const ask = (question, labels, { home = tempHome(), env = { PASEO_AGENT_ID: 'ag' } } = {}) =>
  denyReason(hook('pre-tool-use', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question, options: labels.map((label) => ({ label })) }] } }, { home, env }));
const Q = ['LIVE 뱃지를 빨간 채움으로 바꿀까요?', ['opaque 유지 (Recommended)', 'solid 로 변경']];

test('컴포넌트 모양을 물으면 한 번 막고, 다시 물으면 통과한다', () => {
  const home = tempHome();
  assert.match(ask(...Q, { home }), /component_playground/);
  assert.equal(ask(...Q, { home }), null);
});
test('크기를 물어도 막는다', () => assert.match(ask('등록 버튼 높이는 어떻게 할까요?', ['36 유지', '40 으로 되돌림']), /look-question/));
test('모양이 아닌 질문과 Paseo 밖 세션은 통과한다', () => {
  assert.equal(ask('버튼을 누르면 어디로 보낼까요?', ['목록', '상세']), null);
  assert.equal(ask('디자인 시스템 PR 을 머지할까요?', ['머지 (Recommended)', '나중에']), null);
  assert.equal(ask('「만료」 뱃지 색을 어느 쪽으로 통일할까요?', ['neutral 통일', 'danger 통일']), null);
  assert.equal(ask(...Q, { env: {} }), null);
});
test('설정 componentNames 의 이름도 컴포넌트로 본다', () => {
  const q = ['AcButton 을 무엇으로 할까요?', ['solid', 'soft']];
  assert.equal(ask(...q), null);
  assert.ok(ask(...q, { home: configure(tempHome()) }));
});
