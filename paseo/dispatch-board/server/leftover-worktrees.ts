import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { PaseoApi } from "./paseo-api";
import { cli, HOME } from "./exec";
import { listAllAgents, listAllWorkspaces } from "./list-all";
import { parentOf, type TreeAgent } from "./sessions";
import { ARCHIVE_GRACE_MS } from "./watch";
import { paseoFile } from "./paths";

/*
 * 보관된 하위 세션이 남긴 워크트리를 치운다. 세션을 보관해도 Paseo 는 워크트리를 남기고, 하루 한 번 도는 disk-cleanup.sh 는 상위 세션이
 * 살아 있으면 건너뛴다. 분배 세션은 며칠씩 살아 있어, 끝난 하위 세션의 워크트리(하나에 2GB 안팎)가 20개 쌓여 디스크가 0GB 가 됐다(2026-12-25).
 * 살아 있는 상위 세션이 그 안에서 서버를 돌리고 있을 수 있으므로(2026-12-18) 워크트리를 쓰는 프로세스가 있으면 건드리지 않는다.
 * 최상위 세션의 워크트리는 보관을 풀고 이어 쓸 수 있어 disk-cleanup.sh 에 맡긴다.
 */

const worktrees = () => `${paseoFile("worktrees")}/`;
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

const inside = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`);

/** 프로세스의 작업 폴더와 명령줄. 다른 폴더에서 돌며 워크트리 경로를 인자로 받는 것(측정 도구 등)도 쓰는 중이다. */
async function processText() {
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
  const { entries: workspaces } = await listAllWorkspaces(paseo, { filter: { cwd: worktrees() } });
  const finished: string[] = [];
  for (const w of workspaces) {
    const dir = w.workspaceDirectory?.replace(/^~/, HOME).replace(/\/+$/, "");
    if (w.workspaceKind !== "worktree" || w.archivingAt || !dir?.startsWith(worktrees())) continue;
    const users: TreeAgent[] = [];
    let done = true;
    // cwd 로 거르면 데몬이 세션을 모두 훑으므로, 워크스페이스의 세션만으로 탈락하면 묻지 않는다.
    for (const by of [{ workspaceId: w.id }, { cwd: dir }]) {
      const { entries } = await listAllAgents(paseo, { filter: { ...by, includeArchived: true } });
      users.push(...entries.map((e) => e.agent).filter((a) => a.workspaceId === w.id || inside(a.cwd.replace(/^~/, HOME), dir)));
      done = users.every((a) => parentOf(a) && a.archivedAt && Date.now() - new Date(a.archivedAt).getTime() > ARCHIVE_GRACE_MS);
      if (!done) break;
    }
    if (users.length && done) finished.push(dir);
  }
  if (!finished.length) return [];
  const running = await processText();
  const found: LeftoverWorktree[] = [];
  for (const dir of finished) {
    // 이름이 앞부분만 같은 다른 워크트리(a1 과 a1b)를 쓰는 것과 가른다.
    if (running.split(dir).slice(1).some((rest) => !/^[\w.-]/.test(rest))) continue;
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

export async function removeLeftoverWorktrees(paseo: PaseoApi) {
  for (const { dir, unsaved, rebuildable } of await findLeftoverWorktrees(paseo)) {
    try {
      if (unsaved) {
        for (const path of rebuildable) await rm(path, { recursive: true, force: true });
        console.log(`[dispatch-board] 끝난 하위 세션 워크트리의 의존성·빌드 캐시 ${rebuildable.length}개 삭제(커밋·푸시 안 한 작업이 있어 워크트리는 남김): ${dir}`);
        continue;
      }
      // 강제하지 않아 그사이 커밋 안 한 변경이 생겼으면 git 이 막는다. 워크스페이스는 폴더가 없어진 것을 본 Paseo 가 보관한다. Paseo 의
      // 워크스페이스 보관은 폴더 삭제가 실패해도 기록은 보관해, 남은 폴더가 다음 점검에서 빠지므로 쓰지 않는다.
      const gitDir = (await cli("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"])).trim();
      await cli("git", ["--git-dir", gitDir, "worktree", "remove", dir], { timeout: REMOVE_TIMEOUT_MS });
      console.log(`[dispatch-board] 끝난 하위 세션 워크트리 삭제: ${dir}`);
    } catch (error) {
      console.error(`[dispatch-board] 끝난 하위 세션 워크트리 정리 실패: ${dir}`, error instanceof Error ? error.message : error);
    }
  }
}
