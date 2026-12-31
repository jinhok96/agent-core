import { readFile, realpath } from "node:fs/promises";
import { dirname } from "node:path";
import type { PluginLaunchWrap, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { WINDOWS } from "./core/system";
import { cli, HOME } from "./exec";

/*
 * 워크트리 샌드박스(실험). 작업 폴더가 git 워크트리인 Claude 세션을 sandbox-exec 로 감싸,
 * 그 원본 체크아웃의 작업 파일을 실수로 고치지 못하게 한다. 그 밖(읽기·네트워크·다른 레포·~/.claude·원본 .git·.claude·
 * CLAUDE.local.md 쓰기)은 모두 허용한다. 보안 경계가 아니라 사고 방지용이다: Paseo 터미널은 감싸지 않으므로
 * 사용자가 원본 변경을 원하면 거기서 할 수 있다.
 * sandbox-exec 는 macOS 에만 있어 Windows 에서는 감싸지 않는다. 판단이 애매하면(워크트리가 아님, git 실패, Claude Code 자체 샌드박스가 켜짐 — 중첩 sandbox-exec 는 실패한다) 감싸지 않는다.
 */
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

async function mainCheckoutOf(cwd: string): Promise<string | null> {
  const [gitDir, commonDir] = (await cli("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"]))
    .trim()
    .split("\n");
  if (!gitDir || !commonDir || gitDir === commonDir || !commonDir.endsWith("/.git")) return null;
  return realpath(dirname(commonDir));
}

async function claudeSandboxOn() {
  const settings = await readFile(`${HOME}/.claude/settings.json`, "utf8").catch(() => "{}");
  return (JSON.parse(settings) as { sandbox?: { enabled?: boolean } }).sandbox?.enabled === true;
}

const quote = (path: string) => `"${path.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export async function worktreeSandbox(request: PluginSessionOpenRequest): Promise<{ wrap: PluginLaunchWrap; prompt: string } | null> {
  if (WINDOWS || request.provider !== "claude" || (await claudeSandboxOn())) return null;
  const main = await mainCheckoutOf(request.cwd).catch(() => null);
  if (!main) return null;
  const profile = [
    "(version 1)",
    "(allow default)",
    `(deny file-write* (subpath ${quote(main)}))`,
    `(allow file-write* (subpath ${quote(`${main}/.git`)}) (subpath ${quote(`${main}/.claude`)}) (literal ${quote(`${main}/CLAUDE.local.md`)}))`,
  ].join("");
  const prompt = [
    `이 세션은 워크트리 샌드박스 안에서 돈다. 원본 체크아웃 ${main} 의 작업 파일은 쓸 수 없다(operation not permitted). 원본의 .git·.claude·CLAUDE.local.md 와 그 밖의 경로는 쓸 수 있다.`,
    "원본 경로를 고치려다 막히면 같은 상대 경로의 워크트리 파일을 고친다.",
    "사용자가 원본 체크아웃을 바꾸라고 명시적으로 요청했을 때만 Paseo 터미널(create_terminal → send_terminal_keys)에서 실행한다. 터미널은 샌드박스 밖이다.",
  ].join("\n");
  return { wrap: [SANDBOX_EXEC, "-p", profile], prompt };
}
