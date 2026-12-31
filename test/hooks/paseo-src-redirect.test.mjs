import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WINDOWS } from '../../lib/platform.mjs';
import { HOME, ONLY_WINDOWS, hook, denyReason } from './helper.mjs';

const APP = '/Applications/Paseo.app/Contents';
const FILES = WINDOWS ? `${HOME}/AppData/Local/Programs/Paseo/resources` : `${APP}/Resources`;
const bash = (command) => denyReason(hook('pre-tool-use', { tool_name: 'Bash', tool_input: { command } }));

test('번들 안 검색·읽기는 거부', () => {
  assert.match(bash(`rg -n foo ${FILES}/app-dist`), /paseo-src/);
  assert.ok(bash(`cat ${FILES}/a.js`));
  assert.ok(bash(`cd /x; grep foo ${FILES}/b.js`));
});
test('asar 추출은 거부', () => {
  assert.ok(bash('npx @electron/asar extract app.asar /tmp/x'));
  assert.ok(bash('asar list app.asar'));
});
test('버전 확인·목록 보기·정적 서버는 통과', () => {
  assert.equal(bash(`defaults read ${APP}/Info.plist CFBundleShortVersionString`), null);
  assert.equal(bash(`grep -A1 Version ${APP}/Info.plist`), null);
  assert.equal(bash(`ls ${FILES}`), null);
  assert.equal(bash(`cd ${FILES}/app-dist && python3 -m http.server 8000`), null);
});
test('번들과 무관한 명령은 통과', () => assert.equal(bash('rg -n asar src/'), null));
test('번들 하위 경로가 아닌 문자열만 든 분석 명령은 통과', () => {
  assert.equal(bash(`grep -l "Paseo.app/Contents" *.md`), null);
  assert.equal(bash(`python3 - <<'EOF'\nprint('Paseo.app/Contents')\nEOF`), null);
});
test('Windows 의 설치 폴더는 어떻게 적어도 거부하고, 버전은 CLI 로 보게 한다', ONLY_WINDOWS, () => {
  for (const path of [`${HOME}\\AppData\\Local\\Programs\\Paseo\\resources\\app.asar`, 'c:/program files/paseo/resources/app.asar', '/c/Program\\ Files/Paseo/resources/app.asar'])
    assert.match(bash(`grep -a foo "${path}"`), /paseo\.cmd --version/, path);
  assert.equal(bash('rg -n foo ~/repos/paseo/resources'), null);
});
