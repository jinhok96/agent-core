import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { checkCommit, readConfig } from "./accounts.mjs";
import { lintFile, lintTree, rules } from "./lint.mjs";
import { slash } from "./platform.mjs";
import { readFiles } from "./profile.mjs";

const LIMIT = 150_000;
const SYSTEM = `너는 공개 레포에 올릴 변경을 보는 검사기다. 이 레포는 코딩 에이전트의 지침·스킬·스크립트를 누구나 쓰게 모은 곳이다.
변경이 특정 회사·팀·고객·개인·기기에만 맞거나 그것을 드러내면 찾아낸다. 기준은 「회사와 컴퓨터가 바뀌어도 맞는가」다.
찾을 것: 회사·서비스·사람·고객 이름, 사내 레포·이슈 키·도메인·배포 대상, 계정, 특정 기기의 이름·경로·주소, 실제 업무 사례와 거기서 잰 수치.
찾지 않을 것: 널리 쓰는 도구와 공개 서비스 이름, 일반적인 작업 방식, 예시로 지은 이름(acme, example).
확실하지 않아도 의심되면 적는다. 없으면 빈 목록을 낸다.`;
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["findings"],
  properties: {
    findings: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["file", "quote", "reason"], properties: { file: { type: "string" }, quote: { type: "string" }, reason: { type: "string" } } },
    },
  },
};

const git = (repo, args) => execFileSync("git", ["-C", repo, "-c", "core.quotePath=false", ...args], { encoding: "utf8", maxBuffer: 1 << 30 }).trimEnd();

/** 프로필 경로가 core 에서 갈 자리. service 면 그 서비스에만 뜻이 있는 것으로 보고 adapters 아래에 둔다. */
function destination(repo, path, { provider, service }) {
  const [top, id] = path.split("/");
  if (/^skills\/[^/]+\/profile\.md$|^routines\/[^/]+\/profile\.md$|^agents\/profile\.md$/.test(path))
    throw new Error(`${path} 는 core 파일에 더하는 규칙입니다. 올릴 문장을 core 파일에 직접 옮겨 git add 한 뒤 경로 없이 promote 를 돌립니다`);
  if (["agents", "skills", "scripts", "routines"].includes(top)) return `${service ? `adapters/${provider}` : "agent"}/${path}`;
  if (top === "instructions" && !service) return `agent/${path}`;
  if (path.startsWith(`providers/${provider}/model-guide/`)) return `adapters/${provider}/${path.slice(`providers/${provider}/`.length)}`;
  if (top === "paseo" && id && !existsSync(join(repo, "paseo", id, "paseo-plugin.json"))) return path;
  throw new Error(`${path} 는 통째로 올릴 수 없는 자리입니다. core 파일을 직접 고쳐 git add 한 뒤 경로 없이 promote 를 돌립니다`);
}

/** 프로필의 파일·폴더를 core 의 자리에 놓고 스테이징한다. 금지어가 있으면 아무것도 옮기지 않는다. */
function stage(repo, profile, paths, service, ruleset) {
  const files = new Map();
  for (const given of paths) {
    const from = resolve(profile.dir, given);
    const path = slash(relative(profile.dir, from));
    if (path.startsWith("..") || !existsSync(from)) throw new Error(`프로필에 ${given} 이 없습니다`);
    const found = lstatSync(from).isDirectory()
      ? [...readFiles(from)].map(([name, file]) => [`${path}/${name}`, file])
      : [[path, { content: readFileSync(from), mode: lstatSync(from).mode & 0o111 ? 0o755 : 0o644 }]];
    if (!found.length) throw new Error(`${given} 에 올릴 파일이 없습니다`);
    for (const [name, file] of found) files.set(destination(repo, name, { provider: profile.provider, service }), file);
  }
  const taken = [...files.keys()].filter((path) => existsSync(join(repo, path)));
  if (taken.length) throw new Error(`core 에 이미 있습니다. core 파일을 직접 고쳐 git add 한 뒤 경로 없이 promote 를 돌립니다:\n  ${taken.join("\n  ")}`);
  const found = [...files].flatMap(([path, file]) => lintFile(path, file.content.toString(), ruleset));
  if (found.length) throw new Error(blockedBy(found));
  for (const [path, file] of files) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), file.content);
    chmodSync(join(repo, path), file.mode);
  }
  git(repo, ["add", "--", ...files.keys()]);
}

