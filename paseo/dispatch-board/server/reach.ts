import { DEPLOY_REPO, getDeployStatus } from "./deploy-status";
import { TARGETS } from "./deploy-targets";
import { cli } from "./exec";
import type { ReachStage } from "../shared/reach";

/*
 * PR 의 변경이 dev·release·main·운영 중 어디까지 나갔는지(shared/reach.ts). 「dev 에 반영 안 되어 있으면 올려줘」「release 로 머지하고 dev 에도」 같은
 * 말을 자주 해서 만들었다. 브랜치 비교(GitHub compare)로 커밋이 들어 있는지 보고, 배포를 보는 레포(설정 deploy)는 실제 사이트 버전까지 견준다.
 */

const TTL = 30_000;
const PR_URL = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/;

interface RawPr {
  head: string;
  merge: string | null;
  merged: boolean;
  mergedAt: string | null;
  base: string;
  state: string;
}

const api = async <T>(path: string, jq: string) => JSON.parse(await cli("gh", ["api", path, "--jq", jq])) as T;
const missing = (error: unknown) => /HTTP 404/.test(String((error as { stderr?: string }).stderr ?? error));

/** ref(브랜치·태그·커밋)에 sha 가 들어 있는지. ref 가 없으면 null. */
async function contains(repo: string, ref: string, sha: string): Promise<boolean | null> {
  try {
    const status = await api<string>(`repos/${repo}/compare/${ref}...${sha}?per_page=1`, ".status | tojson");
    return status === "behind" || status === "identical";
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}

/** 스쿼시로 머지하면 PR 의 커밋은 브랜치에 없고 머지 커밋만 있으므로 둘 다 본다. */
async function holds(repo: string, ref: string, pr: RawPr): Promise<boolean | null> {
  const head = await contains(repo, ref, pr.head);
  return head === false && pr.merged && pr.merge ? contains(repo, ref, pr.merge) : head;
}

/** PR 들 중 하나라도 ref 에 들어 있는지. ref 가 없으면 null. */
async function anyHolds(repo: string, ref: string, prs: readonly RawPr[]): Promise<boolean | null> {
  let found: boolean | null = null;
  for (const pr of prs) {
    found = await holds(repo, ref, pr);
    if (found !== false) break;
  }
  return found;
}

/**
 * 이 PR 을 main 까지 실어 나른 PR. release 브랜치로 머지한 PR 은 그 뒤에 main 으로 머지된 release PR 이다.
 * release PR 은 스쿼시로 머지되어 원래 커밋이 main 에 없으므로, main·운영은 이 PR 의 머지 커밋으로 본다. 아직이면 null.
 */
async function carrierOf(repo: string, pr: RawPr): Promise<RawPr | null> {
  if (!pr.merged || !pr.mergedAt) return null;
  if (pr.base === "main") return pr;
  const owner = repo.split("/")[0];
  const jq = "[.[] | select(.merged_at) | {head: .head.sha, merge: .merge_commit_sha, merged: true, mergedAt: .merged_at, base: .base.ref, state}]";
  const later = await api<RawPr[]>(`repos/${repo}/pulls?state=closed&base=main&head=${owner}:${pr.base}&per_page=20`, jq);
  return later.filter((up) => (up.mergedAt as string) >= (pr.mergedAt as string)).sort((a, b) => (a.mergedAt as string).localeCompare(b.mergedAt as string))[0] ?? null;
}

/** 이 PR 이 바꾸는 앱. 공용 패키지를 건드렸으면 null(모든 앱). */
async function appsOf(repo: string, number: string, ids: readonly string[]) {
  const files = await api<string[]>(`repos/${repo}/pulls/${number}/files?per_page=100`, "[.[].filename]");
  if (files.length >= 100 || files.some((file) => /^(packages\/|package\.json$|pnpm-lock\.yaml$|pnpm-workspace\.yaml$)/.test(file))) return ids;
  return ids.filter((id) => files.some((file) => file.startsWith(`apps/${id}/`)));
}

/** 브랜치에 들어간 변경이 그 환경의 사이트에도 나갔는지. carriers 중 하나라도 들어 있으면 나간 것이다. */
async function live(repo: string, carriers: readonly RawPr[], number: string, env: "dev" | "prod"): Promise<Pick<ReachStage, "state" | "detail">> {
  const { apps } = await getDeployStatus({});
  const versions = new Map(apps.flatMap((app) => (app[env].live?.sha ? [[app.id, app[env].live.sha] as const] : [])));
  const needed = await appsOf(repo, number, apps.map((app) => app.id));
  const known = needed.filter((id) => versions.has(id));
  const unknown = needed.filter((id) => !versions.has(id));
  const held = new Map(await Promise.all([...new Set(known.map((id) => versions.get(id) as string))].map(async (sha) => [sha, await anyHolds(repo, sha, carriers)] as const)));
  const waiting = known.filter((id) => !held.get(versions.get(id) as string));
  const detail = [waiting.length > 0 ? `${waiting.join(", ")} 배포 전` : null, unknown.length > 0 ? `${unknown.join(", ")} 확인 못 함` : null].filter(Boolean).join(", ") || null;
  if (waiting.length > 0) return { state: waiting.length === known.length ? "wait" : "part", detail };
  return { state: unknown.length > 0 ? "unsure" : "in", detail };
}

async function read(url: string): Promise<ReachStage[]> {
  const [, repo, number] = PR_URL.exec(url) ?? [];
  if (!repo) return [];
  const pr = await api<RawPr>(`repos/${repo}/pulls/${number}`, "{head: .head.sha, merge: .merge_commit_sha, merged, mergedAt: .merged_at, base: .base.ref, state}");
  if (pr.state === "closed" && !pr.merged) return [];
  const site = repo === DEPLOY_REPO;
  const target = TARGETS.find((one) => one.repo === repo && one.live?.kind === "commit");
  const carrier = await carrierOf(repo, pr);
  // release 브랜치에 실린 PR 은 main 을 거쳐 dev 로 되돌아온 커밋으로도 dev 에 들어간다.
  const carriers = carrier && carrier !== pr ? [pr, carrier] : [pr];
  const dev = await anyHolds(repo, "dev", carriers);
  // 릴리스 PR 없이 들어간 것(직접 머지·체리픽)은 커밋으로 찾는다.
  const up = carrier ?? pr;
  const main = carrier ? true : pr.base === "main" ? false : await holds(repo, "main", pr);
  const stages: ReachStage[] = [];
  if (dev !== null) {
    const shown = dev && site ? await live(repo, carriers, number, "dev") : null;
    stages.push({ id: "dev", label: "dev", state: dev ? (shown?.state ?? "in") : "out", detail: shown?.detail ?? null });
  }
  if (pr.base !== "main" && pr.base !== "dev") stages.push({ id: "base", label: pr.base, state: pr.merged ? "in" : "out", detail: null });
  if (main !== null) stages.push({ id: "main", label: "main", state: main ? "in" : "out", detail: null });
  if (site) {
    const shown = main ? await live(repo, [up], number, "prod") : null;
    // 운영은 하나도 안 나갔으면 「main 까지」라 아직(out)으로 둔다.
    stages.push({ id: "prod", label: "운영", state: !shown || shown.state === "wait" ? "out" : shown.state, detail: shown?.detail ?? null });
  } else if (target) {
    // 사이트에 올라간 커밋을 아는 대상이 있으면 GitHub 릴리스(앱 버전 등) 대신 그것으로 본다.
    const sha = (await getDeployStatus({})).targets.find((one) => one.id === target.id)?.live?.sha;
    const shown = main && sha ? await holds(repo, sha, up) : null;
    stages.push({ id: "prod", label: `${target.label} 운영`, state: !main ? "out" : shown === null ? "unsure" : shown ? "in" : "out", detail: null });
  } else {
    const tag = await api<string>(`repos/${repo}/releases/latest`, ".tag_name | tojson").catch((error: unknown) => (missing(error) ? null : Promise.reject(error)));
    if (tag) {
      const released = Boolean(main && (await holds(repo, tag, up)));
      stages.push({ id: "prod", label: released ? tag : "릴리스", state: released ? "in" : "out", detail: released ? null : `${tag} 뒤 릴리스 전` });
    }
  }
  return stages;
}

const kept = new Map<string, { at: number; done: boolean; job: Promise<ReachStage[]> }>();

export async function getPrReach({ url }: { url: string }) {
  const known = kept.get(url);
  // 끝까지 나간 PR 은 다시 바뀌지 않는다.
  if (known && (known.done || Date.now() - known.at < TTL)) return { stages: await known.job };
  const entry = { at: Date.now(), done: false, job: read(url) };
  kept.set(url, entry);
  entry.job.then(
    (stages) => void (entry.done = stages.length > 0 && stages.every((stage) => stage.state === "in")),
    () => kept.get(url) === entry && kept.delete(url),
  );
  return { stages: await entry.job };
}
