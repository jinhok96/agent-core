// 운영체제마다 다른 것을 Node 스크립트에 준다. Windows 가 아니면 늘 쓰던 그대로다.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

export const WINDOWS = process.platform === 'win32';

/** Windows 의 프로세스 목록. 인자와 결과는 agent-core 의 bin/win-procs.rs 머리에 있다. */
export const winProcs = (...args) => JSON.parse(execFileSync(join(homedir(), '.local/share/agent-core/bin/win-procs.exe'), args, { encoding: 'utf8', maxBuffer: 1 << 26 }));

/** 셸 스크립트를 자식으로 띄우는 [명령, 인자]. Windows 는 .sh 를 바로 실행하지 못하고, PATH 의 bash 는 WSL 것일 수 있어 git 이 설치된 자리에서 찾는다. */
export function shellScript(path, args) {
  if (!WINDOWS) return [path, args];
  const given = process.env.CLAUDE_CODE_GIT_BASH_PATH;
  const bash = given && existsSync(given) ? given : resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../bin/bash.exe');
  return [bash, [path, ...args]];
}

/** 이 컴퓨터의 Chrome. Windows 는 설치한 방식마다 자리가 다르고, 없으면 늘 있는 Edge(같은 엔진)를 쓴다. */
export function chromePath() {
  if (!WINDOWS) return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
  const paths = ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'].flatMap((name) => roots.map((root) => join(root, name)));
  return paths.find((path) => existsSync(path)) ?? paths[0];
}

/** agent-browser 를 띄울 실행 파일. npm 이 Windows 에 두는 .cmd 는 자식으로 바로 띄울 수 없고 따옴표나 % 가 든 인자가 깨져, 패키지 안의 .exe 를 찾는다. */
export function agentBrowserPath() {
  if (!WINDOWS) return 'agent-browser';
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  // 0.43 부터 플랫폼 패키지에 있고, 그 패키지가 빠졌거나 옛 버전이면 bin/ 에 있다.
  const inPackage = ['node_modules/@agent-browser/cli-win32-x64-msvc/bin/agent-browser.exe', 'bin/agent-browser-win32-x64.exe'];
  const paths = dirs.flatMap((dir) => [join(dir, 'agent-browser.exe'), ...['node_modules/agent-browser', 'node_modules'].flatMap((root) => inPackage.map((file) => join(dir, root, file)))]);
  return paths.find((path) => existsSync(path)) ?? 'agent-browser';
}
