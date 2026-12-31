/** 「실행」을 다는 코드 블록 언어. */
export const SHELL_LANGUAGES = ["bash", "sh", "zsh", "shell", "shellscript", "console", "shell-session", "shellsession", "terminal"];

/** 「$ 」 프롬프트가 붙은 예시는 명령 줄(과 「\」 로 이어진 줄)만 남긴다. 나머지는 출력이다. */
export function commandOf(code: string): string {
  const lines = code.replace(/\r\n/g, "\n").trim().split("\n");
  if (!/^\s*[$%] /.test(lines[0])) return lines.join("\n");
  const kept: string[] = [];
  let continued = false;
  for (const line of lines) {
    const prompt = line.match(/^\s*[$%] (.*)$/);
    if (!prompt && !continued) continue;
    const text = prompt ? prompt[1] : line.replace(/^> /, "");
    kept.push(text);
    continued = text.endsWith("\\");
  }
  return kept.join("\n");
}
