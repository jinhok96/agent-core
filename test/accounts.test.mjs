import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { ghOwner, ownerOf } from "../lib/accounts.mjs";
import { WINDOWS, gitBash, slash } from "../lib/platform.mjs";
import { buildTools } from "../lib/windows.mjs";
import { REPO, script } from "./fakes.mjs";

for (const key of Object.keys(process.env)) if (/^(GIT|GH)_|^GITHUB_TOKEN$/.test(key)) delete process.env[key];

const ACME = { owners: ["Acme", "acme-labs"], login: "acme-bot", name: "Acme Bot", email: "bot@example.com" };
const ME = { owners: ["octo"], login: "octo", name: "octo", email: "octo@example.org" };

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "agent-core-accounts-"));
  t.after(() => {
    process.chdir(REPO); // Windows 는 지금 폴더를 지우지 못한다.
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); // 방금 끝난 실행 파일은 잠깐 잠겨 있다.
  });
  for (const [name, account] of [["work", ACME], ["home", ME]]) {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, "profile.json"), JSON.stringify({ accounts: [account] }));
  }
  writeFileSync(join(dir, "config.json"), JSON.stringify({ profiles: [join(dir, "work"), join(dir, "home")] }));
  const env = { ...process.env, AGENT_CORE_CONFIG: join(dir, "config.json"), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  const repo = (name, url, account) => {
    const path = join(dir, name);
    execFileSync("git", ["init", "-q", "-b", "main", path]);
    const git = (...args) => spawnSync("git", ["-C", path, ...args], { encoding: "utf8", env });
    git("remote", "add", "origin", url);
    git("config", "user.name", account.name);
    git("config", "user.email", account.email);
    git("config", "core.hooksPath", join(REPO, ".githooks/profile"));
    return { path, git };
  };
  return { dir, env, repo };
}

test("주소에서 소유자를 읽는다", () => {
  for (const url of ["https://github.com/octo/r.git", ["https://user", "github.com/octo/r"].join("@"), "git@github.com:octo/r.git", "ssh://git@github.com/octo/r", "ssh://git@ssh.github.com:443/octo/r.git", "git@github.com-octo:octo/r.git"])
    assert.equal(ownerOf(url), "octo", url);
  for (const url of [undefined, "https://gitlab.com/octo/r", "https://github.com/octo", "/tmp/octo/r"]) assert.equal(ownerOf(url), undefined, url);
});

test("gh 명령이 다루는 레포의 소유자를 고른다", (t) => {
  const { repo } = setup(t);
  const { path, git } = repo("r", "https://github.com/octo/r.git", ME);
  process.chdir(path);
  const cases = {
    octo: ["pr list", "pr create -f", "api graphql -f query=x", "api repos/{owner}/{repo}/pulls", "pr create --body https://github.com/acme/r", "pr create --title x --body -Release", "repo create new", "project list --owner @me", "pr close 5 -c https://github.com/acme/r/pull/1", "repo create new -p acme/tmpl", "repo fork acme/r --org octo", "repo create new --private --source ./a/b", "repo create new --private -s pkg/app", "repo list --limit 100", "repo deploy-key add keys/id.pub", "repo sync --source acme/r octo/r"],
    acme: ["pr list -R acme/r", "pr create -f -R acme/r", "pr list -Racme/r", "issue list --repo=github.com/acme/r", "pr view https://github.com/acme/r/pull/1", "api repos/acme/r/pulls", "api -X POST /repos/acme/r/issues -f title=x", "repo view acme/r", "repo clone acme/r -- --depth 1", "repo list acme", "project list --owner acme", "api https://api.github.com/repos/acme/r/issues -f title=x", "api --paginate orgs/acme/repos", "api --allow-escape-sequences repos/acme/r/actions/jobs/1/logs", "secret set X -o acme", "pr create -fR acme/r", "pr merge -s https://github.com/acme/r/pull/1", "pr view -c https://github.com/acme/r/pull/1", "pr view --web https://github.com/acme/r/pull/1", "repo fork acme/r --clone"],
    none: ["", "auth status", "auth switch", "--version", "pr list -R git.example.com/acme/r"],
  };
  for (const [owner, commands] of Object.entries(cases))
    for (const command of commands) assert.equal(ghOwner(command.split(" ").filter(Boolean), {}), owner === "none" ? undefined : owner, command);
  assert.equal(ghOwner(["pr", "list"], { GH_REPO: "acme/r" }), "acme");
  assert.equal(ghOwner(["api", "graphql", "-f", "query=query { x }"], { GH_REPO: "acme/r" }), "acme");
  assert.equal(ghOwner(["pr", "list"], { GH_HOST: "git.example.com" }), undefined);

  git("remote", "add", "upstream", "git@github.com:acme/r.git");
  assert.equal(ghOwner(["pr", "list"], {}), "acme", "gh 처럼 upstream 을 먼저 본다");
  git("config", "remote.origin.gh-resolved", "base");
  assert.equal(ghOwner(["pr", "list"], {}), "octo", "gh repo set-default 를 따른다");
});

