import type { PluginAttachmentItem } from "@getpaseo/plugin";
import type { Run } from "./contracts.ts";

/** 세션에 넘길 출력 길이. 넘치면 원인이 주로 적히는 끝쪽을 남긴다. */
const LIMIT = 20_000;

export function resultItem(run: Run, output: string): PluginAttachmentItem {
  const cut = output.length > LIMIT;
  const fence = "`".repeat(Math.max(2, ...[...(run.place.code + output).matchAll(/`+/g)].map((m) => m[0].length)) + 1);
  const status = run.exit === 130 ? "중지함(종료 코드 130)" : `종료 코드 ${run.exit}`;
  const command = run.place.code.trim().split("\n")[0];
  return {
    id: `${run.id}-${Date.now()}`,
    identifier: "실행 결과",
    title: command.length > 40 ? `${command.slice(0, 40)}…` : command,
    url: `https://run-result.invalid/${run.id}`,
    text: [
      `사용자가 코드 블록을 직접 실행한 결과입니다. 폴더 ${run.cwd}, ${status}.`,
      `${fence}sh\n${run.place.code}\n${fence}`,
      output ? `출력${cut ? `(길어서 끝 ${LIMIT}자만)` : ""}:\n${fence}\n${output.slice(-LIMIT)}\n${fence}` : "출력은 없었습니다.",
    ].join("\n\n"),
    resourceType: "run-result",
  };
}
