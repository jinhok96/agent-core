// 테스트 공통: 빌드한 claude-hooks 를 Claude Code 처럼 stdin JSON 으로 부른다.
// HOME 은 임시 폴더로 바꿔 실제 ~/.claude/state(사용량·분배 표식 등)에 영향받지 않게 한다.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BIN = process.env.CLAUDE_HOOKS_BIN || join(process.env.CARGO_TARGET_DIR ?? fileURLToPath(new URL('../../target', import.meta.url)), 'release/claude-hooks');
// 이름을 claude- 로 시작하지 않는다. Linux 는 tmpdir() 이 /tmp 라 HOME 전체가 스크래치패드(/tmp/claude-*)로 허용된다.
export const tempHome = () => mkdtempSync(join(tmpdir(), 'hooks-home-'));
export const HOME = tempHome();
/** 예시 프로필의 훅 설정. 넣지 않은 HOME 은 설정이 빈 설치다. */
export const PROFILE_HOOKS = JSON.parse(readFileSync(new URL('../../examples/profile/profile.json', import.meta.url), 'utf8')).hooks;
export function configure(home, hooks = PROFILE_HOOKS) {
  mkdirSync(`${home}/.claude/hooks`, { recursive: true });
  writeFileSync(`${home}/.claude/hooks/config.json`, JSON.stringify(hooks));
  return home;
}
const EVENT = { 'pre-tool-use': 'PreToolUse', 'user-prompt-submit': 'UserPromptSubmit', stop: 'Stop', 'session-start': 'SessionStart' };

/** sub: pre-tool-use | user-prompt-submit | stop | session-start. json 은 stdout 이 JSON 이면 그 값, 비었으면 null. */
export function hook(sub, input, { home = HOME, env = {} } = {}) {
  const r = spawnSync(BIN, [sub], {
    input: JSON.stringify({ hook_event_name: EVENT[sub], ...input }),
    env: { PATH: process.env.PATH, HOME: home, ...env },
    encoding: 'utf8',
  });
  if (r.error) throw r.error;
  let json = null;
  try {
    json = r.stdout ? JSON.parse(r.stdout) : null;
  } catch {}
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

/** PreToolUse 거부 이유. 거부가 아니면 null. */
export const denyReason = (r) =>
  r.json?.hookSpecificOutput?.permissionDecision === 'deny' ? r.json.hookSpecificOutput.permissionDecisionReason : null;

/** Stop 차단 이유. 차단이 아니면 null. */
export const blockReason = (r) => (r.json?.decision === 'block' ? r.json.reason : null);
