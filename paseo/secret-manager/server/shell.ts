import { childEnv, loginShell, WINDOWS } from "./core/system";
import type { Secret } from "./vault";
import { inJob } from "./windows";

/** command 를 로그인 셸로 돌릴 실행 파일·인자. input 이 있으면 표준 입력으로 넘기고 닫는다. */
export async function shellFor(command: string): Promise<{ file: string; args: string[]; input?: string }> {
  const [file, args] = await loginShell(command);
  return WINDOWS ? inJob(file, args) : { file, args };
}

/** 시크릿을 얹은 자식 프로세스의 환경. */
export function secretEnv(agentEnv: Record<string, string>, secrets: readonly Secret[]): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = WINDOWS ? childEnv(agentEnv) : { ...process.env, ...agentEnv };
  for (const { name, value } of secrets) {
    // Windows 는 이름의 대소문자를 가리지 않아, 대소문자만 다른 기존 값이 시크릿 대신 쓰일 수 있다.
    if (WINDOWS) for (const key of Object.keys(env)) if (key.toUpperCase() === name.toUpperCase()) delete env[key];
    env[name] = value;
  }
  // Git Bash 는 「/」 로 시작하는 값을 경로로 보고 Windows 프로그램에 바꿔 넘긴다. 시크릿은 그대로 넘긴다.
  if (WINDOWS) env.MSYS2_ENV_CONV_EXCL = [env.MSYS2_ENV_CONV_EXCL, ...secrets.map(({ name }) => name)].filter(Boolean).join(";");
  return env;
}
