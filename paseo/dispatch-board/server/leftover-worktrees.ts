import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import type { PaseoApi } from "./paseo-api";
import { expandHome, isInside, rename, WINDOWS } from "./core/system";
import { cli } from "./exec";
import { listAllAgents, listAllWorkspaces } from "./list-all";
import { parentOf, type TreeAgent } from "./sessions";
import { ARCHIVE_GRACE_MS } from "./watch";
import { paseoFile } from "./paths";
import { winProcs, type WinProcess } from "./ports";

/*
 * 보관된 하위 세션이 남긴 워크트리를 치운다. 세션을 보관해도 Paseo 는 워크트리를 남기고, 하루 한 번 도는 disk-cleanup.sh 는 상위 세션이
 * 살아 있으면 건너뛴다. 분배 세션은 며칠씩 살아 있어, 끝난 하위 세션의 워크트리(하나에 2GB 안팎)가 20개 쌓여 디스크가 0GB 가 됐다(2026-12-25).
 * 살아 있는 상위 세션이 그 안에서 서버를 돌리고 있을 수 있으므로(2026-12-18) 워크트리를 쓰는 프로세스가 있으면 건드리지 않는다.
 * 최상위 세션의 워크트리는 보관을 풀고 이어 쓸 수 있어 disk-cleanup.sh 에 맡긴다.
 */

const worktrees = () => paseoFile("worktrees");
/** Windows 에서 지우기로 한 폴더를 옮겨 두는 곳. 지우다 앱이 꺼져도 다음 점검이 여기 남은 것을 마저 지운다. */
const removing = () => paseoFile("worktrees", ".removing");
/** 다시 만들 수 있는 폴더. 커밋·푸시 안 한 작업이 있어 워크트리를 남길 때도 지운다(용량의 대부분). */
const REBUILDABLE = /(?:^|\/)(?:node_modules|\.next|\.turbo)\/$/;

/** 파일이 수십만 개라 디스크가 바쁘면 몇 분 걸린다. */
const REMOVE_TIMEOUT_MS = 10 * 60_000;

export interface LeftoverWorktree {
  dir: string;
  /** 커밋 안 한 변경이나 원격에 없는 커밋. 있으면 워크트리는 남기고 rebuildable 만 지운다. */
  unsaved: boolean;
  rebuildable: string[];
}

const folder = (path: string) => resolve(expandHome(path));

/** Windows 에서 셸·개발 도구의 작업 폴더를 읽지 못하면(관리자 권한으로 띄운 터미널 등) 어디를 쓰는지 알 수 없다. */
const TOOL = /^(?:node|bun|deno|python[\d.]*|ruby|php|git|bash|sh|zsh|cmd|powershell|pwsh|code|cursor)\.exe$/i;

/** Windows 의 processText. 지금 쓰는 곳을 알 수 없는 프로세스가 있으면 null. */
async function windowsProcessText() {
  const all = await winProcs();
  const unknown = (found: WinProcess[]) => found.filter((p) => p.cwd === null && TOOL.test(p.name)).map((p) => p.pid);
  // 조회하는 사이 끝난 프로세스도 읽지 못한 것으로 나와 한 번 더 본다.
  const first = unknown(all);
  const again = first.length ? await winProcs("--pid", first.join(",")) : [];
  if (unknown(again).length) return null;
  return [...all, ...again].map((p) => `${p.cwd ?? ""}\n${p.command ?? ""}`).join("\n");
}

/**
 * 프로세스 목록에서 찾을 워크트리 경로. Windows 에서는 같은 폴더를 `C:\…`·`C:/…`·`/c/…` 로 적고 홈 폴더 이름을 줄여 적기도 해(`USER~1`),
 * 어느 표기에나 있는 `/worktrees/` 뒤로만 찾는다.
 */
const needleOf = (dir: string) => (WINDOWS ? comparable(`/worktrees/${relative(worktrees(), dir)}`) : dir);
const comparable = (text: string) => (WINDOWS ? text.replace(/[\\/]+/g, "/").toLowerCase() : text);

