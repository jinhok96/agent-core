import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
import { configPath, ownerOf, readAccounts, readConfig, realGh } from "./accounts.mjs";
import { WINDOWS, exe, gitBash, launch, realpath, slash } from "./platform.mjs";
import { readProfile } from "./profile.mjs";
import { SHARE } from "./targets.mjs";
import { firstGh, python3Command, registerUserPath } from "./windows.mjs";

const HOST = "https://github.com";
const ACCOUNTS = ".config/git/agent-core/accounts.inc";
const MARK = ["# >>> agent-core >>>", "# <<< agent-core <<<"];
const loginCommand = "gh auth login --hostname github.com --git-protocol https --web";

const quote = (value) => `"${value.replace(/[\\"]/g, "\\$&")}"`;
const shellQuote = (value) => `'${value.replace(/'/g, `'\\''`)}'`;

/** 부를 때마다 gh 에서 그 계정의 토큰을 받아 git 에 넘긴다. 토큰은 어디에도 적지 않는다. */
const helper = (gh, login) =>
  `!f() { test "$1" = get || exit 0; t=$(${shellQuote(gh)} auth token --hostname github.com --user ${login}) && printf 'username=%s\\npassword=%s\\n' ${login} "$t"; }; f`;

/** GitHub 은 소유자의 대소문자를 가리지 않지만 git 의 주소 비교는 가린다. */
const anyCase = (owner) => owner.replace(/[a-z]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`);

/** 레포 주소의 소유자로 작성자와 로그인을 가르는 git 설정 파일들. 이름은 ACCOUNTS 폴더 기준이다. */
export function gitIdentity(accounts, gh) {
  const files = new Map();
  const lines = [];
  for (const [owner, { login, name, email }] of accounts) {
    for (const word of [owner, login]) if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(word)) throw new Error(`GitHub 계정 이름이 아닙니다: ${word}`);
    files.set(`${login}.inc`, [
      "[user]", `\tname = ${quote(name)}`, `\temail = ${quote(email)}`,
      // 빈 helper 는 앞에서 정한 것(키체인, gh 의 활성 계정)을 지운다.
      `[credential "${HOST}"]`, "\thelper =", `\thelper = ${quote(helper(gh, login))}`, "",
    ].join("\n"));
    const any = anyCase(owner);
    for (const url of [`${HOST}/${any}/**`, `https://*@github.com/${any}/**`, `git@github.com:${any}/**`, `ssh://git@github.com/${any}/**`])
      lines.push(`[includeIf "hasconfig:remote.*.url:${url}"]`, `\tpath = ${login}.inc`);
  }
  files.set(basename(ACCOUNTS), `# agent-core bootstrap 이 만든 파일입니다. 프로필의 accounts 를 고치고 bootstrap 을 다시 돌립니다.\n${lines.join("\n")}\n`);
  return files;
}

