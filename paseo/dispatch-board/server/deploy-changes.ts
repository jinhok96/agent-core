import type { ChangeCommit, ChangePr, DeployChanges } from "../shared/deploy-status";
import { repoOf, runRange } from "./deploy-status";
import { cli } from "./exec";

/*
 * 빌드·배포 실행이 직전 성공 실행보다 새로 담은 PR 과 커밋. 상세를 열 때만 읽는다.
 * 운영에는 여러 PR 이 릴리스 PR 하나로 합쳐져 들어가므로, 릴리스 PR 은 그 안의 PR·커밋으로 펼친다.
 */

/** PR 을 찾아볼 최근 커밋 수(GraphQL 요청 하나로 묻는다). */
const MAX_COMMITS = 100;
/** 열린 PR 이 머지되는 등 상태가 바뀔 수 있어 이만큼만 기억한다. */
const KEEP_MS = 10 * 60_000;

interface RawCommit {
  sha: string;
  title: string;
  author: string | null;
  merge: boolean;
}
interface RawPr {
  number: number;
  title: string;
  url: string;
  state: ChangePr["state"];
  headRefName: string;
  mergeCommit: { oid: string } | null;
  author: { login: string } | null;
}
interface PrCommits {
  commits: { nodes: { commit: { oid: string; messageHeadline: string; parents: { totalCount: number }; author: { name: string; user: { login: string } | null } | null; associatedPullRequests: { nodes: RawPr[] } } }[] };
}

const COMMIT_FIELDS = "{sha, title: (.commit.message | split(\"\\n\")[0]), author: (.author.login // .commit.author.name), merge: ((.parents | length) > 1)}";
const PR_FIELDS = "number title url state headRefName mergeCommit { oid } author { login }";

const isRelease = (pr: RawPr) => pr.headRefName.startsWith("release/");

/**
 * 커밋을 들여온 PR. 커밋 하나가 여러 PR 에 속한다(기능 PR 과, 그것을 모아 운영에 올리는 릴리스 PR).
 * 머지하면서 이 커밋을 만든 PR, 기능 PR, 머지된 릴리스 PR 순으로 고른다. 열려 있는 릴리스 PR 은 들여온 PR 이 아니다.
 */
function originPr(nodes: RawPr[], sha: string): RawPr | null {
  const own = nodes.filter((pr) => !isRelease(pr));
  return nodes.find((pr) => pr.mergeCommit?.oid === sha) ?? own.find((pr) => pr.state === "MERGED") ?? own[0] ?? nodes.find((pr) => pr.state === "MERGED") ?? null;
}

async function graphql<T>(repo: string, fields: string[]): Promise<Record<string, T | null>> {
  if (fields.length === 0) return {};
  const [owner, name] = repo.split("/");
  const query = `query { repository(owner: "${owner}", name: "${name}") { ${fields.join(" ")} } }`;
  return (JSON.parse(await cli("gh", ["api", "graphql", "-f", `query=${query}`], { repo })) as { data: { repository: Record<string, T | null> } }).data.repository;
}

async function read(repo: string, base: string | null, head: string, expand: boolean): Promise<DeployChanges> {
  const all = JSON.parse(
    base
      ? await cli("gh", ["api", `repos/${repo}/compare/${base}...${head}`, "--jq", `[.commits[] | ${COMMIT_FIELDS}]`])
      : await cli("gh", ["api", `repos/${repo}/commits/${head}`, "--jq", `[${COMMIT_FIELDS}]`]),
  ) as RawCommit[];
  const own = all.filter((commit) => !commit.merge).reverse();
  const shown = own.slice(0, MAX_COMMITS);
  const linked = await graphql<{ associatedPullRequests: { nodes: RawPr[] } }>(
    repo,
    shown.map((commit, i) => `c${i}: object(oid: "${commit.sha}") { ... on Commit { associatedPullRequests(first: 10) { nodes { ${PR_FIELDS} } } } }`),
  );
  const prOf = shown.map((commit, i) => originPr(linked[`c${i}`]?.associatedPullRequests.nodes ?? [], commit.sha));
  const releases = expand ? [...new Set(prOf.filter((pr) => pr && isRelease(pr)).map((pr) => (pr as RawPr).number))] : [];
  const inside = await graphql<PrCommits>(
    repo,
    releases.map(
      (number) =>
        `p${number}: pullRequest(number: ${number}) { commits(last: ${MAX_COMMITS}) { nodes { commit { oid messageHeadline parents { totalCount } author { name user { login } } associatedPullRequests(first: 10) { nodes { ${PR_FIELDS} } } } } } }`,
    ),
  );

  const prs = new Map<number, ChangePr>();
  const commits: ChangeCommit[] = [];
  const addPr = (pr: RawPr, via: number | null) => {
    if (!prs.has(pr.number)) prs.set(pr.number, { number: pr.number, title: pr.title, url: pr.url, author: pr.author?.login ?? null, state: pr.state, via });
  };
  const addCommit = (sha: string, title: string, author: string | null, pr: number | null) => {
    if (!commits.some((commit) => sha.startsWith(commit.sha))) commits.push({ sha: sha.slice(0, 7), title, author, url: `https://github.com/${repo}/commit/${sha}`, pr });
  };
  shown.forEach((commit, i) => {
    const pr = prOf[i];
    if (pr) addPr(pr, null);
    const nodes = pr ? inside[`p${pr.number}`]?.commits.nodes : undefined;
    if (!pr || !nodes) return addCommit(commit.sha, commit.title, commit.author, pr?.number ?? null);
    for (const { commit: c } of [...nodes].reverse()) {
      if (c.parents.totalCount > 1) continue;
      const from = originPr(c.associatedPullRequests.nodes.filter((p) => p.number !== pr.number && !isRelease(p)), c.oid);
      if (from) addPr(from, pr.number);
      addCommit(c.oid, c.messageHeadline, c.author?.user?.login ?? c.author?.name ?? null, from?.number ?? pr.number);
    }
  });
  return {
    base: base?.slice(0, 7) ?? null,
    head: head.slice(0, 7),
    compareUrl: base ? `https://github.com/${repo}/compare/${base}...${head}` : null,
    prs: [...prs.values()],
    commits,
    omitted: own.length - shown.length,
  };
}

const kept = new Map<string, { at: number; job: Promise<DeployChanges> }>();

export async function getDeployChanges(input: { workflow: string; runId: number }): Promise<DeployChanges> {
  const { base, head } = await runRange(input.workflow, input.runId);
  // 개발에는 릴리스 PR 의 내용이 이미 따로 들어와 있으므로 운영만 펼친다.
  const expand = input.workflow !== "devDeploy";
  const repo = repoOf(input.workflow);
  const key = `${repo}:${base}...${head}:${expand}`;
  for (const [old, { at }] of kept) if (Date.now() - at > KEEP_MS) kept.delete(old);
  const known = kept.get(key);
  if (known) return known.job;
  const job = read(repo, base, head, expand);
  kept.set(key, { at: Date.now(), job });
  // 실패한 읽기는 기억하지 않고 다음에 다시 읽는다.
  job.catch(() => kept.delete(key));
  return job;
}