/** 프로세스의 작업 폴더와 명령줄. 다른 폴더에서 돌며 워크트리 경로를 인자로 받는 것(측정 도구 등)도 쓰는 중이다. */
async function processText() {
  if (WINDOWS) return windowsProcessText();
  // lsof 는 못 읽는 프로세스가 하나만 있어도 결과를 내고 1 로 끝난다.
  const cwds = await cli("lsof", ["-d", "cwd", "-Fn"]).catch((error: { stdout?: string }) => {
    if (!error.stdout) throw error;
    return error.stdout;
  });
  return `${cwds}\n${await cli("ps", ["-axww", "-o", "command="])}`;
}

/** 치울 워크트리: 거기서 돈 세션이 모두 하위 세션이고, 모두 보관된 지 유예가 지났고, 쓰는 프로세스가 없는 것. */
export async function findLeftoverWorktrees(paseo: PaseoApi): Promise<LeftoverWorktree[]> {
  // 보관된 것까지 세션을 다 읽으면 수백 개라, 워크트리 워크스페이스만 받고 세션은 워크트리마다 걸러 받는다. 데몬의 cwd 필터는 그 폴더와 아래를 고른다.
  const { entries: workspaces } = await listAllWorkspaces(paseo, { filter: { cwd: `${worktrees()}/` } });
  const finished: string[] = [];
  for (const w of workspaces) {
    const dir = w.workspaceDirectory && folder(w.workspaceDirectory);
    if (w.workspaceKind !== "worktree" || w.archivingAt || !dir || !isInside(dir, worktrees()) || isInside(worktrees(), dir)) continue;
    const users: TreeAgent[] = [];
    let done = true;
    // cwd 로 거르면 데몬이 세션을 모두 훑으므로, 워크스페이스의 세션만으로 탈락하면 묻지 않는다.
    for (const by of [{ workspaceId: w.id }, { cwd: dir }]) {
      const { entries } = await listAllAgents(paseo, { filter: { ...by, includeArchived: true } });
      users.push(...entries.map((e) => e.agent).filter((a) => a.workspaceId === w.id || isInside(folder(a.cwd), dir)));
      done = users.every((a) => parentOf(a) && a.archivedAt && Date.now() - new Date(a.archivedAt).getTime() > ARCHIVE_GRACE_MS);
      if (!done) break;
    }
    if (users.length && done) finished.push(dir);
  }
  if (!finished.length) return [];
  const running = await processText();
  if (running === null) {
    console.log(`[dispatch-board] 작업 폴더를 읽을 수 없는 셸이나 개발 도구가 돌고 있어 끝난 하위 세션 워크트리 ${finished.length}개를 남김`);
    return [];
  }
  const text = comparable(running);
  const found: LeftoverWorktree[] = [];
  for (const dir of finished) {
    // 이름이 앞부분만 같은 다른 워크트리(a1 과 a1b)를 쓰는 것과 가른다.
    if (text.split(needleOf(dir)).slice(1).some((rest) => !/^[\w.-]/.test(rest))) continue;
    try {
      const status = (await cli("git", ["-C", dir, "status", "--porcelain", "--ignored=matching", "-z"])).split("\0").filter(Boolean);
      const unpushed = (await cli("git", ["-C", dir, "rev-list", "-1", "HEAD", "--not", "--remotes"])).trim();
      const unsaved = Boolean(unpushed) || status.some((line) => !line.startsWith("!! "));
      const rebuildable = status.flatMap((line) => (line.startsWith("!! ") && REBUILDABLE.test(line.slice(3)) ? [join(dir, line.slice(3))] : []));
      if (!unsaved || rebuildable.length) found.push({ dir, unsaved, rebuildable });
    } catch (error) {
      console.error(`[dispatch-board] 워크트리 상태 읽기 실패, 남김: ${dir}`, error instanceof Error ? error.message : error);
    }
  }
  return found;
}