/** 새 컴퓨터를 처음부터 준비한다. 다시 돌려도 된 것은 건너뛴다. target 은 프로필 폴더나 <소유자>/<레포>. */
export function bootstrap({ repo, home, isolated, target, login, applyArgs = [] }) {
  mkdirSync(home, { recursive: true });
  // Git 과 Git Bash 는 사용자 폴더보다 HOME 을 먼저 봐서, 다르면 여기서 만든 계정 설정을 읽지 않는다.
  if (WINDOWS && !isolated && process.env.HOME && !(existsSync(process.env.HOME) && realpath(process.env.HOME) === realpath(home)))
    throw new Error(`환경 변수 HOME(${process.env.HOME})이 사용자 폴더(${home})와 달라 git 이 계정 설정을 읽지 못합니다. HOME 을 지운 뒤 새 터미널에서 다시 돌립니다`);
  const env = { ...process.env, HOME: home };
  // 다른 홈에 설치할 때 이 기기의 설정이 섞이지 않게 한다.
  if (isolated) delete process.env.AGENT_CORE_CONFIG;
  if (isolated) for (const key of ["AGENT_CORE_CONFIG", "GIT_CONFIG_GLOBAL", "GH_CONFIG_DIR", "XDG_CONFIG_HOME", "PASEO_HOME", "ZDOTDIR"]) delete env[key];
  // rustup 은 홈에서 toolchain 을 찾는다.
  if (isolated) for (const [key, name] of [["RUSTUP_HOME", ".rustup"], ["CARGO_HOME", ".cargo"]]) env[key] ??= join(homedir(), name);
  if (WINDOWS) windowsEnv(env, home, isolated);
  for (const key of Object.keys(env)) if (/^GIT_(?!CONFIG_(GLOBAL|SYSTEM|NOSYSTEM)$)/.test(key)) delete env[key];
  const run = (command, args, options = {}) => {
    const [file, argv, extra] = launch(command, args, env);
    return execFileSync(file, argv, { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"], ...options, ...extra });
  };
  const works = (command, args) => {
    const [file, argv, extra] = launch(command, args, env);
    return spawnSync(file, argv, { env, stdio: "ignore", ...extra }).status === 0;
  };
  const todo = [];
  // 시험 설치가 실제 레포의 git 설정을 바꾸면, 시험 폴더를 지운 뒤 그 레포의 검사가 소리 없이 꺼진다.
  const outside = (path) => isolated && !realpath(path).startsWith(realpath(home) + sep);
  const step = (text) => console.log(`\n== ${text}`);

  step("필요한 도구");
  const missing = [];
  const [major, minor] = (/(\d+)\.(\d+)/.exec(works("git", ["--version"]) ? run("git", ["--version"]) : "") ?? []).slice(1).map(Number);
  if (!(major > 2 || (major === 2 && minor >= 36))) missing.push("git 2.36 이상(레포 주소로 계정을 가르는 설정)");
  if (!works("npm", ["--version"])) missing.push("npm(플러그인 빌드)");
  if (!works("cargo", ["--version"]) && !works(join(homedir(), ".cargo/bin", exe("cargo")), ["--version"])) missing.push("Rust(훅 빌드, https://rustup.rs)");
  if (WINDOWS && !gitBash()) missing.push("Git for Windows(훅과 셸 스크립트를 돌리는 Git Bash, https://git-scm.com/download/win)");
  if (WINDOWS && !python3Command(env)) missing.push("Python 3(훅과 스크립트, https://www.python.org/downloads/windows)");
  let gh;
  try {
    gh = realGh();
  } catch {
    missing.push("gh(https://cli.github.com)");
  }
  if (missing.length) throw new Error(`먼저 설치합니다:\n  ${missing.join("\n  ")}`);
  const loggedIn = (account) => works(gh, ["auth", "token", "--hostname", "github.com", "--user", account]);
  console.log("모두 있습니다");

  step("프로필");
  let dir = resolve(target);
  if (!existsSync(dir)) {
    const [, owner, name] = /^([A-Za-z0-9][A-Za-z0-9-]*)\/([\w.-]+)$/.exec(target) ?? [];
    if (!owner) throw new Error(`${target} 폴더가 없습니다. GitHub 레포면 <소유자>/<레포> 로 적습니다`);
    dir = join(outside(repo) ? join(home, "repos") : dirname(repo), name);
    const url = `${HOST}/${owner}/${name}.git`;
    if (existsSync(dir)) {
      const origin = spawnSync("git", ["-C", dir, "remote", "get-url", "origin"], { encoding: "utf8", env }).stdout.trim();
      if (ownerOf(origin)?.toLowerCase() !== owner.toLowerCase() || basename(origin, ".git") !== name) throw new Error(`${dir} 에 다른 것이 있습니다. 옮긴 뒤 다시 돌립니다`);
    } else {
      const account = login ?? owner;
      if (!loggedIn(account)) throw new Error(`gh 가 ${account} 계정으로 로그인돼 있지 않습니다. 아래를 직접 돌려 ${account} 로 로그인한 뒤 bootstrap 을 다시 돌립니다(git 인증을 묻는 질문에는 No)\n  ${loginCommand}`);
      const key = `credential.${HOST}.helper`;
      run("git", ["-c", `${key}=`, "-c", `${key}=${helper(gh, account)}`, "clone", "--quiet", ...(WINDOWS ? LF : []), url, dir], { stdio: ["ignore", "inherit", "inherit"] });
    }
  }
  dir = realpath(dir);
  if (WINDOWS && existsSync(join(dir, ".git")) && run("git", ["-C", dir, "ls-files", "--eol"], { maxBuffer: 1 << 28 }).split("\n").some((line) => /^i\/lf +w\/(crlf|mixed) /.test(line)))
    throw new Error(`${dir} 의 줄바꿈이 CRLF 라 셸 스크립트가 돌지 않습니다. 커밋하지 않은 변경이 없는지 본 뒤 폴더를 옮기고, --profile 에 <소유자>/<레포> 를 주어 다시 받습니다`);
  const profile = readProfile(dir);
  console.log(`${profile.name}: ${dir}`);

  step("기기 설정");
  const path = configPath(home);
  const config = readConfig(home);
  if (!config.profiles.some((known) => existsSync(known) && realpath(known) === dir)) {
    config.profiles = [...config.profiles, dir];
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
  }
  console.log(`${path}: 프로필 ${config.profiles.length}개`);

  step("GitHub 계정");
  const accounts = readAccounts(home);
  const incDir = join(home, dirname(ACCOUNTS));
  mkdirSync(incDir, { recursive: true });
  for (const [name, text] of gitIdentity(accounts, gh)) writeFileSync(join(incDir, name), text);
  const gitconfig = join(home, ".gitconfig");
  const wrong = () => [...accounts].filter(([owner, account]) => !separated(run, owner, account)).map(([owner]) => owner);
  if (wrong().length) {
    // 뒤에 적힌 설정이 이기므로, 다른 도구가 뒤에 더한 것이 있으면 맨 끝으로 옮긴다.
    if (existsSync(gitconfig)) spawnSync("git", ["config", "--file", gitconfig, "--unset-all", "include.path", `^~/${ACCOUNTS.replaceAll(".", "\\.")}$`], { env });
    const text = existsSync(gitconfig) ? readFileSync(gitconfig, "utf8") : "";
    appendFileSync(gitconfig, `${text && !text.endsWith("\n") ? "\n" : ""}[include]\n\tpath = ~/${ACCOUNTS}\n`);
    const still = wrong();
    if (still.length) throw new Error(`git 설정이 ${still.join(", ")} 레포의 계정을 가르지 못합니다. ${gitconfig} 를 확인합니다`);
  }
  for (const [owner, { login: account, email }] of accounts) console.log(`${owner} 의 레포: ${account} <${email}>`);
  for (const account of new Set([...accounts.values()].map((a) => a.login)))
    if (!loggedIn(account)) todo.push(`gh 에 ${account} 계정으로 로그인합니다(git 인증을 묻는 질문에는 No): ${loginCommand}`);

  step("커밋·푸시 검사");
  for (const [at, hooks] of [[dir, slash(join(repo, ".githooks/profile"))], [repo, ".githooks"]]) {
    const now = spawnSync("git", ["-C", at, "config", "--local", "core.hooksPath"], { encoding: "utf8", env }).stdout.trim();
    if (outside(at)) todo.push(`${at} 는 시험용 홈 밖이라 커밋 검사 설정을 바꾸지 않았습니다`);
    else if (!existsSync(join(at, ".git"))) todo.push(`${at} 는 git 레포가 아니라 커밋 검사를 켜지 않았습니다`);
    else if (now && now !== hooks && !/(^|\/)\.githooks(\/profile)?$/.test(now)) todo.push(`${at} 는 다른 훅(${now})을 쓰고 있어 계정 검사를 켜지 않았습니다`);
    else {
      if (now !== hooks) run("git", ["-C", at, "config", "core.hooksPath", hooks]);
      console.log(at);
    }
  }

  step("설치");
  run(process.execPath, [join(repo, "bin/agent-core.mjs"), "apply", "--profile", dir, ...(isolated ? ["--home", home] : []), ...applyArgs], { stdio: ["ignore", "inherit", "inherit"] });

  step("gh 래퍼");
  // Windows 의 bash 는 Git Bash 다. Claude Code 의 Bash 도구도 이 설정을 읽는다.
  const shellPath = WINDOWS ? gitBash() : process.env.SHELL;
  const shell = basename(shellPath ?? "", ".exe");
  const rc = shell === "zsh" ? [".zprofile", ".zshrc"] : shell === "bash" ? [existsSync(join(home, ".bash_profile")) ? ".bash_profile" : ".profile", ".bashrc"] : [];
  for (const name of rc) {
    const file = join(home, name);
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (!text.includes(MARK[0])) appendFileSync(file, `${text && !text.endsWith("\n") ? "\n" : ""}${MARK[0]}\nexport PATH="$HOME/${SHARE}/bin:$PATH"\n${MARK[1]}\n`);
  }
  const found = rc.length ? spawnSync(shellPath, ["-lic", WINDOWS ? 'cygpath -w "$(command -v gh)"' : "command -v gh"], { encoding: "utf8", env, timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).stdout : "";
  if (isWrapper(found?.trim().split("\n").at(-1), home)) console.log(`${rc.join(", ")} 에 넣었습니다. 새로 여는 셸부터 켜집니다`);
  else todo.push(`새 셸에서 gh 가 래퍼로 잡히지 않습니다. ${join(home, SHARE, "bin")} 를 PATH 맨 앞에 넣습니다`);
  if (WINDOWS && isolated) todo.push("시험 설치라 사용자 PATH 는 바꾸지 않았습니다");
  else if (WINDOWS) registerPath(join(home, SHARE, "bin"), env, todo);

  step("Paseo 플러그인");
  registerPlugins({ env, home, run, works, todo });

  step("남은 일");
  todo.push(`예약 작업(루틴·${WINDOWS ? "작업 스케줄러" : "launchd"})은 등록하지 않았습니다. 쓸 것만 README 「예약 작업」대로 등록합니다`);
  for (const text of todo) console.log(`- ${text}`);
}

/** 받은 레포의 줄바꿈을 고정한다. Git for Windows 는 기본값으로 CRLF 로 바꿔 받는다. */
const LF = ["--config", "core.autocrlf=false", "--config", "core.eol=lf"];

/** Windows 프로그램은 HOME 대신 USERPROFILE·APPDATA 를 본다. 복사한 env 는 대소문자를 가리므로 Path 를 PATH 하나로 맞춘다. */
function windowsEnv(env, home, isolated) {
  // Paseo 앱은 CLI 를 여기 두고 PATH 에 넣지 않는다.
  const path = [process.env.PATH, join(homedir(), ".local/bin")].join(delimiter);
  for (const key of Object.keys(env)) if (key.toUpperCase() === "PATH") delete env[key];
  env.PATH = path;
  if (!isolated) return;
  env.USERPROFILE = home;
  env.APPDATA = join(home, "AppData/Roaming");
  mkdirSync(env.APPDATA, { recursive: true });
}

/** 셸이 찾은 gh 가 설치한 래퍼인지. Git Bash 는 확장자를 빼고 답한다. */
function isWrapper(found, home) {
  if (!WINDOWS) return found === join(home, SHARE, "bin/gh");
  const path = (found ?? "").replace(/(\.exe)?$/i, ".exe");
  return existsSync(path) && realpath(path) === realpath(join(home, SHARE, "bin/gh.exe"));
}

/** cmd·PowerShell 과 새로 뜨는 프로그램이 래퍼를 부르게 한다. Windows 는 시스템 PATH 를 사용자 PATH 보다 먼저 본다. */
function registerPath(bin, env, todo) {
  const gh = firstGh(registerUserPath(bin, { env }));
  if (gh && realpath(gh) === realpath(join(bin, "gh.exe"))) return console.log("사용자 PATH 맨 앞에 넣었습니다. 새로 여는 프로그램부터 켜집니다(Paseo 는 다시 켭니다)");
  todo.push(`cmd·PowerShell 에서 시스템 PATH 의 ${gh} 가 래퍼보다 먼저 잡혀 계정이 섞일 수 있습니다. 그 gh 를 지우고 사용자 범위로 다시 설치한 뒤 bootstrap 을 다시 돌립니다(docs/new-computer.md 「Windows」)`);
}

/** 그 소유자의 레포에서 git 이 실제로 쓸 작성자와 첫 credential helper 가 이 계정의 것인지. */
function separated(run, owner, { login, name, email }) {
  const dir = mkdtempSync(join(tmpdir(), "agent-core-git-"));
  try {
    const git = (...args) => run("git", ["-C", dir, ...args]);
    git("init", "--quiet");
    git("remote", "add", "origin", `${HOST}/${owner.toUpperCase()}/x.git`);
    const get = (key) => git("config", "--default", "", "--get", key).trim();
    let helpers = [];
    for (const line of git("config", "--null", "--list").split("\0")) {
      const [key, ...value] = line.split("\n");
      if (key !== "credential.helper" && key !== `credential.${HOST}.helper`) continue;
      helpers = value.join("\n") ? [...helpers, value.join("\n")] : [];
    }
    return get("user.name") === name && get("user.email") === email && Boolean(helpers[0]?.includes(`--user ${login})`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 설치한 플러그인을 이 홈의 데몬에 등록한다. 다른 폴더로 이미 등록된 것은 건드리지 않는다. */
function registerPlugins({ env, home, run, works, todo }) {
  const root = join(home, SHARE, "paseo");
  const ids = (existsSync(root) ? readdirSync(root) : []).filter((id) => statSync(join(root, id)).isDirectory()).sort();
  const at = ["--home", env.PASEO_HOME ?? join(home, ".paseo")];
  let known;
  try {
    known = new Map(JSON.parse(run("paseo", ["plugin", "ls", "--json", ...at])).map((plugin) => [plugin.id, plugin.path]));
  } catch {
    todo.push(`${works("paseo", ["--version"]) ? "Paseo 데몬이 떠 있지" : "Paseo(https://paseo.sh)가 설치돼 있지"} 않아 플러그인 ${ids.length}개를 등록하지 않았습니다. Paseo 를 켠 뒤 bootstrap 을 다시 돌립니다`);
    return;
  }
  for (const id of ids) {
    const dir = join(root, id);
    if (known.has(id) && !(existsSync(known.get(id)) && realpath(known.get(id)) === realpath(dir))) {
      todo.push(`${id} 는 다른 폴더(${known.get(id)})로 등록돼 있어 그대로 두었습니다`);
      continue;
    }
    try {
      run("paseo", known.has(id) ? ["plugin", "reload", id, ...at] : ["plugin", "install", dir, ...at]);
      console.log(`${id}: ${known.has(id) ? "다시 읽음" : "등록함"}`);
    } catch (error) {
      todo.push(`${id} 를 등록하지 못했습니다: ${String(error.stderr ?? error.message).trim().split("\n")[0]}`);
    }
  }
  // Paseo 의 플러그인 전체 스위치는 처음에 꺼져 있고, 그동안은 등록하고 켠 플러그인도 disabled 다. 사용자가 일부러 껐을 수 있어 대신 켜지 않는다.
  if (WINDOWS && JSON.parse(run("paseo", ["plugin", "ls", "--json", ...at])).some(({ id, enabled, status }) => ids.includes(id) && enabled && status === "disabled"))
    todo.push("Paseo 에서 플러그인이 꺼져 있어 등록한 플러그인이 돌지 않습니다. `paseo daemon config set pluginsEnabled true` 로 켭니다");
}
