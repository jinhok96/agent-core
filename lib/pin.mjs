import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { checkoutCore, readFiles, readProfile } from "./profile.mjs";
import { buildTargets } from "./targets.mjs";

const git = (repo, args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const SKIP = new Set([".git", ".claude", "node_modules"]);

/** 프로필 파일이 core 에서 앉는 자리들. promote 가 옮기는 자리와 같다. */
const corePaths = (path, provider) =>
  /^(agents|skills|scripts|routines)\//.test(path) ? [`agent/${path}`, `adapters/${provider}/${path}`]
  : path.startsWith("instructions/") ? [`agent/${path}`]
  : path.startsWith(`providers/${provider}/model-guide/`) ? [`adapters/${provider}/${path.slice(`providers/${provider}/`.length)}`]
  : path.startsWith("paseo/") ? [path]
  : [];

/**
 * 프로필의 core 버전을 ref 로 올린다. core 로 올라가 똑같아진 프로필 파일은 지운다.
 * 새 버전으로 합쳐지는지 사본에서 먼저 보고, 안 되면 프로필을 고치지 않는다. 커밋은 하지 않는다.
 */
export async function pin({ repo, dir, ref = "origin/main", home }) {
  try {
    git(repo, ["fetch", "--quiet", "--tags", "origin"]);
  } catch {
    throw new Error("core 의 origin 을 받지 못했습니다");
  }
  let sha;
  try {
    sha = git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  } catch {
    throw new Error(`core 에 ${ref} 가 없습니다`);
  }
  // 이 기기에만 있는 커밋을 적으면 다른 기기에서 설치되지 않는다.
  const branches = git(repo, ["branch", "-r", "--contains", sha, "--format=%(refname:short)"]).split("\n").filter(Boolean);
  if (!branches.length) throw new Error(`${ref}(${sha.slice(0, 7)}) 는 아직 푸시하지 않은 커밋입니다`);

  const was = readProfile(dir).core;
  const work = mkdtempSync(join(tmpdir(), "agent-core-pin-"));
  const coreDir = checkoutCore(repo, sha);
  try {
    const copy = join(work, "profile");
    cpSync(dir, copy, { recursive: true, filter: (path) => path === dir || !SKIP.has(basename(path)) });
    const profile = readProfile(copy);
    const drop = [];
    for (const [path, file] of readFiles(copy)) {
      const [twin] = corePaths(path, profile.provider).map((at) => join(coreDir, at)).filter(existsSync);
      if (!twin || profile.overrides.includes(path)) continue;
      if (readFileSync(twin).equals(file.content)) drop.push(path);
      // 지침은 이름이 겹쳐도 이어 붙으므로 여기서 잡지 않으면 같은 규칙이 두 번 들어간다.
      else if (path.startsWith("instructions/")) throw new Error(`${path} 가 core 에도 있고 내용이 다릅니다. 프로필에서 지우거나 이름을 바꿉니다`);
    }
    for (const path of drop) rmSync(join(copy, path));
    const text = readFileSync(join(dir, "profile.json"), "utf8").replace(/("core"\s*:\s*)"[^"]*"/, `$1"${sha}"`);
    if (JSON.parse(text).core !== sha) throw new Error("profile.json 의 core 칸을 고치지 못했습니다. 직접 적습니다");
    writeFileSync(join(copy, "profile.json"), text);
    await buildTargets({ repo, coreDir, profile: readProfile(copy), home });

    for (const path of drop) rmSync(join(dir, path));
    writeFileSync(join(dir, "profile.json"), text);
    let log = [];
    try {
      log = git(repo, ["log", "--oneline", "--no-merges", `${was}..${sha}`]).split("\n").filter(Boolean);
    } catch {}
    return { was, sha, drop, log, merged: branches.includes("origin/main") };
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(coreDir, { recursive: true, force: true });
  }
}
