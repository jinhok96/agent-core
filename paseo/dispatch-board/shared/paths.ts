/*
 * 서버가 준 경로를 화면에 보일 모양으로 다룬다. 화면은 다른 컴퓨터의 서버도 보므로 운영체제가 아니라 경로의 생김새로 Windows 를 가린다.
 * 그 밖의 경로에서는 `\` 가 이름의 글자다.
 */
const isWindows = (path: string) => /^(?:[A-Za-z]:[\\/]|\\\\|~\\)/.test(path);

/** 끝의 구분자를 떼고 폴더와 파일 이름으로 나눈다. */
export const pathParts = (path: string) => (isWindows(path) ? path.replace(/\\/g, "/") : path).replace(/\/+$/, "").split("/");

export const fileName = (path: string) => pathParts(path).pop() ?? "";

/** 워크트리 경로(`…/.claude/worktrees/x`, `…/.paseo/worktrees/…`)는 원래 레포 이름으로 묶는다. */
export const repoName = (cwd: string) => fileName(cwd.split(/[\\/]\.(?:claude|paseo)[\\/]worktrees[\\/]/)[0]) || cwd;

/** 경로 앞의 홈 폴더를 `~` 로 줄인다. */
export const shortHome = (path: string) => path.replace(/^(?:[A-Za-z]:\\Users\\[^\\]+|\/Users\/[^/]+)/, "~");

/** 폴더 안에서의 경로. 폴더 자신은 빈 글, 밖이면 null. Windows 의 경로는 대소문자를 가리지 않는다. */
export function pathWithin(path: string, dir: string): string | null {
  const [inner, outer] = [pathParts(path), pathParts(dir)];
  const same = (a: string | undefined, b: string) => a === b || (isWindows(dir) && a?.toLowerCase() === b.toLowerCase());
  return outer.every((part, i) => same(inner[i], part)) ? inner.slice(outer.length).join("/") : null;
}
