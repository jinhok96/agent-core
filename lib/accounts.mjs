import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/** gh 래퍼와 함께 따로 설치되므로 이 파일은 다른 lib 를 import 하지 않는다. */
const git = (args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

export const configPath = (home = homedir()) => process.env.AGENT_CORE_CONFIG ?? join(home, ".config/agent-core/config.json");

/** 기기 설정: { profiles: [폴더], paseo: { data, settings } } */
export function readConfig(home) {
  const path = configPath(home);
  return { profiles: [], ...(existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {}) };
}

/** 이 기기의 모든 프로필이 정한 레포 소유자별 GitHub 계정. 키는 소문자 소유자. */
export function readAccounts(home) {
  const byOwner = new Map();
  for (const dir of readConfig(home).profiles)
    for (const { owners, login, name, email } of JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")).accounts ?? []) {
      if (!owners?.length || !login || !name || !email) throw new Error(`${dir}/profile.json 의 accounts 에는 owners·login·name·email 이 모두 있어야 합니다`);
      for (const owner of owners) {
        const key = owner.toLowerCase();
        if (byOwner.has(key) && byOwner.get(key).login !== login) throw new Error(`${owner} 의 계정이 프로필마다 다릅니다`);
        byOwner.set(key, { login, name, email });
      }
    }
  return byOwner;
}

/** GitHub 주소의 소유자. GitHub 이 아니면 undefined. */
export const ownerOf = (url) =>
  /^(?:https?:\/\/(?:[^@/]+@)?(?:www\.)?github\.com\/|(?:ssh:\/\/)?git@[\w.-]*github\.com[\w.-]*(?::\d+)?[:/])([^/\s]+)\/[^/\s]/i.exec(url ?? "")?.[1];

/** gh 가 고르는 순서(set-default, upstream, github, origin, 나머지)로 지금 폴더의 레포 소유자를 찾는다. */
function ownerHere() {
  let text;
  try {
    text = git(["config", "--get-regexp", "^remote\\..*\\.(url|gh-resolved)$"]);
  } catch {
    return undefined;
  }
  const remotes = new Map();
  for (const line of text.split("\n").filter(Boolean)) {
    const [, name, key, value] = /^remote\.(.*)\.(url|gh-resolved) (.*)$/.exec(line) ?? [];
    if (name) remotes.set(name, { ...remotes.get(name), [key]: value });
  }
  const rank = ([name, remote]) => (remote["gh-resolved"] ? 0 : (["upstream", "github", "origin"].indexOf(name) + 1 || 4));
  const [first] = [...remotes].filter(([, r]) => ownerOf(r.url)).sort((a, b) => rank(a) - rank(b));
  if (!first) return undefined;
  const chosen = first[1]["gh-resolved"];
  return chosen && chosen !== "base" ? chosen.split("/").at(-2) : ownerOf(first[1].url);
}

/** 계정을 다루거나 레포와 무관한 명령. GH_TOKEN 을 넣으면 동작이 달라져 그대로 넘긴다. */
const UNTOUCHED = new Set([undefined, "auth", "config", "alias", "extension", "extensions", "ext", "completion", "version", "help", "--version", "--help", "-h"]);
/** 값을 받지 않는 플래그. 여기 없는 플래그 바로 뒤의 말은 그 플래그의 값으로 보고, 주소처럼 생겨도 대상 레포로 읽지 않는다. */
const BOOLEAN = new Set(
  "-w --web --comments --draft --fill --private --public --internal --clone --paginate --slurp --silent --verbose -i --include --admin --auto --squash --merge --rebase --delete-branch --yes --force --undo --watch --allow-escape-sequences".split(" "),
);
const SHORT_BOOLEAN = { view: ["-c"], merge: ["-s", "-m", "-r", "-d"] };
/** 첫 위치 인자가 대상 레포인 `gh repo` 명령. */
const REPO_COMMANDS = new Set(["view", "clone", "fork", "create", "new", "edit", "delete", "archive", "unarchive", "sync", "set-default"]);
/** `-o` 가 `--org`·`--owner` 인 명령. */
const SHORT_ORG = new Set(["secret", "variable", "attestation", "at", "ruleset", "rs"]);

/** gh 명령이 다루는 레포의 소유자. 모르면 undefined. */
export function ghOwner(argv, env = process.env) {
  if (UNTOUCHED.has(argv[0]) || (env.GH_HOST && env.GH_HOST !== "github.com")) return undefined;
  const end = argv.indexOf("--");
  const args = end < 0 ? argv : argv.slice(0, end);
  const flag = (names, valid) => {
    for (const [i, arg] of args.entries())
      for (const name of names) {
        const short = name.length === 2;
        // 짧은 플래그는 값을 붙여 쓰거나(-Ro/r) 다른 플래그 뒤에 묶어 쓸 수 있다(-fR o/r).
        const alone = arg === name || (short && /^-[A-Za-z]+$/.test(arg) && arg.endsWith(name[1]));
        const value = alone ? args[i + 1] : arg.startsWith(`${name}=`) ? arg.slice(name.length + 1) : short && arg.startsWith(name) ? arg.slice(2) : "";
        if (valid.test(value ?? "")) return value;
      }
    return undefined;
  };
  // [HOST/]OWNER/REPO 또는 주소. 다른 호스트면 undefined.
  const fromRepo = (repo) => {
    if (/:\/\/|^git@/.test(repo)) return ownerOf(repo);
    const parts = repo.split("/");
    return parts.length === 3 && parts[0].toLowerCase() !== "github.com" ? undefined : parts.at(-2);
  };
  const repo = flag(["-R", "--repo"], /^\S+\/\S+$/);
  if (repo) return fromRepo(repo);
  const owner = flag(["--owner", "--org", ...(SHORT_ORG.has(args[0]) ? ["-o"] : [])], /^\w[\w.-]*$/);
  if (owner) return owner;

  const isValue = (before) => before.startsWith("-") && !before.includes("=") && !BOOLEAN.has(before) && !SHORT_BOOLEAN[args[1]]?.includes(before);
  const words = args.slice(1).filter((arg, i) => !arg.startsWith("-") && !isValue(args[i]));
  if (args[0] === "api") {
    const path = /^(?:https:\/\/api\.github\.com)?\/?(?:repos|orgs|users)\/([^/{}]+)/.exec(words[0] ?? "");
    if (path) return path[1];
  } else {
    const url = words.find((word) => /^https?:/.test(word) && ownerOf(word));
    if (url) return ownerOf(url);
  }
  if (args[0] === "repo" && words[1]) {
    if (words[0] === "list" || words[0] === "ls") return words[1];
    if (REPO_COMMANDS.has(words[0]) && /^(?:git@\S+|[\w.-]+(?:\/[\w.-]+){1,2})$/.test(words[1])) return fromRepo(words[1]);
  }
  return env.GH_REPO ? fromRepo(env.GH_REPO) : ownerHere();
}

/** PATH 에서 이 래퍼(bin/gh)가 아닌 진짜 gh 를 찾는다. Windows 의 래퍼(gh.exe)는 옆에 lib/gh.mjs 가 있는 것으로 가린다. */
export function realGh() {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (process.platform === "win32") {
      const path = join(dir, "gh.exe");
      if (dir && statSync(path, { throwIfNoEntry: false })?.isFile() && !existsSync(join(dir, "../lib/gh.mjs"))) return path;
      continue;
    }
    const path = join(dir, "gh");
    const info = statSync(path, { throwIfNoEntry: false });
    if (!info?.isFile() || !(info.mode & 0o111)) continue;
    if (info.size < 4096 && readFileSync(path, "utf8").includes("lib/gh.mjs")) continue;
    return path;
  }
  throw new Error("gh 를 PATH 에서 찾지 못했습니다");
}