/**
 * Windows 에서 폴더를 removing 으로 옮긴다. 그 안을 작업 폴더로 쓰거나 파일을 연 프로세스가 있으면 이름을 바꾸지 못하므로, 하나도 지우기 전에
 * 던지고 그대로 남는다.
 */
async function moveAway(path: string) {
  await mkdir(removing(), { recursive: true });
  await rename(resolve(path), join(removing(), randomUUID()));
}

/** git 은 폴더 연결(junction)을 따라 들어가 그 너머의 원본까지 지울 수 있고 긴 경로에서 멈추므로, 연결만 지우는 Node 로 지운다. */
async function emptyRemoving() {
  for (const name of await readdir(removing()).catch(() => [])) {
    await rm(join(removing(), name), { recursive: true, force: true, maxRetries: 5 }).catch((error: unknown) => {
      console.error("[dispatch-board] 옮겨 둔 폴더 삭제 실패, 다음 점검에서 다시 지움", error instanceof Error ? error.message : error);
    });
  }
}

/** Windows 에서 워크트리를 지운다. 폴더를 먼저 옮기면 git 이 안을 볼 수 없으므로, 강제하지 않은 `git worktree remove` 가 막는 것을 여기서 막는다. */
async function removeWindowsWorktree(dir: string, forget: () => Promise<unknown>) {
  if ((await cli("git", ["-C", dir, "status", "--porcelain", "--ignore-submodules=none"])).trim()) throw new Error("커밋 안 한 변경이 생겼습니다");
  const modules = (await cli("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-path", "modules"])).trim();
  const links = (await cli("git", ["-C", dir, "ls-files", "--stage", "-z"])).split("\0").filter((line) => line.startsWith("160000 "));
  if (existsSync(modules) || links.some((line) => existsSync(join(dir, line.slice(line.indexOf("\t") + 1), ".git")))) throw new Error("서브모듈이 있습니다");
  // 기록을 지우기 전에는 되돌릴 수 있게 옆에 둔다. removing 에 든 것은 묻지 않고 지운다.
  const aside = `${dir}.removing`;
  await rename(dir, aside);
  try {
    await forget(); // 폴더가 없으면 git 은 워크트리 기록만 지운다.
  } catch (error) {
    await rename(aside, dir);
    throw error;
  }
  await moveAway(aside);
}

export async function removeLeftoverWorktrees(paseo: PaseoApi) {
  for (const { dir, unsaved, rebuildable } of await findLeftoverWorktrees(paseo)) {
    try {
      if (unsaved) {
        for (const path of rebuildable) await (WINDOWS ? moveAway(path) : rm(path, { recursive: true, force: true }));
        console.log(`[dispatch-board] 끝난 하위 세션 워크트리의 의존성·빌드 캐시 ${rebuildable.length}개 삭제(커밋·푸시 안 한 작업이 있어 워크트리는 남김): ${dir}`);
        continue;
      }
      // 강제하지 않아 그사이 커밋 안 한 변경이 생겼으면 git 이 막는다. 워크스페이스는 폴더가 없어진 것을 본 Paseo 가 보관한다. Paseo 의
      // 워크스페이스 보관은 폴더 삭제가 실패해도 기록은 보관해, 남은 폴더가 다음 점검에서 빠지므로 쓰지 않는다.
      const gitDir = (await cli("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"])).trim();
      const forget = () => cli("git", ["--git-dir", gitDir, "worktree", "remove", dir], { timeout: REMOVE_TIMEOUT_MS });
      await (WINDOWS ? removeWindowsWorktree(dir, forget) : forget());
      console.log(`[dispatch-board] 끝난 하위 세션 워크트리 삭제: ${dir}`);
    } catch (error) {
      console.error(`[dispatch-board] 끝난 하위 세션 워크트리 정리 실패: ${dir}`, error instanceof Error ? error.message : error);
    }
  }
  if (WINDOWS) await emptyRemoving();
}
