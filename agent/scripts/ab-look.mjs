#!/usr/bin/env node
// 화면에서 어긋나 보이는 것과, 조작하는 동안 튀거나 깜빡인 것을 agent-browser 세션에서 찾아 글로 낸다.
// `browser` 도구의 ["audit"]·["watch",…] 와 같은 점검이다. 페이지에서 돌릴 코드는 Paseo 플러그인 ab-browser 가 ~/.agent-browser/paseo/page-js/ 에 내보낸다.
//
// 쓰기: ab-look.mjs <세션|-> audit                 지금 화면과 390·844·1440px, 반대 테마, 앞서 본 다른 화면까지(개발 화면만, 5초쯤)
//       ab-look.mjs <세션|-> watch <명령…>          그 명령(click·press·drag…)을 하는 동안. 예: ab-look.mjs f12 watch click '[role=tab]'
// 세션 자리에 - 를 쓰면 이 셸의 기본 세션(Paseo 안에서는 사용자 브라우저 탭)이다.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { agentBrowserPath } from './host.mjs';

const DIR = `${homedir()}/.agent-browser/paseo/page-js`;
export const hasPageJs = () => existsSync(`${DIR}/walk.js`);

/** ab(args, input) 은 그 세션에서 agent-browser 를 돌려 출력을 돌려주는 함수. */
const evalJs = (ab, name) => {
  const line = ab(['eval', '--stdin'], readFileSync(`${DIR}/${name}.js`, 'utf8')).split('\n').find((l) => l.startsWith('"'));
  return line ? JSON.parse(line) : '';
};
/** 지금 상태 그대로 페이지 끝까지 본 줄들. */
export const oddLines = (ab) => JSON.parse(evalJs(ab, 'walk') || '[]');
/** 명령을 하는 동안 지켜본 줄들. 페이지가 새로 열리면 null. */
export const watched = (ab, args) => {
  ab(['eval', '--stdin'], readFileSync(`${DIR}/watch.js`, 'utf8'));
  ab(args);
  const got = evalJs(ab, 'watch-end');
  return got ? JSON.parse(got).lines : null;
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [session, what, ...args] = process.argv.slice(2);
  if (!session || !(what === 'audit' || (what === 'watch' && args.length))) {
    console.error("쓰기: ab-look.mjs <세션|-> audit | ab-look.mjs <세션|-> watch <명령…>");
    process.exit(2);
  }
  if (!hasPageJs()) {
    console.error(`${DIR} 가 없습니다. Paseo 플러그인 ab-browser 가 켜져 있어야 합니다.`);
    process.exit(1);
  }
  const base = session === '-' ? [] : ['--config', `${homedir()}/.agent-browser/config.json`, '--session', session];
  const ab = (a, input) => execFileSync(agentBrowserPath(), [...base, ...a], { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
  try {
    if (what === 'watch') {
      const lines = watched(ab, args);
      console.log(lines === null ? '조작하는 동안 페이지가 새로 열려 지켜보지 못했습니다.' : lines.length ? lines.map((l) => `- ${l}`).join('\n') : '튀거나 깜빡이거나 밀린 것이 없습니다.');
    } else {
      const parts = JSON.parse(evalJs(ab, 'audit') || '[]');
      const found = parts.filter((p) => p.lines.length);
      console.log(found.length ? `어긋나 보이는 것입니다. 일부러 그렇게 둔 것이면 두고, 나머지를 고칩니다. 뒤의 것에는 앞에 없던 것만 적습니다.\n${found.map((p) => `## ${p.at}\n${p.lines.slice(0, 15).map((l) => `- ${l}`).join('\n')}`).join('\n')}` : `어긋난 것을 찾지 못했습니다. 본 것: ${parts.map((p) => p.at).join(', ') || '없음(페이지가 열려 있지 않음)'}`);
      const shut = parts.filter((p) => p.shut);
      if (shut.length) console.log(`따로 열리지 않아 보지 못한 것: ${shut.map((p) => p.at).join(', ')}`);
    }
  } catch (e) {
    console.error((e.stderr?.toString() || e.message).trim().slice(0, 400));
    process.exit(1);
  }
}
