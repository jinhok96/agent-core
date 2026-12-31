import { execFileSync, spawn } from "node:child_process";
import { ghOwner, readAccounts, realGh } from "./accounts.mjs";

function tokenFor(gh, login) {
  try {
    return execFileSync(gh, ["auth", "token", "--hostname", "github.com", "--user", login], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    // 다른 계정으로 대신 부르면 계정이 섞이므로 멈춘다.
    throw new Error(`gh 가 ${login} 계정으로 로그인돼 있지 않습니다. gh auth login 으로 더합니다`);
  }
}

function fail(error) {
  console.error(`gh 래퍼: ${error.message}`);
  process.exitCode = 1;
}

/** Windows 에는 execve 가 없어 자식으로 띄우고 종료 코드를 잇는다. Ctrl+C 는 콘솔이 gh 에도 보내므로 gh 가 끝나기를 기다린다. */
function run(gh, argv, env) {
  for (const signal of ["SIGINT", "SIGBREAK"]) process.on(signal, () => {});
  spawn(gh, argv, { env, stdio: "inherit" }).on("error", fail).on("exit", (code) => (process.exitCode = code ?? 1));
}

try {
  const gh = realGh();
  const argv = process.argv.slice(2);
  const env = { ...process.env };
  if (!env.GH_TOKEN && !env.GITHUB_TOKEN) {
    const owner = ghOwner(argv);
    const account = owner && readAccounts().get(owner.toLowerCase());
    if (account) env.GH_TOKEN = tokenFor(gh, account.login);
  }
  if (process.platform === "win32") run(gh, argv, env);
  // 프로세스를 gh 로 바꿔 신호·종료 코드·터미널이 gh 를 바로 부른 것과 같게 한다.
  else process.execve(gh, [gh, ...argv], env);
} catch (error) {
  fail(error);
}
