import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hook, tempHome } from './helper.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ask-guard-'));
// 세션 라벨은 ~/.paseo/paseo.db 의 agents.record_json 에서 읽는다. 루틴 세션은 paseo.schedule-id 라벨이 있다.
const saveLabels = (home, labels) => {
  mkdirSync(join(home, '.paseo'), { recursive: true });
  const db = new DatabaseSync(join(home, '.paseo/paseo.db'));
  db.exec('CREATE TABLE agents (id TEXT PRIMARY KEY, record_json TEXT NOT NULL)');
  db.prepare('INSERT INTO agents VALUES (?, ?)').run('a', JSON.stringify({ labels }));
  db.close();
};
const routineHome = tempHome();
saveLabels(routineHome, { 'paseo.schedule-id': 's1' });
const decide = (input, routine) => hook('stop', input, { env: { PASEO_AGENT_ID: 'a' }, ...(routine ? { home: routineHome } : {}) }).json;
let n = 0;
const prompt = (text) => ({ type: 'user', message: { role: 'user', content: text } });
const said = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const askTool = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'AskUserQuestion', input: {} }] } };
const toolResult = { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } };
const transcript = (...msgs) => {
  const p = join(dir, `t${n++}.jsonl`);
  writeFileSync(p, msgs.map((m) => JSON.stringify(m)).join('\n') + '\n');
  return p;
};
const run = (msgs, extra = {}, routine = false) =>
  decide({ transcript_path: transcript(...msgs), ...extra }, routine);

const fakeDecide = (body) => {
  const home = tempHome();
  mkdirSync(join(home, '.claude/scripts/decide'), { recursive: true });
  writeFileSync(join(home, '.claude/scripts/decide/ask_check.py'), body);
  return home;
};
const runHome = (home, text) =>
  hook('stop', { transcript_path: transcript(prompt('x'), said(text)) }, { env: { PASEO_AGENT_ID: 'a' }, home }).json;
test('텍스트로 결정을 묻고 끝나면 막는다', () => {
  assert.equal(run([prompt('고쳐 줘'), said('고쳤습니다.\n\n커밋하고 PR 을 열까요?')]).decision, 'block');
  assert.equal(run([prompt('x'), said('어느 쪽으로 할지 알려 주세요.')]).decision, 'block');
});
test('질문 없는 보고는 통과', () => assert.equal(run([prompt('x'), said('커밋·푸시했습니다.')]), null));
test('이 턴에 AskUserQuestion 을 불렀으면 통과', () =>
  assert.equal(run([prompt('x'), askTool, toolResult, said('진행할까요?')]), null));
test('이 턴에 Paseo design_pick·ask_form·component_playground 카드를 띄웠으면 통과', () => {
  for (const name of ['mcp__paseo__design_pick', 'mcp__paseo__ask_form', 'mcp__paseo__component_playground']) {
    const card = { type: 'assistant', message: { content: [{ type: 'tool_use', name, input: {} }] } };
    assert.equal(run([prompt('x'), card, toolResult, said('어느 쪽으로 갈까요?')]), null);
  }
});
test('이전 턴의 AskUserQuestion 은 세지 않는다', () =>
  assert.equal(run([prompt('a'), askTool, toolResult, said('완료'), prompt('b'), said('머지할까요?')]).decision, 'block'));
test('재진입·session-keeper·루틴은 통과', () => {
  assert.equal(run([prompt('x'), said('할까요?')], { stop_hook_active: true }), null);
  assert.equal(run([prompt('[session-keeper] 캐시 유지용'), said('확인할까요?')]), null);
  assert.equal(run([prompt('x'), said('할까요?')], {}, true), null);
});
test('코드 속 물음표와 앞부분 질문은 보지 않는다', () => {
  assert.equal(run([prompt('x'), said('결과입니다.\n```\nconst a = b ? c : d; // 할까요?\n```\n끝났습니다.')]), null);
  assert.equal(run([prompt('x'), said('진행할까요?' + '\n설명.'.repeat(200))]), null);
});
test('last_assistant_message 가 있으면 그것을 본다', () =>
  assert.equal(run([prompt('x'), said('완료')], { last_assistant_message: '배포할까요?' }).decision, 'block'));

