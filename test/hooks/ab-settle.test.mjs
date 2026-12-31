import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hook, denyReason } from './helper.mjs';

const S = '~/.claude/scripts/ab-settle.sh';
/** 바뀐 명령. 바뀌지 않았으면 null. */
const rewrite = (command) => hook('pre-tool-use', { tool_name: 'Bash', tool_input: { command }, cwd: '/tmp' }).json?.hookSpecificOutput?.updatedInput?.command ?? null;

const CHANGED = [
  ['open 뒤', 'agent-browser --session a open http://x >/dev/null 2>&1; sleep 6; agent-browser --session a eval "1"', `agent-browser --session a open http://x >/dev/null 2>&1; ${S} 6 --session a; agent-browser --session a eval "1"`],
  ['&& 뒤', 'agent-browser open http://x && sleep 3 && agent-browser get url', `agent-browser open http://x && ${S} 3 && agent-browser get url`],
  ['반복문 안, 변수 세션', 'for vp in "1 2"; do agent-browser --session $s set viewport $vp >/dev/null 2>&1; sleep 2; done', `for vp in "1 2"; do agent-browser --session $s set viewport $vp >/dev/null 2>&1; ${S} 2 --session $s; done`],
  ['감싼 함수', 'ab() { agent-browser --session=f "$@"; }\nab open http://x\nsleep 4.5\nab eval "1"', `ab() { agent-browser --session=f "$@"; }\nab open http://x\n${S} 4.5 --session f\nab eval "1"`],
  ['설정 파일', 'agent-browser --config ~/.agent-browser/config.json --session t open http://x; sleep 3', `agent-browser --config ~/.agent-browser/config.json --session t open http://x; ${S} 3 --session t --config ~/.agent-browser/config.json`],
  ['파이프 뒤', 'agent-browser open http://x | tail -1; sleep 5', `agent-browser open http://x | tail -1; ${S} 5`],
];

const UNCHANGED = [
  ['서버 대기 반복문', 'until curl -s http://x; do sleep 2; done; agent-browser open http://x'],
  ['앞이 agent-browser 가 아님', 'pkill -f next; sleep 3; agent-browser open http://x'],
  ['2초 미만', 'agent-browser click @e1; sleep 1; agent-browser get url'],
  ['따옴표 안', `agent-browser eval "setTimeout(()=>1); sleep 3"`],
  ['heredoc 안', "agent-browser eval --stdin <<'JS'\nx;\nsleep 3\nJS"],
  ['백그라운드 &', 'agent-browser open http://x & sleep 3'],
  ['agent-browser 없음', 'sleep 5; cat log'],
  ['wait <ms>', 'agent-browser click @e1 && agent-browser wait 3000'],
];

for (const [name, cmd, want] of CHANGED) test(`바꿈: ${name}`, () => assert.equal(rewrite(cmd), want));
for (const [name, cmd] of UNCHANGED) test(`그대로: ${name}`, () => assert.equal(rewrite(cmd), null));

test('auto 모드는 거부하고 바꿀 곳을 알린다', () => {
  const r = hook('pre-tool-use', { tool_name: 'Bash', permission_mode: 'auto', tool_input: { command: 'agent-browser --session a open http://x; sleep 6' }, cwd: '/tmp' });
  assert.match(denyReason(r), /`sleep 6` 대신 `~\/\.claude\/scripts\/ab-settle\.sh 6 --session a`/);
});
