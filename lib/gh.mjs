import { execFileSync } from "node:child_process";
import { ghOwner, readAccounts, realGh } from "./accounts.mjs";

function tokenFor(gh, login) {
  try {
    return execFileSync(gh, ["auth", "token", "--hostname", "github.com", "--user", login], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    // 다른 계정으로 대신 부르면 계정이 섞이므로 멈춘다.
    throw new Error(`gh 가 ${login} 계정으로 로그인돼 있지 않습니다. gh auth login 으로 더합니다`);
  }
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
  // 프로세스를 gh 로 바꿔 신호·종료 코드·터미널이 gh 를 바로 부른 것과 같게 한다.
  process.execve(gh, [gh, ...argv], env);
} catch (error) {
  console.error(`gh 래퍼: ${error.message}`);
  process.exitCode = 1;
}
