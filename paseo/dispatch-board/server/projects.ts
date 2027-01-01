import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { PaseoApi } from "./paseo-api";
import { OTHER_PROJECT_ID, type UserProject } from "../shared/contracts";
import { getBoard } from "./board";
import { rename } from "./core/system";
import { cli } from "./exec";
import { watchFile } from "./file-changes";
import { listAllWorkspaces } from "./list-all";
import { dataFile, fullPath, samePath } from "./paths";
import { settings } from "./settings";

/** 사용자 프로젝트 정의. 목록 순서가 화면 순서다. */
const projectsPath = () => dataFile("board-projects.json");
/** 「새 세션 시작」이 고른 프로젝트를 세션에 적어 둔다. 카드가 세션에 이어지기 전의 첫 세션 열기가 이것을 본다. */
export const PROJECT_METADATA_KEY = "dispatch-board.project";

async function readProjects(): Promise<UserProject[]> {
  if (!existsSync(projectsPath())) return [];
  const data = JSON.parse(await readFile(projectsPath(), "utf8")) as { projects?: UserProject[] };
  return data.projects ?? [];
}

export async function loadProjects(): Promise<UserProject[]> {
  watchFile("projects", projectsPath());
  try {
    return await readProjects();
  } catch (error) {
    // 파일이 깨져도 보드 동기화가 멈추지 않게 프로젝트 없음으로 본다.
    console.error("[dispatch-board] board-projects.json 을 읽지 못함", error);
    return [];
  }
}

/** 「기타」: 레포 없는 일을 여는 폴더. 정의 파일에는 없고 고르는 곳에만 프로젝트처럼 나온다. */
export const otherProject = (): UserProject => ({ id: OTHER_PROJECT_ID, name: settings.otherProjectName, main: fullPath(settings.otherDir), subs: [] });

/** Paseo 는 없는 폴더를 열지 못하므로 「기타」 폴더를 열기 전에 만든다. */
export async function ensureOtherDir() {
  const { main } = otherProject();
  await mkdir(main, { recursive: true });
  return main;
}

