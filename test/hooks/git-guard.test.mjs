import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOME as H, configure, hook, denyReason, tempHome } from './helper.mjs';

configure(H);

const check = (input) => denyReason(hook('pre-tool-use', input));
const PRODUCT = `${H}/repos/acme-web`;
const bash = (command, cwd = PRODUCT, extra = {}) => ({ tool_name: 'Bash', tool_input: { command }, cwd, ...extra });

const DENY = [
  ['force push', bash('git push --force origin main')],
  ['force push -f', bash('git push -f')],
  ['force-with-lease', bash('git push --force-with-lease origin feat')],
  ['짧은 옵션 묶음', bash('git push -uf origin feat')],
  ['+refspec', bash('git push origin +feat:feat')],
  ['push --no-verify', bash('git push --no-verify')],
  ['commit --no-verify', bash('git commit --no-verify -m x -- a.ts')],
  ['auto-merge', bash('gh pr merge 12 --auto --squash')],
  ['ast-grep -U', bash("ast-grep run -p 'foo($A)' -r 'bar($A)' -U")],
  ['ast-grep --update-all', bash('sg run -p x --update-all')],
  ['paseo archive', bash('paseo archive abc123')],
  ['~/.claude 경로 없는 commit', bash('git commit -m "x"', `${H}/.claude`)],
  ['sharedTrees 레포 commit -a', bash('git commit -am "x" -- a.ts', `${H}/repos/notes`)],
  ['sharedTrees 레포 commit --all', bash('git commit --all -m x', `${H}/repos/notes/sub`)],
  ['git -C 로 ~/.claude', bash('git -C ~/.claude commit -m x')],
  ['cd 뒤 commit', bash('cd ~/.claude && git add a && git commit -m "x"')],
  ['-- 뒤 경로 없음', bash('git commit -m x --', `${H}/.claude`)],
  ['명령 연결 뒤 force', bash('git fetch && git push -f')],
  ['줄 이음 뒤 force', bash('git push \\\n  --force origin x')],
  ['큰따옴표 안 아포스트로피 뒤 force', bash(`git commit -m "don't" -- f && git push --force origin 'x'`)],
  ['서브에이전트 commit', bash('git commit -m x -- a.ts', PRODUCT, { agent_id: 'a1' })],
  ['서브에이전트 push', bash('git push origin feat', PRODUCT, { agent_id: 'a1' })],
  ['서브에이전트 PR', bash('gh pr create --fill', PRODUCT, { agent_id: 'a1' })],
  ['큰 heredoc 뒤 force', bash(`cat <<EOF > f\n${'x'.repeat(300).concat('\n').repeat(20000)}EOF\ngit push --force`)],
  ['닫히지 않은 heredoc 의 force', bash("cat <<EOF\ngit push -f")],
  ['Agent 접두 없음', { tool_name: 'Agent', tool_input: { subagent_type: 'code-locator', description: '위치 찾기' } }],
  ['Agent 접두 불일치', { tool_name: 'Agent', tool_input: { subagent_type: 'code-locator', description: '[web-researcher] 조사' } }],
];

const ALLOW = [
  ['일반 push', bash('git push origin feat')],
  ['push -u', bash('git push -u origin feat')],
  ['메시지 안 --force', bash('git commit -m "--force 옵션 설명" -- a.ts')],
  ['heredoc 안 --no-verify', bash("git commit -F - -- a.ts <<'EOF'\n--no-verify 를 쓰지 않음\nEOF")],
  ['$(cat heredoc) 메시지', bash(`git commit -m "$(cat <<'EOF'\npush -f 금지\nEOF\n)" -- a.ts`, `${H}/.claude`)],
  ['<<- 와 "따옴표" heredoc', bash('git commit -F - -- a.ts <<-"END"\n\tgit push -f\n\tEND')],
  ['이름을 줄여 맞는 heredoc(JS 백트래킹)', bash('cat <<EOFX\ngit push -f\nEOF done')],
  ['제품 레포 경로 없는 commit', bash('git commit -m x')],
  ['~/.claude 경로 지정 commit', bash('git commit -m "x" -- hooks/a.js', `${H}/.claude`)],
  ['gh pr merge 수동', bash('gh pr merge 12 --squash')],
  ['ast-grep 미리보기', bash("ast-grep run -p 'foo' -l ts")],
  ['paseo 다른 명령', bash('paseo ls')],
  ['문자열 안 paseo archive', bash('echo "paseo archive 금지"')],
  ['사용자 요청 우회', bash('GIT_GUARD_OK=1 git push --force-with-lease')],
  ['Agent 접두 맞음', { tool_name: 'Agent', tool_input: { subagent_type: 'code-locator', description: '[code-locator] 위치 찾기' } }],
  ['Agent 기본 타입', { tool_name: 'Agent', tool_input: { description: '[general-purpose] 조사' } }],
  ['다른 도구', { tool_name: 'Read', tool_input: { file_path: '/x' } }],
  ['서브에이전트 읽기 git', bash('git log --oneline -5', PRODUCT, { agent_id: 'a1' })],
];

for (const [name, input] of DENY) test(`거부: ${name}`, () => assert.ok(check(input), name));
for (const [name, input] of ALLOW) test(`통과: ${name}`, () => assert.equal(check(input), null, name));
test('설정이 없으면 서비스 설정 폴더만 같이 쓰는 트리로 본다', () => {
  const home = tempHome();
  const commit = (cwd) => denyReason(hook('pre-tool-use', bash('git commit -m x', cwd), { home }));
  assert.equal(commit(`${home}/repos/notes`), null);
  assert.ok(commit(`${home}/.claude`));
});
