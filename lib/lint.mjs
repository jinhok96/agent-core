import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { configPath, readConfig } from "./accounts.mjs";

const git = (repo, args) => execFileSync("git", ["-C", repo, "-c", "core.quotePath=false", ...args], { encoding: "utf8", maxBuffer: 1 << 30 });

/** 어느 프로필이든 core 에 있으면 안 되는 것. 회사·개인 단어는 공개되면 안 되므로 여기 적지 않고 프로필의 forbidden.txt 에 둔다. */
const PUBLIC_RULES = [
  ["홈 절대 경로", /\/(?:Users|home)\/(?!runner\b|<)[A-Za-z0-9._-]+|\b[A-Za-z]:\\{1,2}[Uu]sers\\{1,2}(?!runner\b|<)[^\s\\]+/],
  ["이메일", /(?<![A-Za-z0-9._%+-])(?!git@)[A-Za-z0-9._%+-]+@(?!users\.noreply\.github\.com|example\.(?:com|org))[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:com|net|org|io|dev|ai|kr|co)\b/],
  ["내부 네트워크 주소", /\b[a-z0-9-]+\.[a-z0-9-]+\.ts\.net\b|\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2}\b/],
  ["기기 식별자", /\bsrv_[A-Za-z0-9]{8,}/],
  ["토큰", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{35})/],
  ["개인키", /-----BEGIN [A-Z ]*PRIVATE KEY/],
];

/** 이 기기에 있는 모든 프로필의 금지어. 하나도 없으면 검사한 척하지 않고 실패한다. */
export function forbiddenRules() {
  const { profiles } = readConfig();
  if (!profiles.length) throw new Error(`${configPath()} 에 profiles 가 없어 금지어를 검사할 수 없습니다`);
  return profiles.flatMap((dir) => {
    const lines = readFileSync(join(dir, "forbidden.txt"), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
    if (!lines.length) throw new Error(`${dir}/forbidden.txt 가 비어 있습니다`);
    return lines.map((l) => ["프로필 금지어", new RegExp(l, "iu")]);
  });
}

export const rules = ({ publicOnly }) => (publicOnly ? PUBLIC_RULES : [...PUBLIC_RULES, ...forbiddenRules()]);

/** 걸린 값은 비밀일 수 있어 출력하지 않고 종류와 자리만 돌려준다. */
const check = (text, where, ruleset) => ruleset.filter(([, re]) => re.test(text)).map(([kind]) => `${where}: ${kind}`);

/** 파일 이름과 내용을 줄마다 본다. */
export const lintFile = (path, text, ruleset) => [...check(path, path, ruleset), ...text.split("\n").flatMap((line, i) => check(line, `${path}:${i + 1}`, ruleset))];

/** 인덱스(커밋할 내용)의 전체 파일을 본다. */
export function lintTree(repo, ruleset) {
  const entries = git(repo, ["ls-files", "-s", "-z"]).split("\0").filter(Boolean).map((line) => /^\d+ (\w+) \d\t([^]*)$/.exec(line).slice(1));
  // 파일마다 git 을 띄우지 않고 한 번에 읽는다. 답은 "<해시> blob <바이트 수>\n<내용>\n" 이 이어진 것이다.
  const out = execFileSync("git", ["-C", repo, "cat-file", "--batch"], { input: entries.map(([sha]) => `${sha}\n`).join(""), maxBuffer: 1 << 30 });
  let at = 0;
  return entries.flatMap(([, path]) => {
    const start = out.indexOf(10, at) + 1;
    const end = start + Number(out.toString("latin1", at, start).split(" ")[2]);
    at = end + 1;
    return lintFile(path, out.toString("utf8", start, end), ruleset);
  });
}

/** 푸시할 커밋을 하나씩 본다. 뒤 커밋에서 지웠어도 이력에 남으므로 더한 줄·파일 이름·메시지·작성자를 모두 검사한다. */
export function lintCommits(repo, range, ruleset) {
  return git(repo, ["rev-list", ...range]).split("\n").filter(Boolean).flatMap((sha) => {
    const at = sha.slice(0, 8);
    const meta = git(repo, ["show", "-s", "--format=%an%n%ae%n%cn%n%ce%n%B", sha]);
    const names = git(repo, ["diff-tree", "--root", "-m", "--no-commit-id", "--name-only", "-r", "-z", sha]).split("\0").filter(Boolean);
    const diff = git(repo, ["show", "--format=", "-m", "--text", "--unified=0", "--no-ext-diff", sha]);
    const added = diff.split("\n").filter((l) => l.startsWith("+")).map((l) => l.slice(1));
    return [
      ...check(meta, `${at} 메시지·작성자`, ruleset.map(([k, re]) => [k, re])),
      ...names.flatMap((n) => check(n, `${at} ${n}`, ruleset)),
      ...new Set(added.flatMap((l) => check(l, `${at} 더한 줄`, ruleset))),
    ];
  });
}

export const lintTags = (tags, ruleset) => tags.flatMap(({ sha, text }) => check(text, `${sha.slice(0, 8)} 태그`, ruleset));
