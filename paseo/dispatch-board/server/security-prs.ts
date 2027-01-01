import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import type { PaseoApi } from "./paseo-api";
import { addSecurityPrCards, finishSecurityPrCards, getBoard, securityPrCards } from "./board";
import { rename } from "./core/system";
import { cli, groupByOwner } from "./exec";
import { listRepos, loadProjects, resolveProject } from "./projects";
import { prStatus } from "./prs";
import { dataFile } from "./paths";

/*
 * 사용자 레포(~/repos·Paseo 워크스페이스·사용자 프로젝트)에 열린 Dependabot 보안 업데이트 PR 을 「진행 중」 카드로 올린다.
 * 이 레포들에는 dependabot.yml(버전 업데이트)이 없어 Dependabot PR 은 모두 보안 업데이트다.
 * 한 번 올린 PR 은 기억해 두고 다시 올리지 않는다(카드를 지워도 되살아나지 않게).
 * 세션 없는 그 카드는 PR 이 머지되거나 닫히면 「완료」로 옮긴다(직접 옮긴 카드는 그대로).
 */
const seenPath = () => dataFile("board-security-prs.json");
/** GitHub 검색어 길이 제한(256자) 안에 들도록 레포를 나눠 검색한다. */
const REPOS_PER_SEARCH = 5;

const slugs = new Map<string, string | null>();

/** 로컬 레포의 GitHub owner/repo. origin 이 GitHub 이 아니면 null. */
async function githubSlug(path: string) {
  if (slugs.has(path)) return slugs.get(path) ?? null;
  const url = await cli("git", ["-C", path, "remote", "get-url", "origin"], { timeout: 5_000 }).catch(() => "");
  const slug = url.trim().match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/)?.[1] ?? null;
  slugs.set(path, slug);
  return slug;
}

async function loadSeen(): Promise<string[]> {
  if (!existsSync(seenPath())) return [];
  return ((JSON.parse(await readFile(seenPath(), "utf8")) as { seen?: string[] }).seen ?? []).filter(Boolean);
}

async function saveSeen(seen: string[]) {
  const tmp = `${seenPath()}.tmp`;
  await mkdir(dirname(tmp), { recursive: true });
  await writeFile(tmp, `${JSON.stringify({ seen }, null, 2)}\n`);
  await rename(tmp, seenPath());
}

interface FoundPr {
  url: string;
  title: string;
  repository: { nameWithOwner: string };
}

export async function syncSecurityPrs(paseo: PaseoApi) {
  const paths = new Map<string, string>();
  // 고르는 목록에서 뺀 레포도 보안 PR 은 계속 본다.
  const { repos, hidden } = await listRepos(paseo);
  for (const path of [...repos, ...hidden]) {
    const slug = await githubSlug(path);
    // GitHub 응답의 owner/repo 와 원격 주소의 대소문자가 다를 수 있어 소문자로 맞춘다.
    if (slug && !paths.has(slug.toLowerCase())) paths.set(slug.toLowerCase(), path);
  }
  const found: FoundPr[] = [];
  for (const repos of groupByOwner([...paths.keys()], (slug) => slug.split("/")[0])) {
    for (let i = 0; i < repos.length; i += REPOS_PER_SEARCH) {
      const scope = repos.slice(i, i + REPOS_PER_SEARCH).flatMap((r) => ["-R", r]);
      try {
        const out = await cli("gh", ["search", "prs", "--state", "open", "--author", "app/dependabot", ...scope, "--json", "url,title,repository", "--limit", "100"]);
        found.push(...(JSON.parse(out) as FoundPr[]));
      } catch (error) {
        // 볼 수 있는 레포가 묶음에 하나도 없으면 실패한다. 다른 묶음은 그대로 본다.
        console.error(`[dispatch-board] 보안 PR 검색 실패(${repos[i].split("/")[0]})`, error instanceof Error ? error.message : error);
      }
    }
  }

  const seen = await loadSeen();
  const fresh = found.filter((pr) => !seen.includes(pr.url));
  if (fresh.length) {
    const projects = await loadProjects();
    // 레포 이름이 바뀌어 로컬 origin 과 어긋난 PR 은 건너뛴다(하나 때문에 전체 동기화가 멈추지 않게).
    const local = fresh.flatMap((pr) => {
      const path = paths.get(pr.repository.nameWithOwner.toLowerCase());
      return path ? [{ pr, path }] : [];
    });
    const cards = await Promise.all(
      local.map(async ({ pr, path }) => ({ url: pr.url, title: pr.title, repo: basename(path), project: await resolveProject(projects, path) })),
    );
    const added = await addSecurityPrCards(paseo, cards);
    await saveSeen([...seen, ...fresh.map((pr) => pr.url)]);
    if (added) console.log(`[dispatch-board] 보안 패치 PR 카드 추가: ${added}개`);
  }

  // 검색에서 빠진 PR(머지·닫힘) 카드를 「완료」로. 상태를 못 읽은 PR 은 건너뛴다.
  const known = new Set([...seen, ...fresh.map((pr) => pr.url)]);
  const open = new Set(found.map((pr) => pr.url));
  const closing = securityPrCards(await getBoard(paseo), known)
    .map((card) => card.prUrls?.[0] as string)
    .filter((url) => !open.has(url));
  if (!closing.length) return;
  const { items } = await prStatus({ urls: closing });
  const finished = closing.filter((url) => items[url] && items[url].state !== "OPEN");
  if (finished.length) await finishSecurityPrCards(paseo, known, new Set(finished));
}
