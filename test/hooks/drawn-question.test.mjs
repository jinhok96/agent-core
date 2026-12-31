// drawn-question: 화면·구조를 글자로 그린 질문은 늘 막고 HTML 시안으로 보낸다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hook, denyReason, tempHome } from './helper.mjs';

const ask = (option, { question = '사이드바에 어떻게 보일까요?', home = tempHome(), env = { PASEO_AGENT_ID: 'ag' } } = {}) =>
  denyReason(hook('pre-tool-use', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question, options: [{ label: '가', description: '설명', ...option }, { label: '나', description: '설명' }] }] } }, { home, env }));

test('preview 로 그린 화면은 다시 물어도 막는다', () => {
  const home = tempHome();
  assert.match(ask({ preview: '● 세션  [에이전트 6 ▸]' }, { home }), /drawn-question.*design_pick/s);
  assert.match(ask({ preview: '● 세션  [에이전트 6 ▸]' }, { home }), /drawn-question/);
});
test('선 문자 그림은 설명·질문·코드 블록 안에 있어도 막는다', () => {
  assert.match(ask({ description: '세션\n  ├ 하위' }), /drawn-question/);
  assert.match(ask({ preview: '```\n┌────┐\n```' }), /drawn-question/);
  assert.match(ask({}, { question: '이 구조로 할까요?\n└ 하위' }), /drawn-question/);
});
test('그림 없는 질문, 코드 비교, Paseo 밖 세션은 통과한다', () => {
  assert.equal(ask({}), null);
  assert.equal(ask({ preview: '```ts\nconst a = 1;\n```' }), null);
  assert.equal(ask({ preview: '세션' }, { env: {} }), null);
});
