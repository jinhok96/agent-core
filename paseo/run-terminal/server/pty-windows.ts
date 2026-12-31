import { spawnProcess } from "@getpaseo/plugin/server";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { paseoHome } from "./core/data-path";
import { childEnv, loginShell } from "./core/system";
import { attach, type OpenPty } from "./pty.ts";

/** 이 플러그인이 설치된 폴더. 서버는 번들로 돌아 자기 폴더를 모르므로 데몬의 config.json 에서 찾는다. */
async function pluginDir(server: { readonly dataDir: string }) {
  const config = JSON.parse(await readFile(join(paseoHome(server), "config.json"), "utf8")) as { plugins?: Record<string, { path?: string }> };
  const dir = config.plugins?.["run-terminal"]?.path;
  if (!dir) throw new Error("Paseo 설정에서 run-terminal 플러그인의 폴더를 찾지 못했습니다");
  return dir;
}

/**
 * command 를 ConPTY 로 여는 openPty. Git Bash 를 로그인·대화형으로 띄워 .bashrc 의 PATH·함수·별칭을 쓴다.
 * node-pty 는 여는 데 실패하면 잡을 수 없는 예외를 내기도 해서, 플러그인이 아니라 따로 띄운 Node 에서 부른다.
 */
export async function windowsPty(server: { readonly dataDir: string }, command: string): Promise<OpenPty> {
  const helper = join(await pluginDir(server), "terminal/windows-pty.cjs");
  const [bash, [, script]] = await loginShell(command);
  return ({ cwd, cols, rows, env }, on) =>
    attach(
      // process.execPath 는 데몬처럼 Node 로 도는 Electron 일 수 있다.
      spawnProcess(process.execPath, [helper, String(cols), String(rows), bash, "-lic", script], {
        cwd,
        env: childEnv({ TERM: "xterm-256color", COLORTERM: "truecolor", ...env, ELECTRON_RUN_AS_NODE: "1" }),
        stdio: "pipe",
      }),
      on,
    );
}