const blockedBy = (found) => `금지어 검사에서 ${found.length}건이 걸려 올리지 않았습니다. 단어만 바꾸지 말고 그 내용을 프로필에 남깁니다:\n  ${found.slice(0, 50).join("\n  ")}`;

function checkPlace(repo) {
  const branch = git(repo, ["branch", "--show-current"]);
  if (!branch || branch === "main") throw new Error("core 의 작업 브랜치에서 돌립니다: git switch -c <브랜치> 또는 git worktree add");
  const account = checkCommit(repo);
  if (account.length) throw new Error(`계정이 맞지 않아 올리지 않았습니다:\n  ${account.join("\n  ")}`);
}

/** 승인하기 전과 승인한 뒤에 모두 지켜야 하는 것. */
function gate(repo, ruleset) {
  checkPlace(repo);
  if (!git(repo, ["diff", "--cached", "--name-only"])) throw new Error("스테이징된 변경이 없습니다");
  const found = lintTree(repo, ruleset);
  if (found.length) throw new Error(blockedBy(found));
}

const recordPath = (repo) => resolve(repo, git(repo, ["rev-parse", "--git-path", "agent-core-promote.json"]));

/** 1단계: 옮기고 검사해 사용자가 볼 것을 모은다. 커밋하지 않는다. ask(system, schema, 글) 는 작은 모델이다. */
export function review({ repo, profile, paths, service, ask }) {
  const dirs = readConfig().profiles.map((dir) => resolve(dir));
  // 등록하지 않은 프로필은 금지어가 검사에 들어가지 않는다.
  if (!dirs.some((dir) => existsSync(join(dir, "profile.json")) && JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")).name === profile.name))
    throw new Error(`${profile.name} 프로필이 기기 설정의 profiles 에 없어 금지어를 검사할 수 없습니다`);
  const ruleset = rules({ publicOnly: false });
  rmSync(recordPath(repo), { force: true });
  if (paths.length) {
    checkPlace(repo);
    if (git(repo, ["diff", "--cached", "--name-only"])) throw new Error("core 에 이미 스테이징된 변경이 있습니다. 커밋하거나 내린 뒤 다시 돌립니다");
    stage(repo, profile, paths, service, ruleset);
  }
  gate(repo, ruleset);
  const diff = git(repo, ["diff", "--cached", "--no-ext-diff", "--no-color"]);
  if (diff.length > LIMIT) throw new Error(`변경이 ${diff.length}자라 의미 검사를 할 수 없습니다. ${LIMIT}자 아래로 나눠 올립니다`);
  let findings = null;
  let failure;
  try {
    findings = ask(SYSTEM, SCHEMA, diff).findings;
  } catch (error) {
    failure = error.message;
  }
  const tree = git(repo, ["write-tree"]);
  writeFileSync(recordPath(repo), JSON.stringify({ tree }));
  return { tree, findings, failure, stat: git(repo, ["diff", "--cached", "--stat"]), author: git(repo, ["var", "GIT_AUTHOR_IDENT"]).replace(/ \d+ [+-]\d+$/, ""), url: git(repo, ["remote", "get-url", "--push", "origin"]) };
}

/** 2단계: 사용자가 승인한 바로 그 내용만 커밋한다. */
export function commitApproved({ repo, tree, message }) {
  if (!message) throw new Error("커밋 제목을 --message 로 줍니다");
  const ruleset = rules({ publicOnly: false });
  gate(repo, ruleset);
  const path = recordPath(repo);
  const reviewed = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")).tree : undefined;
  if (reviewed !== tree || git(repo, ["write-tree"]) !== tree) throw new Error("검사하고 승인받은 내용과 지금 스테이징된 내용이 다릅니다. promote 를 다시 돌려 승인받습니다");
  const found = lintFile("커밋 제목", message, ruleset);
  if (found.length) throw new Error(blockedBy(found));
  execFileSync("git", ["-C", repo, "commit", "-m", message], { stdio: ["ignore", "inherit", "inherit"] });
  rmSync(path);
  return git(repo, ["rev-parse", "--short", "HEAD"]);
}