test('제안을 글로만 남기면 본문 중간이어도 막는다', () => {
  const report = '## 제안\n1. 로컬 main 을 올립니다.\n' + '설명.'.repeat(200);
  assert.equal(run([prompt('x'), said(report)]).decision, 'block');
  assert.equal(run([prompt('x'), said('고쳤습니다. 캐시도 비우는 것을 권장합니다.')]).decision, 'block');
  assert.equal(run([prompt('x'), said('## 직접 정하실 것\n- 옛 서버를 내릴지\n' + '설명.'.repeat(200))]).decision, 'block');
});
test('루틴 세션도 제안은 막는다', () =>
  assert.equal(run([prompt('x'), said('끝냈습니다. 제안: push 하기')], {}, true).decision, 'block'));
test('루틴 세션이 질문 도구를 부르면 재실행 제외 표시를 남긴다', () => {
  const mark = (tool, home) => hook('pre-tool-use', { tool_name: tool, tool_input: {} }, { env: { PASEO_AGENT_ID: 'a' }, home });
  mark('Read', routineHome);
  assert.ok(!existsSync(join(routineHome, '.claude/state/routine-asked/a')));
  mark('AskUserQuestion', routineHome);
  assert.ok(existsSync(join(routineHome, '.claude/state/routine-asked/a')));
});
test('하위 세션은 결정 질문만 막고 남은 일은 통과', () => {
  const home = tempHome();
  saveLabels(home, { 'paseo.parent-agent-id': 'up' });
  assert.equal(runHome(home, '## 남은 것\n- 옛 배너 정리\n제안: push 하기'), null);
  assert.equal(runHome(home, '머지할까요?').decision, 'block');
});
test('이미 물은 턴은 묻지 않은 남은 일이 있을 때만 막는다', () => {
  const home = fakeDecide('import os, sys; print("true" if "propose" in sys.argv and "지울까요" in os.environ["ASK_GUARD_ASKED"] else "false")');
  const ask = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'AskUserQuestion', input: { questions: [{ question: '지울까요?' }] } }] } };
  const after = (h, text) => hook('stop', { transcript_path: transcript(prompt('x'), ask, toolResult, said(text)) }, { env: { PASEO_AGENT_ID: 'a' }, home: h }).json;
  assert.equal(after(home, '설치는 남은 것입니다.').decision, 'block');
  assert.equal(after(fakeDecide('print("false")'), '설치는 남은 것입니다.'), null);
  // 판정 실패면 통과, 끝의 결정 질문은 이미 물었으면 보지 않는다
  assert.equal(after(tempHome(), '제안: push 하기'), null);
  assert.equal(after(fakeDecide('print("true")'), '끝냈습니다.'), null);
});
test('제안 표현이 있으면 decide 에 propose 를 넘긴다', () => {
  const home = fakeDecide('import sys; print("true" if "propose" in sys.argv else "false")');
  assert.equal(runHome(home, '캐시 비우기를 제안합니다.').decision, 'block');
  assert.equal(runHome(home, '왜 이렇게 됐을까요?'), null);
});

// decide(작은 모델) 경로: ~/.claude/scripts/decide/ask_check.py 가 있으면 사전 필터(PRE)에 걸린 메시지를 그 판정으로 정한다.
test('남은 일 어휘는 decide 에 propose 를 붙여 넘긴다', () => {
  const home = fakeDecide('import sys; print("true" if "propose" in sys.argv else "false")');
  for (const left of ['## 남은 것\n- 옛 배너 정리', '남은 변경은 두 파일입니다.', '아직 커밋하지 않았습니다.', '못 한 것: 모바일 확인', '그 화면은 직접 확인해 주세요.', '캐시는 후속으로 보류했습니다.', '**남은 한계**: 휴대폰에서는 안 보입니다.', '한계: 표본이 작습니다.']) {
    assert.equal(runHome(home, left)?.decision, 'block', left);
  }
});
test('decide 가 false 면 정규식에 걸려도 통과, true 면 정규식에 안 걸려도 막는다', () => {
  assert.equal(runHome(fakeDecide('print("false")'), '왜 이렇게 됐을까요?'), null);
  assert.equal(runHome(fakeDecide('print("true")'), 'dev 에 올리라고 하시면 반영하겠습니다.').decision, 'block');
});
test('사전 필터에 안 걸리면 decide 를 부르지 않는다', () =>
  assert.equal(runHome(fakeDecide('print("true")'), '커밋·푸시했습니다.'), null));
test('decide 가 실패하거나 엉뚱한 값을 내면 정규식으로 정한다', () => {
  assert.equal(runHome(fakeDecide('import sys; sys.exit(1)'), '머지할까요?').decision, 'block');
  assert.equal(runHome(fakeDecide('print("maybe")'), '하시면 됩니다.'), null);
});
