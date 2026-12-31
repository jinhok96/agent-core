import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** gh 래퍼와 함께 따로 설치되므로 이 파일은 다른 lib 를 import 하지 않는다. */
const git = (args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

export const configPath = (home = homedir()) => process.env.AGENT_CORE_CONFIG ?? join(home, ".config/agent-core/config.json");

/** 기기 설정: { profiles: [폴더], paseo: { data, settings } } */
export function readConfig(home) {
  const path = configPath(home);
  return { profiles: [], ...(existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {}) };
}

/** 이 기기의 모든 프로필이 정한 레포 소유자별 GitHub 계정. 키는 소문자 소유자. */
export function readAccounts() {
  const byOwner = new Map();
  for (const dir of readConfig().profiles)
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

/** 값으로 아무 글이나 받는 플래그. 그 값이 주소처럼 생겨도 대상 레포로 보지 않는다. */
const TEXT_FLAGS = new Set(
  "-b --body -t --title -F --body-file -n --notes --notes-file -m --message --subject -q --jq --json -T --template -f --raw-field --field -H --header --input -l --label -S --search -d --description --homepage".split(" "),
);
/** 계정을 다루거나 레포와 무관한 명령. GH_TOKEN 을 넣으면 동작이 달라져 그대로 넘긴다. */
const UNTOUCHED = new Set([undefined, "auth", "config", "alias", "extension", "extensions", "ext", "completion", "version", "help", "--version", "--help", "-h"]);

/** gh 명령이 다루는 레포의 소유자. 모르면 undefined. */
export function ghOwner(argv, env = process.env) {
  if (UNTOUCHED.has(argv[0]) || (env.GH_HOST && env.GH_HOST !== "github.com")) return undefined;
  const end = argv.indexOf("--");
  const args = end < 0 ? argv : argv.slice(0, end);
  const flag = (names, valid) => {
    for (const [i, arg] of args.entries())
      for (const name of names) {
        const value = arg === name ? args[i + 1] : arg.startsWith(`${name}=`) ? arg.slice(name.length + 1) : name.length === 2 && arg.startsWith(name) ? arg.slice(2) : "";
        if (valid.test(value ?? "")) return value;
      }
    return undefined;
  };
  // [HOST/]OWNER/REPO 또는 주소. 다른 호스트면 null.
  const fromRepo = (repo) => {
    if (/:\/\/|^git@/.test(repo)) return ownerOf(repo) ?? null;
    const parts = repo.split("/");
    return parts.length === 3 && parts[0].toLowerCase() !== "github.com" ? null : parts.at(-2);
  };
  const repo = flag(["-R", "--repo"], /^\S+\/\S+$/);
  if (repo) return fromRepo(repo) ?? undefined;

  const words = args.slice(1).filter((arg, i) => !arg.startsWith("-") && !TEXT_FLAGS.has(args[i]));
  const url = words.find((w) => /^https?:\/\/\S+$/.test(w) && ownerOf(w));
  if (url) return ownerOf(url);
  if (args[0] === "api") {
    const path = words.map((w) => /^\/?(?:repos|orgs|users)\/([^/{}]+)/.exec(w)).find(Boolean);
    if (path) return path[1];
  }
  if (args[0] === "repo") {
    if (words[0] === "list" && words[1]) return words[1];
    const named = words.slice(1).find((w) => /^[\w.-]+(?:\/[\w.-]+){1,2}$/.test(w));
    if (named) return fromRepo(named) ?? undefined;
  }
  const owner = flag(["--owner", "--org"], /^[\w.-]+$/);
  if (owner) return owner;
  return env.GH_REPO ? (fromRepo(env.GH_REPO) ?? undefined) : ownerHere();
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
export function checkCommit() {
  let url;
  try {
    url = git(["remote", "get-url", "--push", "origin"]).trim();
  } catch {}
  const account = accountOf(url);
  return ["AUTHOR", "COMMITTER"].flatMap((role) => {
    const [, name, email] = /^(.*) <(.*)> \d+ [+-]\d+$/.exec(git(["var", `GIT_${role}_IDENT`]).trim());
    return mismatch(account, role === "AUTHOR" ? "작성자" : "커미터", name, email);
  });
}

/** 이 remote 에 아직 없는 커밋만 고르는 rev-list 인자. stdin 은 pre-push 훅이 받는 줄들. */
export const pushRanges = (stdin, remote) =>
  stdin.split("\n").filter(Boolean).map((line) => line.split(" ")[1]).filter((local) => !/^0+$/.test(local)).map((local) => [local, "--not", `--remotes=${remote}`]);

/** pre-push: 올릴 커밋 모두의 작성자·커미터. */
export function checkPush(stdin, remote, url) {
  const ranges = pushRanges(stdin, remote);
  if (!ranges.length) return [];
  const account = accountOf(url);
  return ranges.flatMap((range) =>
    git(["log", "--format=%h%x00%an%x00%ae%x00%cn%x00%ce", ...range]).split("\n").filter(Boolean).flatMap((line) => {
      const [sha, authorName, authorEmail, committerName, committerEmail] = line.split("\0");
      return [...mismatch(account, `${sha} 작성자`, authorName, authorEmail), ...mismatch(account, `${sha} 커미터`, committerName, committerEmail)];
    }),
  );
}