const mismatch = (account, who, name, email) =>
  name === account.name && email === account.email ? [] : [`${who}가 ${name} <${email}> 입니다. ${account.login} 계정(${account.name} <${account.email}>)이어야 합니다`];

function accountOf(url) {
  const owner = ownerOf(url);
  if (!owner) throw new Error("GitHub remote 가 없어 계정을 정할 수 없습니다. remote 를 먼저 답니다");
  const account = readAccounts().get(owner.toLowerCase());
  if (!account) throw new Error(`${owner} 의 계정이 없어 작성자를 검사할 수 없습니다. 프로필의 profile.json accounts 에 적습니다`);
  return account;
}

/** pre-commit: 지금 만들 커밋의 작성자·커미터. */
export function checkCommit(repo = ".") {
  let url;
  try {
    url = git(["-C", repo, "remote", "get-url", "--push", "origin"]).trim();
  } catch {}
  const account = accountOf(url);
  return ["AUTHOR", "COMMITTER"].flatMap((role) => {
    const [, name, email] = /^(.*) <(.*)> \d+ [+-]\d+$/.exec(git(["-C", repo, "var", `GIT_${role}_IDENT`]).trim());
    return mismatch(account, role === "AUTHOR" ? "작성자" : "커미터", name, email);
  });
}

