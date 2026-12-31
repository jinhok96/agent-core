import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { PaseoApi } from "./paseo-api";
import type { UserProject } from "../shared/contracts";
import { getBoard } from "./board";
import { rename } from "./core/system";
import { cli } from "./exec";
import { watchFile } from "./file-changes";
import { listAllWorkspaces } from "./list-all";
import { dataFile, samePath } from "./paths";
import { settings } from "./settings";

/** 사용자 프로젝트 정의. 목록 순서가 화면 순서다. */
const projectsPath = () => dataFile("board-projects.json");
/** 「새 세션 시작」이 고른 프로젝트를 세션에 적어 둔다. 카드가 세션에 이어지기 전의 첫 세션 열기가 이것을 본다. */
export const PROJECT_METADATA_KEY = "dispatch-board.project";

export async function loadProjects(): Promise<UserProject[]> {
  watchFile("projects", projectsPath());
  if (!existsSync(projectsPath())) return [];
  try {
    const data = JSON.parse(await readFile(projectsPath(), "utf8")) as { projects?: UserProject[] };
    return data.projects ?? [];
  } catch (error) {
    // 파일이 깨져도 보드 동기화가 멈추지 않게 프로젝트 없음으로 본다.
    console.error("[dispatch-board] board-projects.json 을 읽지 못함", error);
    return [];
  }
}

export async function saveProjects(projects: UserProject[]) {
  const cleaned = projects.map((p) => ({
    id: p.id,
    name: p.name.trim(),
    main: p.main,
    subs: [...new Set(p.subs)].filter((s) => s !== p.main),
  }));
  const tmp = `${projectsPath()}.tmp`;
  await mkdir(dirname(tmp), { recursive: true });
  await writeFile(tmp, `${JSON.stringify({ projects: cleaned }, null, 2)}\n`);
  await rename(tmp, projectsPath());
  return { projects: cleaned };
}

/** 고를 수 있는 레포: ~/repos 바로 아래 git 레포와 Paseo 워크스페이스의 git 프로젝트. */
export async function listRepoCandidates(paseo: PaseoApi) {
  const repos = new Set<string>();
  for (const entry of await readdir(settings.reposDir, { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory() && existsSync(join(settings.reposDir, entry.name, ".git"))) repos.add(join(settings.reposDir, entry.name));
  }
  const workspaces = await listAllWorkspaces(paseo).catch(() => null);
  for (const w of workspaces?.entries ?? []) if (w.projectKind === "git" && w.projectRootPath) repos.add(w.projectRootPath);
  for (const p of await loadProjects()) [p.main, ...p.subs].forEach((r) => repos.add(r));
  return [...repos].sort((a, b) => basename(a).localeCompare(basename(b)));
}

const roots = new Map<string, string | null>();

async function gitRoot(cwd: string): Promise<string | null> {
  try {
    const common = (await cli("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], { timeout: 5_000 })).trim();
    // git 은 Windows 에서도 `C:/…` 로 준다.
    return common ? resolve(common.replace(/\/\.git\/?$/, "")) : null;
  } catch {
    return null;
  }
}

/**
 * 폴더가 속한 git 레포의 원본 경로(워크트리면 그 원본). git 이 아니거나 폴더가 사라졌으면 null.
 * Paseo 워크트리(`~/.paseo/worktrees/<레포별 폴더>/<이름>`)가 지워졌으면 같은 레포별 폴더의 다른 워크트리로 원본을 찾는다.
 */
async function repoRoot(cwd: string): Promise<string | null> {
  if (roots.has(cwd)) return roots.get(cwd) ?? null;
  let root = await gitRoot(cwd);
  const repoDir = root ? null : cwd.match(/^(.*[\\/]\.paseo[\\/]worktrees[\\/][^\\/]+)[\\/]/)?.[1];
  for (const sibling of repoDir ? await readdir(repoDir).catch(() => []) : []) {
    root = await gitRoot(join(repoDir as string, sibling));
    if (root) break;
  }
  // git 이 아닌 폴더는 나중에 레포가 될 수 있어(워크트리 만드는 중 등) 캐시하지 않는다. 사라진 폴더만 기억한다.
  if (root || !existsSync(cwd)) roots.set(cwd, root);
  return root;
}

function match(projects: readonly UserProject[], same: (path: string) => boolean): string | null {
  return projects.find((p) => same(p.main))?.id ?? projects.find((p) => p.subs.some(same))?.id ?? null;
}

/**
 * 세션 폴더로 프로젝트를 고른다. 메인 레포가 같은 프로젝트를 먼저, 없으면 서브 레포로 가진 프로젝트(둘 다 목록 순서).
 * 워크트리가 지워진 보관 세션처럼 레포를 못 읽으면 레포 이름(Paseo 프로젝트 이름)으로 맞춘다.
 */
export async function resolveProject(projects: readonly UserProject[], cwd: string, repoName?: string | null) {
  if (!projects.length) return null;
  const root = (await repoRoot(cwd)) ?? (existsSync(cwd) ? cwd : null);
  const byPath = root ? match(projects, (path) => samePath(path, root)) : null;
  if (byPath || root || !repoName) return byPath;
  return match(projects, (path) => basename(path) === repoName);
}

function projectPrompt(project: UserProject) {
  return [
    `이 세션은 사용자 프로젝트 「${project.name}」 의 작업 세션입니다.`,
    `- 메인 레포: ${project.main} (주로 작업하고 커밋하는 레포)`,
    ...(project.subs.length ? ["- 서브 레포(참조하고, 필요하면 커밋·PR 도 하는 레포):", ...project.subs.map((s) => `  - ${s}`)] : []),
    "요청을 보고 어느 레포에서 작업할지 직접 판단합니다.",
    ...(project.subs.length
      ? [
          "서브 레포를 고칠 때는 그 레포의 원본 체크아웃을 건드리지 말고, 그 레포에서 origin/<기본 브랜치> 기준 새 브랜치로 git worktree 를 따서(`<레포>/.claude/worktrees/<이름>`) 그 안에서 작업·커밋·PR 합니다. 읽기만 할 때는 원본을 그대로 읽어도 됩니다.",
        ]
      : []),
  ].join("\n");
}

/** 세션을 열 때마다 그 세션 프로젝트의 레포 목록을 시스템 프롬프트에 덧붙인다. 「기타」 세션은 그대로 둔다. */
export async function withProjectPrompt(paseo: PaseoApi, request: PluginSessionOpenRequest) {
  if (request.background) return;
  const projects = await loadProjects();
  if (!projects.length) return;
  const picked = request.metadata?.[PROJECT_METADATA_KEY];
  let projectId: string | null = typeof picked === "string" ? picked : null;
  if (!projectId) {
    // 하위 세션은 부모 세션 카드의 프로젝트를 따른다.
    const owner = request.labels?.["paseo.parent-agent-id"] || request.agentId;
    const card = (await getBoard(paseo)).cards.find((c) => c.sessionId === owner);
    projectId = card && (card.projectManual || card.project) ? card.project : await resolveProject(projects, request.cwd);
  }
  const project = projects.find((p) => p.id === projectId);
  if (!project) return;
  return { ...request, appendSystemPrompt: [...(request.appendSystemPrompt ?? []), projectPrompt(project)] };
}
