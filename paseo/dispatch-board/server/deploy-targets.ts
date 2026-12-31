import type { DeployTarget, LiveVersion, PendingChanges } from "../shared/deploy-status";
import { cli } from "./exec";
import { settings, type Target } from "./settings";

/*
 * 설정 deploy.targets 의 배포 대상. 앱별 이미지가 없고, 실행 하나가 대상 하나를 통째로 올린다.
 * 실제 버전은 사이트에 올려 둔 커밋 파일, 버전 JSON, 최신 GitHub 릴리스 가운데 대상이 정한 것으로 읽는다.
 */

export const TARGETS: readonly Target[] = settings.deploy.targets;

interface Live {
  version: string | null;
  /** 이 버전의 커밋을 가리키는 ref(커밋 또는 태그). */
  ref: string;
  at: string | null;
  url: string;
}

async function get(url: string) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 10_000);
  try {
    const res = await fetch(url, { signal: abort.signal, headers: { "user-agent": "paseo-deploy-status", "cache-control": "no-cache" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const modified = Date.parse(res.headers.get("last-modified") ?? "");
    return { text: (await res.text()).trim(), at: Number.isNaN(modified) ? null : new Date(modified).toISOString() };
  } finally {
    clearTimeout(timer);
  }
}

async function liveOf(target: Target, by: NonNullable<Target["live"]>): Promise<Live> {
  if (by.kind === "release") {
    const release = JSON.parse(await cli("gh", ["api", `repos/${target.repo}/releases/latest`, "--jq", "{tag: .tag_name, at: .published_at, url: .html_url}"])) as { tag: string; at: string; url: string };
    return { version: release.tag, ref: release.tag, at: release.at, url: release.url };
  }
  const { text, at } = await get(by.url);
  if (by.kind === "version") {
    const { version } = JSON.parse(text) as { version: string };
    const ref = by.ref.replace("{version}", version);
    return { version, ref, at, url: `https://github.com/${target.repo}/releases/tag/${ref}` };
  }
  // 파일이 없으면 SPA 의 index.html 이 200 으로 올 수 있다.
  if (!/^[0-9a-f]{40}$/.test(text)) throw new Error(`${by.url.split("/").at(-1)} 에 커밋이 없습니다`);
  return { version: null, ref: text, at, url: target.siteUrl };
}

export const emptyTarget = ({ id, project, label, siteUrl, run, live }: Target): DeployTarget => ({
  id,
  project,
  label,
  siteUrl,
  run: run?.label ?? null,
  liveBy: live?.kind ?? null,
  deploy: null,
  live: null,
  liveAt: null,
  pending: null,
});

/** 태그·커밋이 가리키는 커밋. 태그는 옮기지 않으므로 한 번만 읽는다. */
const commits = new Map<string, { sha: string; title: string }>();
async function commitOf(repo: string, ref: string) {
  const key = `${repo}@${ref}`;
  let commit = commits.get(key);
  if (!commit) {
    commit = JSON.parse(await cli("gh", ["api", `repos/${repo}/commits/${ref}`, "--jq", '{sha, title: (.commit.message | split("\\n")[0])}'])) as { sha: string; title: string };
    commits.set(key, commit);
  }
  return commit;
}

/** 실제 버전 뒤로 main 에 들어왔지만 아직 나가지 않은 커밋. 합치기만 한 커밋과 이 대상과 상관없는 커밋은 뺀다. */
async function pendingOf(target: Target, sha: string): Promise<PendingChanges> {
  const compare = JSON.parse(
    await cli("gh", [
      "api",
      `repos/${target.repo}/compare/${sha}...main`,
      "--jq",
      '{url: .html_url, commits: [.commits[] | select((.parents | length) < 2) | {sha, title: (.commit.message | split("\\n")[0]), author: (.author.login // .commit.author.name), url: .html_url}]}',
    ]),
  ) as { url: string; commits: { sha: string; title: string; author: string | null; url: string }[] };
  if (compare.commits.length === 0) return { compareUrl: compare.url, commits: [] };
  const touching = await Promise.all(
    target.paths.map(async (path) => JSON.parse(await cli("gh", ["api", `repos/${target.repo}/commits?sha=main&path=${path}&per_page=100`, "--jq", "[.[].sha]"])) as string[]),
  );
  const own = new Set(touching.flat());
  return { compareUrl: compare.url, commits: compare.commits.filter((commit) => target.paths.length === 0 || own.has(commit.sha)).reverse().map((commit) => ({ ...commit, sha: commit.sha.slice(0, 7), pr: null })) };
}

/** 대상 하나의 실제 버전과 아직 안 나간 변경. 못 읽은 것은 errors 에 적고 지난 값을 둔다. */
export async function readTarget(target: Target, before: DeployTarget, errors: string[]): Promise<Pick<DeployTarget, "live" | "liveAt" | "pending">> {
  if (!target.live) return { live: null, liveAt: null, pending: null };
  const name = `${target.project} ${target.label}`;
  const fail = (what: string, error: unknown) => {
    const text = (error instanceof Error ? error.message : String(error)).split("\n")[0];
    errors.push(`${name} ${what}: ${text}`);
    return text;
  };
  const checkedAt = new Date().toISOString();
  let live: LiveVersion;
  let liveAt: string | null;
  let sha: string;
  try {
    const read = await liveOf(target, target.live);
    const commit = await commitOf(target.repo, read.ref);
    sha = commit.sha;
    liveAt = read.at;
    live = { sha: sha.slice(0, 7), tag: read.version, title: commit.title, mixed: [], checkedAt, error: null, url: read.url };
  } catch (error) {
    return { live: { sha: null, tag: null, title: null, mixed: [], checkedAt, error: fail("실제 버전", error), url: target.siteUrl }, liveAt: null, pending: before.pending };
  }
  const pending = await pendingOf(target, sha).catch((error) => {
    fail("배포 안 된 변경", error);
    return before.pending;
  });
  return { live, liveAt, pending };
}