/**
 * 푸시할 것 가운데 remote 에 아직 없는 커밋(rev-list 인자)과 주석 태그. stdin 은 pre-push 훅이 받는 줄들.
 * 추적 ref 는 remote 주소를 바꾸면 옛 레포의 것이 남으므로, 올릴 주소에 직접 물어 거기 있는 것만 뺀다.
 */
export function pushed(stdin, url) {
  const locals = stdin.split("\n").filter(Boolean).map((line) => line.split(" ")[1]).filter((sha) => !/^0+$/.test(sha));
  if (!locals.length) return { range: null, tags: [] };
  let remote;
  try {
    remote = git(["ls-remote", "--heads", "--tags", url]).split("\n").filter(Boolean).map((line) => line.split("\t")[0]);
  } catch {
    throw new Error("remote 에 이미 있는 커밋을 읽지 못해 검사할 수 없습니다");
  }
  const types = execFileSync("git", ["cat-file", "--batch-check=%(objectname) %(objecttype)"], { encoding: "utf8", input: [...remote, ...locals].join("\n") });
  const type = new Map(types.split("\n").map((line) => line.split(" ")));
  const known = new Set(remote);
  return {
    range: [...locals, "--not", ...[...known].filter((sha) => ["commit", "tag"].includes(type.get(sha)))],
    tags: locals.filter((sha) => type.get(sha) === "tag" && !known.has(sha)).map((sha) => ({ sha, text: git(["cat-file", "tag", sha]) })),
  };
}

/** pre-push: 올릴 커밋의 작성자·커미터와 태그를 만든 사람. */
export function checkPush(stdin, url) {
  const { range, tags } = pushed(stdin, url);
  if (!range) return [];
  const account = accountOf(url);
  const commits = git(["log", "--format=%h%x00%an%x00%ae%x00%cn%x00%ce", ...range]).split("\n").filter(Boolean).flatMap((line) => {
    const [sha, authorName, authorEmail, committerName, committerEmail] = line.split("\0");
    return [...mismatch(account, `${sha} 작성자`, authorName, authorEmail), ...mismatch(account, `${sha} 커미터`, committerName, committerEmail)];
  });
  const taggers = tags.flatMap(({ sha, text }) => {
    const [, name, email] = /^tagger (.*) <(.*)> \d+ [+-]\d+$/m.exec(text) ?? [];
    return mismatch(account, `${sha.slice(0, 8)} 태그를 만든 사람`, name, email);
  });
  return [...commits, ...taggers];
}