test("래퍼는 맞는 계정의 토큰만 넣고, 모르는 레포와 이미 정한 토큰은 그대로 둔다", (t) => {
  const { dir, env, repo } = setup(t);
  mkdirSync(join(dir, "real"));
  script(
    join(dir, "real/gh"),
    `#!/bin/sh
if [ "$1 $2" = "auth token" ]; then
  for last; do :; done
  [ "$last" = octo ] || [ "$last" = acme-bot ] || exit 1
  echo "token-of-$last"; exit
fi
echo "\${GH_TOKEN:-active} $*"; exit 7
`,
  );
  let bin = join(REPO, "bin");
  if (WINDOWS) {
    // 설치된 모습 그대로 두고 gh.exe 를 실제로 빌드한다.
    const share = join(dir, "share");
    for (const path of ["bin/shim.rs", "bin/win-procs.rs", "bin/agent-task.rs", "lib/gh.mjs", "lib/accounts.mjs"]) cpSync(join(REPO, path), join(share, path));
    buildTools(share, []);
    bin = join(share, "bin");
  }
  const PATH = [bin, join(dir, "real"), process.env.PATH].join(delimiter);
  const gh = (cwd, args, extra = {}) => spawnSync("gh", args, { cwd, encoding: "utf8", env: { ...env, PATH, ...extra } });
  const mine = repo("mine", "https://github.com/octo/r.git", ME).path;
  const work = repo("work-repo", "https://github.com/acme-labs/r.git", ACME).path;
  const other = repo("other", "https://github.com/someone/r.git", ME).path;

  const first = gh(mine, ["pr", "view", "a b"]);
  assert.deepEqual([first.stdout, first.stderr, first.status], ["token-of-octo pr view a b\n", "", 7]);
  assert.equal(gh(work, ["pr", "list"]).stdout, "token-of-acme-bot pr list\n");
  assert.equal(gh(work, ["pr", "list", "-R", "octo/r"]).stdout, "token-of-octo pr list -R octo/r\n");
  assert.equal(gh(other, ["pr", "list"]).stdout, "active pr list\n");
  assert.equal(gh(mine, ["auth", "status"]).stdout, "active auth status\n");
  assert.equal(gh(mine, ["pr", "list"], { GH_TOKEN: "given" }).stdout, "given pr list\n");

  writeFileSync(join(dir, "home/profile.json"), JSON.stringify({ accounts: [{ ...ME, login: "gone" }] }));
  const missing = gh(mine, ["pr", "list"]);
  assert.deepEqual([missing.stdout, missing.status], ["", 1], "로그인하지 않은 계정이면 다른 계정으로 대신 부르지 않는다");
  assert.match(missing.stderr, /gone 계정으로 로그인/);

  if (!WINDOWS) return;
  // 어느 셸에서 불러도 래퍼가 걸리고 종료 코드가 이어진다.
  for (const [shell, args] of [["cmd", ["/d", "/c", "gh pr list"]], ["powershell", ["-NoProfile", "-Command", "gh pr list; exit $LASTEXITCODE"]], [gitBash(), ["-c", "gh pr list"]]]) {
    const result = spawnSync(shell, args, { cwd: work, encoding: "utf8", env: { ...env, PATH } });
    assert.deepEqual([result.stdout.trim(), result.status], ["token-of-acme-bot pr list", 7], `${shell}: ${result.stderr}`);
  }
  const piped = spawnSync("gh", ["auth", "token", "--user", "octo"], { cwd: mine, encoding: "utf8", input: "x", env: { ...env, PATH } });
  assert.equal(piped.stdout, "token-of-octo\n");
});

