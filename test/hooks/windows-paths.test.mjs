// 막는 훅이 Windows 경로를 어떻게 적어도 같은 것으로 보는지. C:\a, C:/a, Git Bash 의 /c/a, 대소문자가 다른 것은 모두 한 파일이다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOME, ONLY_WINDOWS, PROFILE_HOOKS, blockReason, configure, denyReason, fakePaseo, hook, tempHome } from './helper.mjs';

const call = (tool_name, tool_input, extra = {}, options) => denyReason(hook('pre-tool-use', { tool_name, tool_input, cwd: 'C:\\', ...extra }, options));
const bash = (command, cwd = 'C:\\', options) => call('Bash', { command }, { cwd }, options);
/** 한 경로를 적는 방법들. path 는 `C:\…` 꼴이다. */
const forms = (path) => {
  const slashed = path.replaceAll('\\', '/');
  return [path, slashed, `/${path[0].toLowerCase()}${slashed.slice(2)}`, path[0].toLowerCase() + path.slice(1), path.toUpperCase(), `\\\\?\\${path}`];
};
const git = (...args) => execFileSync('git', args, { env: { ...process.env, HOME } });

test('시크릿 파일은 경로를 어떻게 적어도 막는다', ONLY_WINDOWS, () => {
  const names = ['.env', '.env.local', 'apps\\x\\.env.production', '.aws\\credentials', '.ssh\\id_ed25519', 'privkey.pem'];
  for (const path of names.flatMap((name) => forms(`C:\\a b\\${name}`))) {
    assert.match(call('Read', { file_path: path }), /secret-guard/, path);
    assert.ok(call('Grep', { pattern: 'x', path }), path);
    for (const command of [`cat "${path}"`, `head -5 '${path}' | cut -d= -f2`, `grep KEY "${path}"`, `cd /c/a && tail -n 3 "${path}" 2>&1`]) assert.ok(bash(command), command);
  }
});
test('이름의 대소문자나 끝을 바꿔 같은 시크릿 파일을 열어도 막는다', ONLY_WINDOWS, () => {
  for (const name of ['.ENV', '.Env', '.Env.Local', '.env.', '.env::$DATA', 'C:.env', '..\\.env', '.\\.ENV', '~\\.AWS\\Credentials']) {
    assert.ok(call('Read', { file_path: name }), name);
    assert.ok(bash(`cat '${name}'`), name);
  }
});
test('실행 파일 이름으로 불러도 막는다', ONLY_WINDOWS, () => {
  for (const command of ['cat.exe .env', 'CAT .env', 'more.com .env', '"C:\\Program Files\\Git\\usr\\bin\\cat.exe" .env', 'findstr KEY .env']) assert.ok(bash(command), command);
});
test('견본·공개키와 값이 나오지 않는 명령은 Windows 경로로 적어도 통과한다', ONLY_WINDOWS, () => {
  for (const path of ['.env.example', '.ENV.EXAMPLE', '.ssh\\id_ed25519.pub', 'cert.pem', 'src\\env.ts'].flatMap((name) => forms(`C:\\a\\${name}`))) assert.equal(call('Read', { file_path: path }), null, path);
  for (const command of ['cp "C:\\a\\.env" "C:\\b\\.env"', `grep -oE '^[A-Z_]+=' "C:\\a\\.env"`, 'cat "C:\\a\\.env" > /tmp/x']) assert.equal(bash(command), null, command);
});

