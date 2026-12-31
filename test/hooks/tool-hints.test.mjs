// tool-hints: Paseo 세션의 사용자 입력에 단서가 있으면 그 턴에만 플러그인 도구 힌트를 넣는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { configure, hook, tempHome } from './helper.mjs';

const run = (prompt, env = { PASEO_AGENT_ID: 'ag' }, home = tempHome()) => {
  mkdirSync(`${home}/.claude/state`, { recursive: true });
  return { out: hook('user-prompt-submit', { prompt }, { home, env }).stdout, home };
};

test('단서가 있으면 도구 이름과 ToolSearch 문자열을 넣고 기록한다', () => {
  const { out, home } = run('지난주 메모에서 배포 절차 찾아줘');
  assert.match(out, /\[도구 힌트\]/);
  assert.match(out, /- 메모장: ToolSearch "select:mcp__paseo__notes_search,mcp__paseo__notes_read,/);
  const log = JSON.parse(readFileSync(`${home}/.claude/state/tool-hints.jsonl`, 'utf8'));
  assert.equal(log.agent, 'ag');
  assert.deepEqual(log.hints, ['메모장']);
});
test('여러 단서는 줄마다 하나씩', () => {
  const { out } = run('시안 세 개 만들어서 고르게 하고 API 키는 시크릿에서');
  assert.match(out, /시안 고르기.*design_pick/);
  assert.match(out, /- 시크릿: .*secrets_run/);
});
test('단서가 없으면 넣지 않는다', () => assert.doesNotMatch(run('이 함수 리팩토링해줘').out, /도구 힌트/));
test('Paseo 세션이 아니면 넣지 않는다', () => assert.doesNotMatch(run('메모 찾아줘', {}).out, /도구 힌트/));
test('자동 메시지에는 넣지 않는다', () => assert.doesNotMatch(run('[session-keeper] 캐시 유지용 메모').out, /도구 힌트/));
test('「메모리」·UI 카드·Figma 시안처럼 넓은 낱말에는 걸리지 않는다', () => {
  for (const p of ['메모리에 기록해줘', '상품 카드에 뱃지 색 바꿔줘', '시안대로 글자 크기 맞춰줘', '결제 완료 처리 모달 고쳐줘'])
    assert.doesNotMatch(run(p).out, /도구 힌트/, p);
});
test('동작을 요청하는 표현에는 걸린다', () => {
  assert.match(run('테스트하는거 백로그에 추가해줘').out, /- 작업 보드:/);
  assert.match(run('이 세션의 하위 세션들 보관 처리해줘').out, /- 세션 보관:/);
  assert.match(run('일단 보류. 코멘트도 업데이트해줘').out, /- 리뷰 결정·코멘트:/);
  assert.match(run('목요일 오전 8시에 예약 걸어줘').out, /- 루틴:/);
  assert.match(run('버튼 variant 바꿔가며 볼 수 있게 해줘').out, /- 컴포넌트 props 바꿔 보기: .*component_playground/);
  assert.doesNotMatch(run('이 버튼 공용 컴포넌트로 바꿔줘. variant 는 soft').out, /도구 힌트/);
  assert.match(run('이 문장을 2가지 버전으로 시안 여러개 제시해줘').out, /- 시안 고르기/);
});
test('인용문·코드·하위 세션 보고·루틴 프롬프트·긴 브리프는 보지 않는다', () => {
  assert.doesNotMatch(run('> 시크릿 파일을 열지 않는다\n이거 왜 이래?').out, /도구 힌트/);
  assert.doesNotMatch(run('`~/.paseo-notes/a.md` 경로 고쳐줘').out, /도구 힌트/);
  assert.doesNotMatch(run('D8 완료 <paseo-message kind="agent-message">카드 추가</paseo-message>').out, /도구 힌트/);
  assert.doesNotMatch(run('먼저 Bash 로 routine-gate 를 실행합니다. 메모장 정리').out, /도구 힌트/);
  assert.doesNotMatch(run('메모장 '.repeat(400)).out, /도구 힌트/);
});
test('프로필의 힌트는 더하고, 이름이 같으면 바꾼다', () => {
  const env = { PASEO_AGENT_ID: 'ag' };
  assert.doesNotMatch(run('고객 문의 목록 보여줘').out, /도구 힌트/);
  assert.match(run('고객 문의 목록 보여줘', env, configure(tempHome())).out, /- 고객 문의: ToolSearch "select:mcp__paseo__ticket_list"/);
  const replaced = configure(tempHome(), { hints: [{ name: '메모장', pattern: '메모', tools: ['wiki_search'] }] });
  const { out } = run('메모 찾아줘', env, replaced);
  assert.match(out, /- 메모장: ToolSearch "select:mcp__paseo__wiki_search"/);
  assert.doesNotMatch(out, /notes_search/);
});