test("Windows 의 래퍼를 강제로 끄면 진짜 gh 도 끝난다", { skip: !WINDOWS && "다른 운영체제에서는 프로세스가 gh 로 바뀐다" }, async (t) => {
  const { dir, env, repo } = setup(t);
  mkdirSync(join(dir, "real"));
  cpSync(process.execPath, join(dir, "real/gh.exe"));
  const share = join(dir, "share");
  for (const path of ["bin/shim.rs", "bin/win-procs.rs", "bin/agent-task.rs", "lib/gh.mjs", "lib/accounts.mjs"]) cpSync(join(REPO, path), join(share, path));
  buildTools(share, []);
  const cwd = repo("other", "https://github.com/someone/r.git", ME).path;
  const child = spawn(join(share, "bin/gh.exe"), ["-e", "console.log('started'); setTimeout(() => {}, 60_000)"], { cwd, env: { ...env, PATH: [join(share, "bin"), join(dir, "real"), process.env.PATH].join(delimiter) }, stdio: ["ignore", "pipe", "inherit"] });
  await once(child.stdout, "data");
  const killed = Date.now();
  child.kill();
  // 자손이 살아 있으면 출력 파이프가 닫히지 않는다.
  await once(child, "close");
  assert.ok(Date.now() - killed < 10_000, "자손이 남았다");
});

test("작성자나 커미터가 레포 소유자의 계정과 다르면 커밋과 푸시를 막는다", (t) => {
  const { dir, env, repo } = setup(t);
  const { git } = repo("r", "https://github.com/octo/r.git", ME);
  const commit = (...args) => git(...args.slice(0, -1), "commit", "-q", "--allow-empty", "-m", args.at(-1));
  assert.equal(commit("맞음").status, 0);
  const wrongAuthor = git("commit", "-q", "--allow-empty", "-m", "x", "--author", `${ACME.name} <${ACME.email}>`);
  assert.equal(wrongAuthor.status, 1);
  assert.match(wrongAuthor.stderr, /작성자가 Acme Bot/);
  assert.match(commit("-c", `user.email=${ACME.email}`, "x").stderr, /커미터가/);

  // pre-push 는 --no-verify 나 rebase 로 지나온 커밋도 보고, 올릴 주소에 이미 있는 커밋만 뺀다.
  const url = "https://github.com/octo/r.git";
  const bare = join(dir, "bare.git");
  git("init", "-q", "--bare", bare);
  git("config", `url.${bare}.insteadOf`, url);
  const push = (ref) => {
    const sha = git("rev-parse", ref).stdout.trim();
    const hook = [slash(join(REPO, ".githooks/profile/pre-push")), "origin", url];
    const [file, ...args] = WINDOWS ? [gitBash(), ...hook] : hook;
    return spawnSync(file, args, { cwd: join(dir, "r"), encoding: "utf8", env, input: `refs/x ${sha} refs/x ${"0".repeat(40)}\n` });
  };
  const wrong = ["-c", `user.name=${ACME.name}`, "-c", `user.email=${ACME.email}`];
  const right = push("main");
  assert.equal(right.status, 0, right.stderr);
  git(...wrong, "tag", "-a", "v1", "-m", "태그");
  assert.match(push("v1").stderr, /1건[\s\S]*태그를 만든 사람/);
  git(...wrong, "commit", "-q", "--allow-empty", "--no-verify", "-m", "틀림");
  assert.match(push("main").stderr, /2건/);
  git("update-ref", "refs/remotes/origin/main", "main");
  assert.match(push("main").stderr, /2건/, "remote 주소를 바꾸기 전의 추적 ref 를 믿지 않는다");
  assert.equal(git("push", "-q", "--no-verify", bare, "main").status, 0);
  assert.equal(push("main").status, 0);

  const unknown = repo("unknown", "https://github.com/someone/r.git", ME);
  assert.match(unknown.git("commit", "-q", "--allow-empty", "-m", "x").stderr, /someone 의 계정이 없어/);
});