test('worktree-guard 는 원본 체크아웃을 경로를 어떻게 적어도 막고 워크트리는 통과시킨다', ONLY_WINDOWS, () => {
  const home = configure(tempHome());
  const repo = join(home, 'repos', 'acme-web');
  git('init', '-q', repo);
  writeFileSync(join(repo, '.gitignore'), 'CLAUDE.local.md\n');
  const edit = (file_path, cwd = 'C:\\') => call('Edit', { file_path }, { cwd }, { home });
  for (const path of forms(join(repo, 'src\\a.ts'))) assert.ok(edit(path), path);
  assert.ok(edit('src\\a.ts', repo));
  assert.ok(edit('..\\acme-web\\a.ts', join(home, 'repos', 'other')));
  assert.ok(edit(join(repo, 'src\\a.ts').slice(2)), '드라이브를 뺀 경로');
  for (const path of forms(join(repo, '.claude\\worktrees\\x\\a.ts'))) assert.equal(edit(path), null, path);
  assert.equal(edit(join(repo, 'CLAUDE.local.md')), null);
});
test('git-guard 는 따옴표 안의 Windows 경로도 어느 트리인지 본다', ONLY_WINDOWS, () => {
  const home = configure(join(tempHome(), 'a b'));
  const tree = join(home, 'repos', PROFILE_HOOKS.sharedTrees[0].split('/').pop());
  for (const path of [...forms(join(home, '.claude')), ...forms(tree)]) {
    assert.ok(bash(`cd "${path}" && git commit -m x`, 'C:\\', { home }), path);
    assert.ok(bash(`git -C "${path}" commit -am "x"`, 'C:\\', { home }), path);
    assert.ok(bash('git commit -m x', path, { home }), path);
    assert.equal(bash(`cd "${path}" && git commit -m "x" -- a.md`, 'C:\\', { home }), null, path);
  }
  assert.equal(bash(`cd "${join(home, 'repos', 'acme-web')}" && git commit -m x`, 'C:\\', { home }), null);
});
test('git-guard 는 명령을 확장자나 폴더와 함께 적어도 알아본다', ONLY_WINDOWS, () => {
  for (const command of [
    'git.exe push --force', '/mingw64/bin/git push --force', '"C:\\Program Files\\Git\\cmd\\git.exe" push --force', 'git fetch && "C:/Program Files/Git/cmd/git.exe" push -f', 'GIT_EXEC_PATH=/x/git git push -f',
    'paseo.cmd archive a', '~/.local/bin/paseo.cmd archive a', '"$HOME/.local/bin/paseo.cmd" archive a', '"$HOME"/.local/bin/paseo.cmd archive a',
  ])
    assert.ok(bash(command), command);
  for (const command of ['"C:\\Program Files\\Git\\cmd\\git.exe" push origin feat', '~/.local/bin/paseo.cmd ls', 'echo "git push --force"', 'ls ~/repos/git']) assert.equal(bash(command), null, command);
});
test('git-guard 는 공백을 백슬래시로 적은 경로도 따라간다', ONLY_WINDOWS, () => {
  const home = configure(join(tempHome(), 'a b'));
  const path = `/${home[0].toLowerCase()}${home.slice(2).replaceAll('\\', '/').replaceAll(' ', '\\ ')}`;
  for (const command of [`git -C ${path}/x push --force`, `git -C ${path}/.claude commit -m x`, `cd ${path}/.claude && git commit -m x`]) assert.ok(bash(command, 'C:\\', { home }), command);
  assert.equal(bash(`cd ${path}/repos/acme-web && git commit -m x`, 'C:\\', { home }), null);
});
test('dispatch-guard 는 계획 폴더만 통과시킨다', ONLY_WINDOWS, () => {
  const home = tempHome();
  mkdirSync(join(home, '.claude/state/dispatch'), { recursive: true });
  writeFileSync(join(home, '.claude/state/dispatch/d1'), '');
  const edit = (file_path) => call('Edit', { file_path }, { session_id: 'd1' }, { home });
  for (const path of forms(join(home, '.claude\\dispatch\\plan.md'))) assert.equal(edit(path), null, path);
  for (const path of [...forms(join(home, 'repos\\a\\b.ts')), join(home, '.claude\\dispatch\\..\\settings.json')]) assert.ok(edit(path), path);
});
test('verify-guard·worktree-label 은 cd 한 폴더를 따라간다', ONLY_WINDOWS, () => {
  const home = configure(join(tempHome(), 'a b'));
  const repo = join(home, 'repos', 'acme-web');
  git('init', '-q', repo);
  writeFileSync(join(repo, 'pnpm-workspace.yaml'), 'packages: []\n');
  fakePaseo(home, `echo '[{"id":"me","labels":{}}]'\n`);
  const options = { home, env: { PASEO_AGENT_ID: 'me' } };
  for (const path of forms(repo)) {
    assert.match(bash(`cd "${path}" && pnpm lint`, 'C:\\', { home }), /verify-guard/, path);
    assert.match(bash(`git -C "${path}" worktree add ../x`, 'C:\\', options), /acme-web/, path);
  }
});
test('memory-ref 는 Windows 경로로 읽은 메모리도 남긴다', ONLY_WINDOWS, () => {
  const home = tempHome();
  const files = forms(join(home, '.claude\\projects\\C--a\\memory\\x.md')).slice(0, 4);
  for (const file_path of files) call('Read', { file_path }, {}, { home });
  bash(`cat "${files[0]}"`, 'C:\\', { home });
  const lines = readFileSync(join(home, '.claude/memory-dream/refs.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line).file);
  assert.deepEqual(lines, Array(5).fill('C--a/x.md'));
});
test('HOME 이 없으면 USERPROFILE 을 홈으로 본다', ONLY_WINDOWS, () => {
  const home = configure(tempHome());
  assert.ok(call('Bash', { command: 'git commit -m x' }, { cwd: join(home, '.claude') }, { home: '', env: { USERPROFILE: home } }));
});
test('korean-guard 는 Windows 경로를 영어 문장으로 세지 않는다', ONLY_WINDOWS, () =>
  assert.equal(blockReason(hook('stop', { last_assistant_message: '고쳤습니다: C:\\work\\repos\\project\\src\\components\\Button.tsx' })), null));
