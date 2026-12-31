import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PaseoApi } from "./paseo-api";
import type { FinishInfo } from "../shared/finish";
import { isInside } from "./core/system";
import { cli } from "./exec";
import { settings } from "./settings";

const RUNS = join(homedir(), ".cache", "ui-diff", "runs.jsonl");
const TRUNK = /^(?:main|master|dev|develop|release\/.*)$/;
const UI_FILE = /\.(?:tsx|jsx|css|scss|svg|html)$/;

/** 이 브랜치에서 ui-diff 를 마지막으로 돌린 시각. */
async function comparedAt(branch: string) {
  const lines = (await readFile(RUNS, "utf8").catch(() => "")).split("\n");
  for (const line of lines.reverse()) {
    if (!line.includes(`"branch":${JSON.stringify(branch)}`)) continue;
    try {
      return Date.parse((JSON.parse(line) as { at: string }).at);
    } catch {
      continue; // 쓰는 도중의 잘린 줄
    }
  }
  return 0;
}

export async function getFinishInfo(paseo: PaseoApi, workspaceId: string): Promise<{ info: FinishInfo | null }> {
  const dir = (await paseo.workspaces.ref(workspaceId).refresh())?.workspaceDirectory;
  // PR 없이 바로 푸시하는 레포에서는 마무리할 것을 묻지 않는다.
  if (!dir || settings.directRepos.some((repo) => isInside(dir, repo))) return { info: null };
  const git = async (...args: string[]) => (await cli("git", ["-C", dir, ...args])).trimEnd();
  const branch = await git("branch", "--show-current").catch(() => "");
  if (!branch || TRUNK.test(branch)) return { info: null };
  const refs = (await git("for-each-ref", "refs/remotes/origin", "--format=%(refname:lstrip=3)")).split("\n");
  const trunk = refs.includes("main") ? "main" : refs.includes("master") ? "master" : null;
  if (!trunk) return { info: null };

  const today = new Date();
  const from = `release/${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, "0")}${String(today.getDate()).padStart(2, "0")}`;
  const releases = refs.filter((ref) => /^release\/\d{8}$/.test(ref) && ref >= from).sort();
  const bases = [...releases, trunk];
  // 스쿼시로 머지하면 이미 나간 커밋도 `base...HEAD` 에 남는다. 합쳐 봤을 때 base 에서 달라지는 파일만 센다.
  const left = async (base: string) => {
    const at = `origin/${base}`;
    let conflict = false;
    const tree = await git("merge-tree", "--write-tree", at, "HEAD").catch((e: { stdout?: string }) => ((conflict = true), e.stdout ?? "")); // 충돌이면 1 로 끝나고 트리는 그대로 준다.
    if (conflict) {
      // 머지한 뒤 남이 같은 곳을 또 고치면 다 나간 브랜치도 충돌한다. 커밋을 하나로 뭉쳐 base 에 같은 변경이 있는지 본다.
      const squashed = await git("commit-tree", "HEAD^{tree}", "-p", await git("merge-base", at, "HEAD"), "-m", "squash");
      if ((await git("cherry", at, squashed)).startsWith("-")) return [];
    }
    return (await git("diff", "--name-only", at, tree.split("\n")[0])).split("\n").filter(Boolean);
  };
  const [perBase, dirty] = await Promise.all([Promise.all(bases.map(left)), git("status", "--porcelain", "-z", "--no-renames")]);
  // release 에서 딴 브랜치를 main 과 견주면 남의 파일까지 세므로 가장 적게 남는 쪽을 쓴다. 어느 한 곳에 다 들어갔으면 0 이다.
  const committed = perBase.reduce((a, b) => (b.length < a.length ? b : a));
  const files = new Set([...committed, ...dirty.split("\0").map((line) => line.slice(3)).filter(Boolean)]);
  if (files.size === 0) return { info: null };
  const screens = [...files].filter((file) => UI_FILE.test(file));
  let compared = false;
  if (screens.length > 0) {
    const at = await comparedAt(branch);
    const changed = await Promise.all(screens.map((file) => stat(join(dir, file)).then((s) => s.mtimeMs, () => 0)));
    compared = at > Math.max(...changed);
  }
  return { info: { branch, files: files.size, ui: screens.length > 0, compared, bases, dev: refs.includes("dev") } };
}