async function writeProjects(projects: UserProject[]) {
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

/** 화면과 도구의 저장을 하나씩 한다. 파일이 깨져 읽지 못하면 빈 목록으로 덮지 않게 저장하지 않는다. */
let editing: Promise<unknown> = Promise.resolve();
function editProjects(edit: (projects: UserProject[]) => UserProject[]) {
  const next = editing.then(async () => {
    const projects = await readProjects().catch((error) => {
      throw new Error(`${projectsPath()} 을 읽지 못해 저장하지 않았습니다: ${error instanceof Error ? error.message : error}`);
    });
    return writeProjects(edit(projects));
  });
  editing = next.catch(() => {});
  return next;
}

/** 화면이 보낸 목록 전체를 그 순서로 저장한다. */
export const saveProjects = (projects: UserProject[]) => editProjects(() => projects);

/** 에이전트가 적은 경로를 화면이 저장하는 것과 같은 원본 레포의 경로로. */
async function repoPath(path: string) {
  const root = await gitRoot(fullPath(path));
  if (!root) throw new Error(`${path} 는 git 레포가 아닙니다.`);
  return root;
}

function findProject(projects: readonly UserProject[], id: string) {
  const project = projects.find((p) => p.id === id);
  if (!project) throw new Error(`프로젝트 ${id} 가 없습니다. projects_list 로 id 를 확인하세요.`);
  return project;
}

function newId(projects: readonly UserProject[]) {
  let at = Date.now();
  while (projects.some((p) => p.id === `prj-${at.toString(36)}`)) at++;
  return `prj-${at.toString(36)}`;
}

/** 프로젝트 하나를 만들거나(id 없음) 준 값만 고친다. index 는 화면에서의 자리(0 이 맨 위). */
export async function putProject(input: { id?: string; name?: string; main?: string; subs?: string[]; index?: number }) {
  const main = input.main === undefined ? undefined : await repoPath(input.main);
  const subs = input.subs && (await Promise.all(input.subs.map(repoPath)));
  let id = input.id;
  const { projects } = await editProjects((list) => {
    const old = input.id === undefined ? undefined : findProject(list, input.id);
    const name = (input.name ?? old?.name)?.trim();
    const repo = main ?? old?.main;
    if (!name || !repo) throw new Error("프로젝트에는 name 과 main 이 있어야 합니다.");
    if (name !== old?.name && list.some((p) => p.name === name)) throw new Error(`이름이 「${name}」 인 프로젝트가 이미 있습니다. 고치려면 id 를 주세요.`);
    id = old?.id ?? newId(list);
    const project = { id, name, main: repo, subs: subs ?? old?.subs ?? [] };
    if (old && input.index === undefined) return list.map((p) => (p === old ? project : p));
    const rest = list.filter((p) => p !== old);
    rest.splice(input.index ?? rest.length, 0, project);
    return rest;
  });
  return findProject(projects, id as string);
}

/** 프로젝트 정의만 지운다. 레포와 세션은 그대로다. */
export async function removeProject(id: string) {
  let removed: UserProject | undefined;
  await editProjects((list) => {
    removed = findProject(list, id);
    return list.filter((p) => p !== removed);
  });
  return removed as UserProject;
}

/** 사용자가 레포 목록에 직접 더한 것과 뺀 것. 뺀 것은 저절로 찾은 레포도 숨긴다. */
interface RepoEdits {
  added: string[];
  hidden: string[];
}
const reposPath = () => dataFile("board-repos.json");

async function readRepoEdits(): Promise<RepoEdits> {
  if (!existsSync(reposPath())) return { added: [], hidden: [] };
  const data = JSON.parse(await readFile(reposPath(), "utf8")) as Partial<RepoEdits>;
  return { added: data.added ?? [], hidden: data.hidden ?? [] };
}

const has = (paths: readonly string[], path: string) => paths.some((p) => samePath(p, path));

let editingRepos: Promise<unknown> = Promise.resolve();
/** 레포 목록에 더하거나 뺀다. 폴더와 프로젝트 정의는 건드리지 않는다. */
export function editRepoList(input: { path: string; action: "add" | "remove" }) {
  const next = editingRepos.then(async () => {
    const edits = await readRepoEdits().catch((error) => {
      throw new Error(`${reposPath()} 을 읽지 못해 저장하지 않았습니다: ${error instanceof Error ? error.message : error}`);
    });
    // 탐색기의 「경로로 복사」는 따옴표를 붙인다.
    const given = input.path.trim().replace(/^"(.*)"$/, "$1");
    // 뺀 것을 다시 넣을 때는 적어 둔 경로를 그대로 쓴다. 워크트리나 지워진 폴더는 git 으로 다시 풀면 다른 경로가 되거나 실패한다.
    const path = input.action === "remove" ? input.path : has(edits.hidden, fullPath(given)) ? fullPath(given) : await repoPath(given);
    const user = (await loadProjects()).find((p) => has([p.main, ...p.subs], path));
    if (input.action === "remove" && user) throw new Error(`프로젝트 「${user.name}」 에서 쓰는 레포라 뺄 수 없습니다.`);
    const without = (paths: string[]) => paths.filter((p) => !samePath(p, path));
    const saved: RepoEdits =
      input.action === "add"
        ? { added: [...without(edits.added), path], hidden: without(edits.hidden) }
        : { added: without(edits.added), hidden: [...without(edits.hidden), path] };
    const tmp = `${reposPath()}.tmp`;
    await mkdir(dirname(tmp), { recursive: true });
    await writeFile(tmp, `${JSON.stringify(saved, null, 2)}\n`);
    await rename(tmp, reposPath());
  });
  editingRepos = next.catch(() => {});
  return next;
}

const byName = (a: string, b: string) => basename(a).localeCompare(basename(b));

/** 고를 수 있는 레포: 설정 reposDir 바로 아래 git 레포, Paseo 워크스페이스의 git 프로젝트, 직접 더한 레포. 뺀 것은 hidden 으로 따로 준다. 프로젝트가 쓰는 레포는 늘 있다. */
export async function listRepos(paseo: PaseoApi) {
  const edits = await readRepoEdits().catch((error): RepoEdits => {
    console.error("[dispatch-board] board-repos.json 을 읽지 못함", error);
    return { added: [], hidden: [] };
  });
  const used = (await loadProjects()).flatMap((p) => [p.main, ...p.subs]);
  const repos = [...used];
  for (const path of [...(await foundRepos(paseo)), ...edits.added.filter((path) => existsSync(path))]) if (!has(repos, path) && !has(edits.hidden, path)) repos.push(path);
  return { repos: [...new Set(repos)].sort(byName), hidden: edits.hidden.filter((path) => !has(used, path)).sort(byName) };
}

export const listRepoCandidates = async (paseo: PaseoApi) => (await listRepos(paseo)).repos;

/** 저절로 찾은 레포. */
async function foundRepos(paseo: PaseoApi) {
  const repos = new Set<string>();
  for (const entry of await readdir(settings.reposDir, { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory() && existsSync(join(settings.reposDir, entry.name, ".git"))) repos.add(join(settings.reposDir, entry.name));
  }
  const workspaces = await listAllWorkspaces(paseo).catch(() => null);
  for (const w of workspaces?.entries ?? []) if (w.projectKind === "git" && w.projectRootPath) repos.add(w.projectRootPath);
  return repos;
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
