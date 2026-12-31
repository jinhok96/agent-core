import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { hook, denyReason, tempHome } from './helper.mjs';

const call = (tool_name, tool_input, extra = {}) => denyReason(hook('pre-tool-use', { tool_name, tool_input, cwd: '/', ...extra }));
const bash = (command) => call('Bash', { command });

test('시크릿 파일을 여는 Read 는 거부(서브에이전트 포함)', () => {
  assert.match(call('Read', { file_path: '/a/.env' }), /secret-guard/);
  for (const p of ['/a/apps/x/.env.local', '/a/.env.production', '/h/.aws/credentials', '/h/.ssh/id_ed25519', '/a/privkey.pem'])
    assert.ok(call('Read', { file_path: p }, { agent_id: 'sub' }), p);
  assert.ok(call('Grep', { pattern: 'X', path: '/a/.env' }));
});
test('이름의 대소문자를 바꿔 같은 시크릿 파일을 열어도 거부', () => {
  for (const name of ['.ENV', '/a/.Env', '/a/.Env.Local', '/a/.env.PRODUCTION', '~/.AWS/Credentials', '~/.ssh/ID_ED25519', '/a/PrivKey.PEM']) {
    assert.match(call('Read', { file_path: name }), /secret-guard/, name);
    assert.ok(call('Grep', { pattern: 'x', path: name }), name);
    assert.ok(bash(`cat '${name}'`), name);
  }
  for (const c of ["grep -oE '^[A-Z_]+=' .ENV", 'cp .ENV ../wt/.ENV', 'cat .ENV > /tmp/x', 'rg ENV src']) assert.equal(bash(c), null, c);
});
test('견본·공개키·이름만 비슷한 파일은 통과', () => {
  for (const p of ['/a/.env.example', '/a/.env.local.sample', '/h/.ssh/id_ed25519.pub', '/a/cert.pem', '/a/src/env.ts', '/a/.envrc.md'])
    assert.equal(call('Read', { file_path: p }), null, p);
});
test('내용이 화면에 나오는 Bash 는 거부', () => {
  for (const c of ['cat .env', 'cd /a && head -5 apps/x/.env.local', 'cat "/a/.env" | cut -d= -f2', 'grep API_KEY .env', 'rg -n TOKEN .env.production', 'sed -n 1,5p .env', 'cat .env 2>/dev/null', 'cat .env 2>&1', 'cat \\\n.env', 'tail ~/.aws/credentials'])
    assert.ok(bash(c), c);
});
test('값이 화면에 나오지 않는 Bash 는 통과', () => {
  for (const c of [
    "grep -o '^PORT=' ~/repos/x/.env", "grep -oE '^[A-Z_]+=' .env", 'grep -c . .env', "sed 's/=.*//' .env",
    "grep '^NEXT_PUBLIC_' apps/client/.env.local > $W/.env.local", 'cp .env.local ../wt/.env.local', 'cat a.txt >> .env',
    "cat > .env <<'EOF'\nA=1\nEOF", 'node --env-file=.env x.mjs', 'ls -la .env', 'cat .env.example', "rg -n '.env' src", 'rg "see .env file" src', 'git add .gitignore && cat README.md',
  ])
    assert.equal(bash(c), null, c);
});
test('설정이 없거나 비었거나 깨져도 막는다', () => {
  for (const config of [null, '', '{}', '{not json', '[]', '{"sharedTrees":1,"hints":[{"name":"x","pattern":"(","tools":[]}]}']) {
    const home = tempHome();
    mkdirSync(`${home}/.claude/hooks`, { recursive: true });
    if (config !== null) writeFileSync(`${home}/.claude/hooks/config.json`, config);
    const read = (tool_name, tool_input) => denyReason(hook('pre-tool-use', { tool_name, tool_input, cwd: '/' }, { home }));
    assert.match(read('Read', { file_path: '/a/.env' }), /secret-guard/, String(config));
    assert.match(read('Bash', { command: 'cat .env' }), /secret-guard/, String(config));
  }
});
