import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { deployStatus, type AppWorkflow, type DeployApp, type DeployStatus, type LiveVersion, type PipelineRun, type RunPhase, type StageRun } from "../shared/deploy-status";
import { emptyTarget, readTarget, TARGETS } from "./deploy-targets";
import { cli } from "./exec";
import { notifyChange } from "./file-changes";
import { isForwarded } from "./pr-webhook";
import { dataFile } from "./paths";
import { settings } from "./settings";

/*
 * 설정 deploy 에 적은 앱별 배포(apps)와 배포 대상(targets)의 상태를 모은다. 읽기만 한다.
 * - 빌드·배포: GitHub Actions 실행. 한 실행이 바뀐 앱만 다루므로, 끝난 실행은 로그의 앱 묶음(::group::<앱>)·이미지 태그·
 *   실패 표시(::error::<앱>)로 앱별 결과를 읽고, 도는 중인 실행은 워크플로와 같은 규칙으로 바뀐 파일에서 대상 앱을 추정한다.
 * - 실제 배포: 각 앱 사이트의 404 페이지(`/api-…` 는 인증 미들웨어를 거치지 않는다)가 내려 주는 Next.js deploymentId
 *   (`?dpl=<이미지 태그>`). AWS 자격 증명 없이 사용자가 받는 버전을 그대로 읽는다.
 * - 배포 대상: 대상과 실제 버전 읽기는 deploy-targets.ts. 웹훅이 끊긴 동안에는 실행 목록을 1분마다 읽는다.
 * 실행 변화는 웹훅(workflow_run)으로 바로 받고, 실제 버전은 배포 직후 20분 동안만 자주, 그 밖에는 가끔 다시 읽는다.
 */

const APPS = settings.deploy.apps;
/** 앱별 배포를 하는 레포. 설정에 없으면 undefined. */
export const DEPLOY_REPO = APPS?.repo;
const APP_IDS = APPS?.apps.map((app) => app.id) ?? [];
const SITES = new Map(APPS?.apps.map((app) => [app.id, app]));

/** 한 사이트를 이만큼 읽어, ECS 가 태스크를 바꾸는 중이면 버전이 섞여 보이게 한다. */
const PROBES = 2;

interface Workflow {
  repo: string;
  file: string;
  /** 단계로 나눠 보일 주요 step 과 이름. */
  steps: readonly (readonly [step: string, label: string])[];
  label: string;
}
const appWorkflow = (id: AppWorkflow, label: string): [string, Workflow][] => (APPS ? [[id, { ...APPS.workflows[id], repo: APPS.repo, label: `${APPS.project} ${label}` }]] : []);
/** 읽는 워크플로. 배포 대상의 것은 대상 id 로 부른다. */
const WORKFLOWS = new Map<string, Workflow>([
  ...appWorkflow("devDeploy", "개발 배포"),
  ...appWorkflow("prodBuild", "운영 빌드"),
  ...appWorkflow("prodDeploy", "운영 배포"),
  ...TARGETS.flatMap((target): [string, Workflow][] => (target.run ? [[target.id, { ...target.run, repo: target.repo }]] : [])),
]);
function workflowOf(id: string) {
  const workflow = WORKFLOWS.get(id);
  if (!workflow) throw new Error(`설정에 없는 배포 워크플로입니다: ${id}`);
  return workflow;
}

const TARGET_OF = new Map(TARGETS.flatMap((target) => (target.run ? [[target.id, target] as const] : [])));
export const repoOf = (workflow: string) => workflowOf(workflow).repo;

/** 워크플로마다 읽는 최근 실행 수. 이 안에 앱을 다룬 실행이 없으면 그 칸은 비운다. */
const RUNS_PER_WORKFLOW = 20;
/** 배포가 끝나고 이 시간 동안 실제 버전을 자주 읽는다(ECS 롤링 교체). */
const LIVE_WATCH_MS = 20 * 60_000;
const LIVE_FAST_MS = 20_000;
const LIVE_SLOW_MS = 5 * 60_000;
/** 웹훅으로 받는 동안의 안전망 주기. 웹훅이 끊기면 짧게 읽는다. */
const RUNS_EVENT_MS = 15 * 60_000;
const RUNS_EVENT_ACTIVE_MS = 2 * 60_000;
const RUNS_POLL_MS = 3 * 60_000;
/** 도는 실행의 단계는 ACTIVE_MS 마다 따로 읽으므로 전체는 가끔만 읽는다. */
const RUNS_POLL_ACTIVE_MS = 60_000;
/** 같은 실행의 이벤트(요청·시작·끝)를 잠깐 모아 한 번만 읽는다. */
const SETTLE_MS = 2_000;
/** 웹훅이 끊긴 동안 배포 대상의 실행 목록을 읽는 주기(붙어 있으면 RUNS_EVENT_MS). 실행이 그대로면 실제 버전과 main 의 변경은 TARGET_LIVE_MS 마다만 읽는다. */
const TARGET_POLL_MS = 60_000;
const TARGET_LIVE_MS = 5 * 60_000;
/** 배포가 끝난 뒤 CloudFront 가 새 버전을 줄 때까지 이 시간 동안 자주 읽는다. */
const TARGET_WATCH_MS = 3 * 60_000;

const cachePath = () => dataFile("deploy-runs.json");
/** 마지막으로 화면에 보낸 상태. 플러그인 reload 직후에도 이것을 먼저 돌려주고 뒤에서 다시 읽는다(위 로그 캐시와 따로 둔다). */
const statusPath = () => dataFile("deploy-status.json");

interface Run {
  repo: string;
  id: number;
  status: string;
  conclusion: string | null;
  sha: string;
  branch: string;
  event: string;
  createdAt: string;
  updatedAt: string;
  title: string;
  url: string;
  actor: string | null;
}

/** 끝난 실행 로그에서 읽은 앱별 결과. 키가 있으면 그 실행이 다룬 앱이다. */
type Parsed = Record<string, { tag: string | null; failed: boolean; /** 운영 배포에 직접 적은 커밋(되돌리기 등). 없으면 최신 이미지를 올린 것이다. */ sha?: string }>;

function readCache(): Record<string, Parsed> {
  try {
    return JSON.parse(readFileSync(cachePath(), "utf8")) as Record<string, Parsed>;
  } catch {
    return {};
  }
}

/** 플러그인이 뜰 때(startDeployStatus) 파일에서 읽는다. */
let logCache: Record<string, Parsed> = {};
let cacheDirty = false;
const compareCache = new Map<string, string[] | null>();
const titleCache = new Map<string, string>();

const RUN_FIELDS =
  "{id, status, conclusion, sha: .head_sha, branch: .head_branch, event, createdAt: .created_at, updatedAt: .updated_at, title: .display_title, url: .html_url, actor: .triggering_actor.login}";

async function listRuns(workflow: string): Promise<Run[]> {
  const { repo, file } = workflowOf(workflow);
  const out = await cli("gh", [
    "api",
    `repos/${repo}/actions/workflows/${file}/runs?per_page=${RUNS_PER_WORKFLOW}`,
    "--jq",
    `[.workflow_runs[] | ${RUN_FIELDS}]`,
  ]);
  // `if:` 로 건너뛴 실행(다른 브랜치에서 수동 실행 등)은 아무것도 하지 않았다.
  return (JSON.parse(out) as Omit<Run, "repo">[]).filter((run) => run.conclusion !== "skipped").map((run) => ({ ...run, repo }));
}

/** 설정의 이미지 이름을 정규식에 넣을 글로. */
const imageName = (env: string, app: string) => (APPS?.image ?? "").replace("{env}", env).replace("{app}", app).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function parseLog(text: string, env: "development" | "production"): Parsed {
  const parsed: Parsed = {};
  for (const raw of text.split("\n")) {
    const line = raw.replace(/^\S+Z /, "").trim();
    const group = /^##\[group\](\w+)$/.exec(line)?.[1];
    if (group && APP_IDS.includes(group)) parsed[group] ??= { tag: null, failed: false };
    const error = /^##\[error\](\w+)$/.exec(line)?.[1];
    if (error && parsed[error]) parsed[error].failed = true;
  }
  for (const app of Object.keys(parsed)) {
    parsed[app].tag = new RegExp(`${imageName(env, app)}:(\\d{14}-[0-9a-f]{7})`).exec(text)?.[1] ?? null;
    const picked = /\sINPUT_COMMIT_SHA: ([0-9a-f]{7,40})\s/.exec(text)?.[1];
    if (picked) parsed[app].sha = picked;
  }
  return parsed;
}

/** 끝난 실행의 앱별 결과. 다시 실행하면 updatedAt 이 바뀌므로 함께 키로 쓴다. */
async function parsedRun(run: Run, env: "development" | "production"): Promise<Parsed> {
  const key = `${run.id}@${run.updatedAt}`;
  const cached = logCache[key];
  if (cached) return cached;
  const jobs = JSON.parse(await cli("gh", ["api", `repos/${DEPLOY_REPO}/actions/runs/${run.id}/jobs`, "--jq", "[.jobs[].id]"])) as number[];
  const parsed: Parsed = {};
  for (const job of jobs) {
    const text = await cli("gh", ["api", "--allow-escape-sequences", `repos/${DEPLOY_REPO}/actions/jobs/${job}/logs`], { timeout: 60_000 });
    Object.assign(parsed, parseLog(text, env));
  }
  logCache[key] = parsed;
  cacheDirty = true;
  return parsed;
}

/** base...head 에서 바뀐 파일. 비교 결과가 잘렸으면(300개) null. */
async function changedFiles(base: string, head: string): Promise<string[] | null> {
  const key = `${base}...${head}`;
  if (compareCache.has(key)) return compareCache.get(key) ?? null;
  const files = JSON.parse(await cli("gh", ["api", `repos/${DEPLOY_REPO}/compare/${key}`, "--jq", "[.files[].filename]"])) as string[];
  const result = files.length >= 300 ? null : files;
  compareCache.set(key, result);
  return result;
}

/**
 * 끝나지 않았거나 앱 묶음 전에 멈춘 실행이 다룰 앱. 워크플로의 「Resolve changed apps」와 같은 규칙이다:
 * 같은 브랜치의 마지막 성공 실행부터 바뀐 파일을 보고, 공용 패키지·의존성이 바뀌었거나 기준이 없거나 수동 실행이면 전부.
 */
async function guessApps(run: Run, runs: Run[]): Promise<string[]> {
  if (run.event !== "push") return [...APP_IDS];
  const base = runs.find((r) => r.createdAt < run.createdAt && r.branch === run.branch && r.conclusion === "success");
  if (!base) return [...APP_IDS];
  const files = await changedFiles(base.sha, run.sha);
  if (!files) return [...APP_IDS];
  const changed = files.filter((f) => !/\.(test|spec)\.[a-z]+$/.test(f));
  if (changed.some((f) => /^(packages\/|package\.json$|pnpm-lock\.yaml$|pnpm-workspace\.yaml$)/.test(f))) return [...APP_IDS];
  return APP_IDS.filter((app) => changed.some((f) => f.startsWith(`apps/${app}/`)));
}

function runStatus(run: Run, failed: boolean, guessed: boolean): StageRun["status"] {
  if (run.status !== "completed") return run.status === "in_progress" ? "running" : "queued";
  if (failed) return "failure";
  if (run.conclusion === "success") return "success";
  if (run.conclusion === "cancelled" || run.conclusion === "timed_out") return "cancelled";
  // 실행은 실패했지만 이 앱 묶음에는 실패 표시가 없다: 다른 앱이 실패했다. 추정한 앱은 알 수 없어 실패로 둔다.
  return guessed ? "failure" : "success";
}

function stage(run: Run, result: { tag: string | null; failed: boolean }, guessed: boolean): StageRun {
  return {
    status: runStatus(run, result.failed, guessed),
    sha: run.sha.slice(0, 7),
    branch: run.branch,
    tag: result.tag,
    at: run.status === "completed" ? run.updatedAt : run.createdAt,
    url: run.url,
    title: run.title,
    actor: run.actor,
    event: run.event,
    guessed,
  };
}

/** ECS 워크플로에서 앱마다 그 앱을 다룬 가장 최근 실행. */
async function latestPerApp(runs: Run[], env: "development" | "production") {
  const found = new Map<string, StageRun>();
  for (const run of runs) {
    if (found.size === APP_IDS.length) break;
    let apps: Parsed | null = null;
    let guessed = false;
    if (run.status === "completed") {
      const parsed = await parsedRun(run, env);
      // 성공했는데 묶음이 없으면 바뀐 앱이 없던 실행이다. 실패·취소로 앱 묶음 전에 멈췄으면 추정한다.
      if (Object.keys(parsed).length > 0 || run.conclusion === "success") apps = parsed;
    }
    if (!apps) {
      guessed = true;
      apps = Object.fromEntries((await guessApps(run, runs)).map((app) => [app, { tag: null, failed: false }]));
    }
    for (const [app, result] of Object.entries(apps)) {
      if (!found.has(app)) found.set(app, stage(run, result, guessed));
    }
  }
  return found;
}


/* ---------- 실행 파이프라인: 단계와 앱별 진행 ---------- */

/** 도는 실행이 있으면 이 주기로 그 실행의 step·로그만 다시 읽는다(GitHub 는 step 진행을 이벤트로 주지 않는다). */
const ACTIVE_MS = 10_000;
/** 도는 중인 잡 로그를 못 읽으면 이만큼 뒤에 다시 시도한다. */
const LIVE_LOG_RETRY_MS = 60_000;

interface Step {
  name: string;
  status: string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
}
interface Job {
  id: number;
  status: string;
  startedAt: string | null;
  steps: Step[];
}

const jobsCache = new Map<string, Job[]>();
const liveLogBlocked = new Map<number, number>();
const runLists: Partial<Record<string, Run[]>> = {};

async function runJobs(run: Run): Promise<Job[]> {
  const key = `${run.id}@${run.updatedAt}`;
  const cached = jobsCache.get(key);
  if (cached) return cached;
  const jobs = JSON.parse(
    await cli("gh", [
      "api",
      `repos/${run.repo}/actions/runs/${run.id}/jobs`,
      "--jq",
      "[.jobs[] | {id, status, startedAt: .started_at, steps: [(.steps // [])[] | {name, status, conclusion, startedAt: .started_at, completedAt: .completed_at}]}]",
    ]),
  ) as Job[];
  if (run.status === "completed") jobsCache.set(key, jobs);
  return jobs;
}

function phaseOf(label: string, steps: Step[], runDone: boolean): RunPhase {
  const started = steps.filter((step) => step.status === "in_progress" || step.status === "completed");
  let status: RunPhase["status"];
  if (started.length === 0) status = runDone ? "skipped" : "pending";
  else if (steps.some((step) => step.conclusion === "failure")) status = "failure";
  else if (steps.every((step) => step.status === "completed")) {
    status = steps.every((step) => step.conclusion === "skipped" || step.conclusion === "cancelled") ? "skipped" : "success";
  } else status = runDone ? "skipped" : "running";
  const times = (pick: (step: Step) => string | null) => started.map(pick).filter((t): t is string => Boolean(t)).sort();
  return {
    label,
    status,
    startedAt: times((step) => step.startedAt)[0] ?? null,
    completedAt: status === "running" || status === "pending" ? null : (times((step) => step.completedAt).at(-1) ?? null),
    typicalSeconds: null,
  };
}

/**
 * 실행을 단계로 나눈다. 첫 주요 step(설정의 steps) 앞의 step 은 「준비」, 주요 step 사이의 step 은 다음 주요 step 의 준비로 묶는다.
 * 마지막 주요 step 뒤(Post …·Complete job)는 정리라 단계로 보이지 않는다.
 */
function phasesOf(workflow: string, run: Run, jobs: Job[]): RunPhase[] {
  const runDone = run.status === "completed";
  const job = jobs[0];
  const jobStarted = Boolean(job?.startedAt && job.status !== "queued" && job.status !== "waiting");
  const queue: RunPhase = {
    label: run.status === "waiting" ? "승인 대기" : "대기열",
    status: jobStarted ? "success" : runDone ? "skipped" : "running",
    startedAt: run.createdAt,
    completedAt: jobStarted ? (job?.startedAt ?? null) : null,
    typicalSeconds: null,
  };
  const mains = workflowOf(workflow).steps;
  const prep: Step[] = [];
  const groups: Step[][] = mains.map(() => []);
  let before: Step[] = [];
  let seenMain = false;
  for (const step of job?.steps ?? []) {
    const index = mains.findIndex(([name]) => name === step.name);
    if (index >= 0) {
      (seenMain ? groups[index] : prep).push(...before);
      groups[index].push(step);
      before = [];
      seenMain = true;
    } else if (!/^(Post |Complete job$)/.test(step.name)) before.push(step);
  }
  if (!seenMain) prep.push(...before);
  return [queue, phaseOf("준비", prep, runDone), ...mains.map(([, label], i) => phaseOf(label, groups[i], runDone))];
}

const seconds = (phase: RunPhase) =>
  phase.startedAt && phase.completedAt ? Math.round((Date.parse(phase.completedAt) - Date.parse(phase.startedAt)) / 1000) : null;

/** 지난 성공 실행(주요 단계를 모두 실제로 한 실행)에서 단계마다 걸린 시간. */
async function typicalSeconds(workflow: string, runs: Run[], current: Run): Promise<Map<string, number>> {
  const candidates = runs.filter((r) => r.id !== current.id && r.status === "completed" && r.conclusion === "success").slice(0, 5);
  for (const run of candidates) {
    const phases = phasesOf(workflow, run, await runJobs(run));
    if (phases.slice(2).some((phase) => phase.status !== "success")) continue;
    const typical = new Map<string, number>();
    for (const phase of phases.slice(1)) {
      const took = seconds(phase);
      if (took !== null) typical.set(phase.label, took);
    }
    return typical;
  }
  return new Map();
}

/** 잡 로그에서 앱별 진행: 대상 앱(step 머리의 `APPS:` 환경 변수), 끝난 앱과 실패 여부, 지금 처리 중인 앱. */
function progressOf(text: string) {
  const done = new Map<string, boolean>();
  let targets: string[] | null = null;
  let current: string | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/^\S+Z /, "");
    const apps = /^\s+APPS: (.+)$/.exec(line)?.[1];
    if (apps && !targets) targets = apps.trim().split(/\s+/).filter((app) => APP_IDS.includes(app));
    const trimmed = line.trim();
    const group = /^##\[group\](\w+)$/.exec(trimmed)?.[1];
    if (group) current = APP_IDS.includes(group) ? group : null;
    const error = /^##\[error\](\w+)$/.exec(trimmed)?.[1];
    if (error && error === current) done.set(error, true);
    if (trimmed === "##[endgroup]" && current) {
      if (!done.has(current)) done.set(current, false);
      current = null;
    }
  }
  return { targets, done, current };
}

/** 도는 중인 잡 로그. GitHub 가 아직 주지 않으면 null 이고 잠시 다시 묻지 않는다. */
async function liveLog(job: Job): Promise<string | null> {
  const blocked = liveLogBlocked.get(job.id);
  if (blocked && Date.now() - blocked < LIVE_LOG_RETRY_MS) return null;
  try {
    return await cli("gh", ["api", "--allow-escape-sequences", `repos/${DEPLOY_REPO}/actions/jobs/${job.id}/logs`], { timeout: 30_000 });
  } catch {
    liveLogBlocked.set(job.id, Date.now());
    return null;
  }
}

function pipelineStatus(run: Run): PipelineRun["status"] {
  if (run.status === "waiting") return "waiting";
  if (run.status !== "completed") return run.status === "in_progress" ? "running" : "queued";
  if (run.conclusion === "success") return "success";
  if (run.conclusion === "cancelled" || run.conclusion === "timed_out") return "cancelled";
  return "failure";
}

async function pipelineOf(workflow: string, run: Run, runs: Run[]): Promise<PipelineRun> {
  const [jobs, typical] = await Promise.all([runJobs(run), typicalSeconds(workflow, runs, run)]);
  const phases = phasesOf(workflow, run, jobs).map((phase) => ({ ...phase, typicalSeconds: typical.get(phase.label) ?? null }));
  const env = workflow === "devDeploy" ? "development" : "production";
  let apps: PipelineRun["apps"] = [];
  let appsGuessed = false;
  let appsLive = false;
  const runDone = run.status === "completed";
  if (TARGET_OF.has(workflow)) {
    // 대상 하나를 통째로 올리므로 앱별 진행이 없다.
  } else if (runDone && (run.conclusion === "success" || Object.keys(await parsedRun(run, env)).length > 0)) {
    const parsed = await parsedRun(run, env);
    apps = APP_IDS.filter((app) => parsed[app]).map((app) => ({ id: app, state: parsed[app].failed ? "failure" : "success" }));
  } else {
    const text = !runDone && jobs[0]?.status === "in_progress" ? await liveLog(jobs[0]) : null;
    const progress = text ? progressOf(text) : null;
    const targets = progress?.targets ?? (await guessApps(run, runs));
    appsGuessed = !progress?.targets;
    appsLive = Boolean(progress);
    apps = APP_IDS.filter((app) => targets.includes(app) || progress?.done.has(app)).map((app) => ({
      id: app,
      state: progress?.done.has(app) ? (progress.done.get(app) ? "failure" : "success") : progress?.current === app ? "running" : "pending",
    }));
  }
  return {
    workflow,
    label: workflowOf(workflow).label,
    id: run.id,
    url: run.url,
    status: pipelineStatus(run),
    sha: run.sha.slice(0, 7),
    branch: run.branch,
    title: run.title,
    actor: run.actor,
    event: run.event,
    createdAt: run.createdAt,
    completedAt: runDone ? run.updatedAt : null,
    phases,
    apps,
    appsGuessed,
    appsLive,
  };
}

/** 워크플로마다 도는 중·대기 중인 실행 전부와 마지막으로 끝난 실행 하나. */
async function pipelinesOf(workflow: string, runs: Run[]): Promise<PipelineRun[]> {
  const open = runs.filter((run) => run.status !== "completed");
  const last = runs.find((run) => run.status === "completed");
  return Promise.all([...open, ...(last ? [last] : [])].map((run) => pipelineOf(workflow, run, runs)));
}

const finished = (run: PipelineRun) => run.status === "success" || run.status === "failure" || run.status === "cancelled";

async function commitTitle(sha: string, runs: Run[]): Promise<string | null> {
  const known = runs.find((r) => r.event === "push" && r.sha.startsWith(sha));
  if (known) return known.title;
  if (titleCache.has(sha)) return titleCache.get(sha) ?? null;
  // 앱 여럿이 같은 sha 를 동시에 묻거나, 못 읽는 sha(지워진 커밋·레이트리밋)를 20초마다 다시 묻지 않게 한다.
  if ((titleFailedAt.get(sha) ?? 0) > Date.now() - TITLE_RETRY_MS) return null;
  let job = titleJobs.get(sha);
  if (!job) {
    job = cli("gh", ["api", `repos/${DEPLOY_REPO}/commits/${sha}`, "--jq", ".commit.message"])
      .then((message) => {
        const title = message.split("\n")[0].trim();
        titleCache.set(sha, title);
        return title;
      })
      .catch(() => {
        titleFailedAt.set(sha, Date.now());
        return null;
      })
      .finally(() => titleJobs.delete(sha));
    titleJobs.set(sha, job);
  }
  return job;
}
const titleJobs = new Map<string, Promise<string | null>>();
const titleFailedAt = new Map<string, number>();
const TITLE_RETRY_MS = 10 * 60_000;

async function branchHead(branch: string) {
  const out = await cli("gh", [
    "api",
    `repos/${DEPLOY_REPO}/commits/${branch}`,
    "--jq",
    '{sha: .sha[0:7], title: (.commit.message | split("\\n")[0]), at: .commit.committer.date}',
  ]);
  return JSON.parse(out) as { sha: string; title: string; at: string };
}

async function probe(site: string): Promise<{ tags: string[]; error: string | null }> {
  const seen: string[] = [];
  let error: string | null = null;
  for (let i = 0; i < PROBES; i++) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 10_000);
    try {
      const res = await fetch(`${site}${APPS?.probePath}`, {
        redirect: "manual",
        signal: abort.signal,
        headers: { "user-agent": "paseo-deploy-status", "cache-control": "no-cache" },
      });
      const html = await res.text();
      const counts = new Map<string, number>();
      for (const match of html.matchAll(/dpl=(\d{14}-[0-9a-f]{7})/g)) counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
      const top = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (top) seen.push(top);
      else error = `버전 표시를 찾지 못했습니다 (HTTP ${res.status})`;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      clearTimeout(timer);
    }
  }
  return { tags: seen, error: seen.length > 0 ? null : error };
}

/* ---------- 상태와 갱신 ---------- */

const emptyApp = (id: string): DeployApp => ({
  id,
  dev: { deploy: null, live: null },
  prod: { build: null, deploy: null, live: null },
});

const emptyStatus = (): DeployStatus => ({
  project: APPS?.project ?? null,
  repo: DEPLOY_REPO ?? null,
  apps: APP_IDS.map(emptyApp),
  targets: TARGETS.map(emptyTarget),
  branches: { dev: null, main: null },
  runs: [],
  runsCheckedAt: null,
  liveCheckedAt: null,
  eventDriven: false,
  liveWatchUntil: null,
  errors: [],
});
/** 설정에서 온 부분. */
const shape = ({ project, repo, apps, targets }: DeployStatus) =>
  JSON.stringify([project, repo, apps.map((app) => app.id), targets.map((t) => [t.id, t.project, t.label, t.siteUrl, t.run, t.liveBy])]);

function readSavedStatus(): DeployStatus | null {
  try {
    const saved = deployStatus.safeParse(JSON.parse(readFileSync(statusPath(), "utf8")));
    // 설정이 바뀌었으면 처음부터 읽는다.
    return saved.success && shape(saved.data) === shape(emptyStatus()) ? saved.data : null;
  } catch {
    return null;
  }
}

/** 플러그인이 뜰 때(startDeployStatus) 저장해 둔 것으로 바꾼다. */
let status = emptyStatus();
// biome-ignore lint/correctness/noUnusedVariables: 이 줄 아래의 ??= 가 예약이 걸려 있는지 읽는다.
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let runErrors: string[] = [];
let liveErrors: string[] = [];
let targetErrors: string[] = [];
/** 실제 버전 제목을 찾을 때 쓰는 최근 실행. */
let recentRuns: Run[] = [];

let stopped = true;
let runsTimer: ReturnType<typeof setTimeout> | null = null;
let liveTimer: ReturnType<typeof setTimeout> | null = null;
let liveDueAt = 0;
const settleTimers = new Map<string, ReturnType<typeof setTimeout>>();
let runsJob: Promise<void> | null = null;
let liveJob: Promise<void> | null = null;
let activeTimer: ReturnType<typeof setTimeout> | null = null;
let activeJob: Promise<void> | null = null;
let targetsTimer: ReturnType<typeof setTimeout> | null = null;
let targetsJob: Promise<void> | null = null;
/** 실제 버전을 마지막으로 읽었을 때의 실행 목록과 시각. */
let targetsRead = { key: "", at: 0 };

function publish(patch: Partial<DeployStatus>) {
  status = { ...status, ...patch, errors: [...runErrors, ...liveErrors, ...targetErrors] };
  notifyChange("deploy");
  saveTimer ??= setTimeout(() => {
    saveTimer = null;
    try {
      mkdirSync(dirname(statusPath()), { recursive: true });
      writeFileSync(`${statusPath()}.tmp`, JSON.stringify(status));
      renameSync(`${statusPath()}.tmp`, statusPath());
    } catch (error) {
      console.error("[dispatch-board] 배포 상태 저장 실패", error instanceof Error ? error.message : error);
    }
  }, 1_000);
}

function message(label: string, error: unknown) {
  return `${label}: ${(error instanceof Error ? error.message : String(error)).split("\n")[0]}`;
}

function active() {
  return status.runs.some((run) => !finished(run));
}

/** 개발·운영 배포가 도는 중이거나 끝난 지 20분이 안 됐으면 그때까지 실제 버전을 자주 읽는다. */
function watchUntil(apps: DeployApp[], runs: PipelineRun[]): number {
  let until = 0;
  for (const app of apps) {
    for (const s of [app.dev.deploy, app.prod.deploy]) {
      if (!s) continue;
      const end = s.status === "running" || s.status === "queued" ? Date.now() + LIVE_WATCH_MS : Date.parse(s.at) + LIVE_WATCH_MS;
      until = Math.max(until, end);
    }
  }
  for (const run of runs) {
    if (run.workflow !== "devDeploy" && run.workflow !== "prodDeploy") continue;
    until = Math.max(until, run.completedAt ? Date.parse(run.completedAt) + LIVE_WATCH_MS : Date.now() + LIVE_WATCH_MS);
  }
  return until > Date.now() ? until : 0;
}

async function readRuns() {
  const errors: string[] = [];
  const settle = <T>(label: string, job: Promise<T>) =>
    job.catch((error) => {
      errors.push(message(label, error));
      return null;
    });
  const [devRuns, buildRuns, deployRuns, dev, main] = await Promise.all([
    settle("개발 배포 실행", listRuns("devDeploy")),
    settle("운영 빌드 실행", listRuns("prodBuild")),
    settle("운영 배포 실행", listRuns("prodDeploy")),
    settle("dev 브랜치", branchHead("dev")),
    settle("main 브랜치", branchHead("main")),
  ]);
  const [devStages, buildStages, deployStages] = await Promise.all([
    devRuns ? settle("개발 배포 로그", latestPerApp(devRuns, "development")) : null,
    buildRuns ? settle("운영 빌드 로그", latestPerApp(buildRuns, "production")) : null,
    deployRuns ? settle("운영 배포 로그", latestPerApp(deployRuns, "production")) : null,
  ]);
  const lists: [AppWorkflow, Run[] | null][] = [
    ["devDeploy", devRuns],
    ["prodBuild", buildRuns],
    ["prodDeploy", deployRuns],
  ];
  const pipelines = await Promise.all(
    lists.map(async ([workflow, runs]) => {
      if (!runs) return status.runs.filter((run) => run.workflow === workflow);
      runLists[workflow] = runs;
      return (await settle(`${workflow} 실행 단계`, pipelinesOf(workflow, runs))) ?? status.runs.filter((run) => run.workflow === workflow);
    }),
  );
  const previous = new Map(status.apps.map((app) => [app.id, app]));
  const apps = status.apps.map((app): DeployApp => {
    const id = app.id;
    const before = previous.get(id) ?? app;
    return {
      ...app,
      // 읽기에 실패한 단계는 지난 값을 둔다.
      dev: { ...app.dev, deploy: devStages ? (devStages.get(id) ?? null) : before.dev.deploy },
      prod: {
        ...app.prod,
        build: buildStages ? (buildStages.get(id) ?? null) : before.prod.build,
        deploy: deployStages ? (deployStages.get(id) ?? null) : before.prod.deploy,
      },
    };
  });
  recentRuns = [...(devRuns ?? []), ...(buildRuns ?? [])];
  // 목록을 못 읽은 워크플로가 있으면 그 로그 캐시까지 버리게 되므로 정리를 미룬다.
  if (cacheDirty && devRuns && buildRuns && deployRuns) {
    // 지금 목록에 없는 실행은 버린다.
    const keep = new Set([...(devRuns ?? []), ...(buildRuns ?? []), ...(deployRuns ?? [])].map((r) => `${r.id}@${r.updatedAt}`));
    logCache = Object.fromEntries(Object.entries(logCache).filter(([key]) => keep.has(key)));
    try {
      mkdirSync(dirname(cachePath()), { recursive: true });
      writeFileSync(cachePath(), JSON.stringify(logCache));
      cacheDirty = false;
    } catch (error) {
      console.error("[dispatch-board] 배포 로그 캐시 저장 실패", error instanceof Error ? error.message : error);
    }
  }
  runErrors = errors;
  const runs = [...pipelines.flat(), ...status.runs.filter((run) => TARGET_OF.has(run.workflow))];
  const until = watchUntil(apps, runs);
  publish({
    apps,
    branches: { dev: dev ?? status.branches.dev, main: main ?? status.branches.main },
    runs,
    runsCheckedAt: new Date().toISOString(),
    eventDriven: isForwarded(APPS?.repo ?? ""),
    liveWatchUntil: until ? new Date(until).toISOString() : null,
  });
  // 실제 버전을 자주 읽어야 하는데 느린 주기에 걸려 있으면 바로 당긴다.
  if (until && !stopped && !liveJob && liveDueAt - Date.now() > LIVE_FAST_MS) scheduleLive(0);
}

async function readLive() {
  const errors: string[] = [];
  const checkedAt = new Date().toISOString();
  const results = await Promise.all(
    status.apps.map(async (app) => {
      const sites = SITES.get(app.id) ?? { dev: "", prod: "" };
      const live = async (env: "dev" | "prod"): Promise<LiveVersion> => {
        const { tags, error } = await probe(sites[env]);
        if (error) errors.push(`${app.id} ${env === "dev" ? "개발" : "운영"} 실제 버전: ${error}`);
        const counts = new Map<string, number>();
        for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
        const tag = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
        const sha = tag ? tag.slice(-7) : null;
        return {
          sha,
          tag,
          title: sha ? await commitTitle(sha, recentRuns) : null,
          mixed: counts.size > 1 ? [...counts.keys()] : [],
          checkedAt,
          error,
          url: sites[env],
        };
      };
      const [dev, prod] = await Promise.all([live("dev"), live("prod")]);
      return { ...app, dev: { ...app.dev, live: dev }, prod: { ...app.prod, live: prod } };
    }),
  );
  liveErrors = errors;
  // 읽는 동안 실행 상태가 바뀌었을 수 있어 실제 버전만 지금 상태에 얹는다.
  const byId = new Map(results.map((app) => [app.id, app]));
  publish({
    apps: status.apps.map((app) => {
      const read = byId.get(app.id);
      return read ? { ...app, dev: { ...app.dev, live: read.dev.live }, prod: { ...app.prod, live: read.prod.live } } : app;
    }),
    liveCheckedAt: checkedAt,
  });
}

/** 배포 대상: 실행 목록을 읽고, 실행이 바뀌었거나 오래됐으면 실제 버전과 아직 안 나간 변경도 읽는다. */
async function readTargets(force: boolean) {
  const errors: string[] = [];
  const read = await Promise.all(
    [...TARGET_OF].map(async ([workflow, target]) => {
      try {
        const runs = await listRuns(workflow);
        runLists[workflow] = runs;
        return { workflow, target, runs, pipelines: await pipelinesOf(workflow, runs) };
      } catch (error) {
        errors.push(message(`${target.project} ${target.label} 실행`, error));
        return null;
      }
    }),
  );
  const lists = read.filter((r) => r !== null);
  const key = lists.map(({ runs }) => runs[0] && `${runs[0].id}@${runs[0].updatedAt}`).join();
  const liveDue = force || key !== targetsRead.key || Date.now() - targetsRead.at > TARGET_LIVE_MS || targetsSettling();
  const lives = liveDue
    ? new Map(await Promise.all(TARGETS.map(async (target) => [target.id, await readTarget(target, status.targets.find((t) => t.id === target.id) ?? emptyTarget(target), errors)] as const)))
    : null;
  if (liveDue) targetsRead = { key, at: Date.now() };
  // 실제 버전을 이번에 읽지 않았으면 지난번의 읽기 실패를 그대로 둔다.
  targetErrors = lives ? errors : [...new Set([...errors, ...targetErrors.filter((error) => !/ 실행: /.test(error))])];
  const done = new Set<string>(lists.map(({ workflow }) => workflow));
  publish({
    targets: TARGETS.map((target) => {
      const before = status.targets.find((t) => t.id === target.id) ?? emptyTarget(target);
      const own = lists.find((list) => list.target === target);
      const last = own?.runs[0];
      return {
        ...before,
        ...lives?.get(target.id),
        deploy: own ? (last ? stage(last, { tag: null, failed: pipelineStatus(last) === "failure" }, false) : null) : before.deploy,
      };
    }),
    runs: [...status.runs.filter((run) => !done.has(run.workflow)), ...lists.flatMap(({ pipelines }) => pipelines)],
    // 앱별 배포가 있으면 readRuns 가 적는다.
    ...(APPS ? null : { runsCheckedAt: new Date().toISOString(), eventDriven: TARGETS.every((target) => isForwarded(target.repo)) }),
  });
}

/** 방금 끝난 배포가 있어 CloudFront 가 아직 옛 버전을 줄 수 있다. */
function targetsSettling() {
  return status.targets.some((target) => target.live && target.deploy?.status === "success" && Date.now() - Date.parse(target.deploy.at) < TARGET_WATCH_MS);
}

function refreshTargets(force = false): Promise<void> {
  if (TARGETS.length === 0) return Promise.resolve();
  // 도는 읽기가 있으면 끝난 뒤 한 번 더 읽는다. 읽는 사이 바뀐 것을 놓치지 않는다.
  if (targetsJob) return force ? targetsJob.then(() => refreshTargets(true)) : targetsJob;
  if (targetsTimer) clearTimeout(targetsTimer);
  targetsTimer = null;
  targetsJob = readTargets(force)
    .catch((error) => console.error("[dispatch-board] 배포 대상 읽기 실패", error instanceof Error ? error.message : error))
    .finally(() => {
      targetsJob = null;
      if (stopped) return;
      if (targetsTimer) clearTimeout(targetsTimer);
      targetsTimer = setTimeout(() => void refreshTargets(), targetsSettling() ? LIVE_FAST_MS : TARGETS.every((target) => isForwarded(target.repo)) ? RUNS_EVENT_MS : TARGET_POLL_MS);
      scheduleActive();
    });
  return targetsJob;
}

function refreshRuns(): Promise<void> {
  if (!APPS) return Promise.resolve();
  if (runsJob) return runsJob;
  if (runsTimer) clearTimeout(runsTimer);
  runsTimer = null;
  runsJob = readRuns()
    .catch((error) => console.error("[dispatch-board] 배포 실행 읽기 실패", error instanceof Error ? error.message : error))
    .finally(() => {
      runsJob = null;
      if (stopped) return;
      const forwarded = isForwarded(APPS?.repo ?? "");
      const busy = active();
      runsTimer = setTimeout(
        () => void refreshRuns(),
        forwarded ? (busy ? RUNS_EVENT_ACTIVE_MS : RUNS_EVENT_MS) : busy ? RUNS_POLL_ACTIVE_MS : RUNS_POLL_MS,
      );
      scheduleActive();
    });
  return runsJob;
}

/** 도는 실행만 다시 읽어 단계·앱별 진행을 갱신한다. 끝난 실행이 보이면 전체를 다시 읽는다. */
async function readActive() {
  let ended = false;
  let targetEnded = false;
  const started = status.runs;
  const runs = await Promise.all(
    started.map(async (pipeline) => {
      if (finished(pipeline)) return pipeline;
      try {
        const repo = repoOf(pipeline.workflow);
        const run: Run = { ...(JSON.parse(await cli("gh", ["api", `repos/${repo}/actions/runs/${pipeline.id}`, "--jq", RUN_FIELDS])) as Omit<Run, "repo">), repo };
        if (run.status === "completed") {
          if (TARGET_OF.has(pipeline.workflow)) targetEnded = true;
          else ended = true;
        }
        const list = (runLists[pipeline.workflow] ?? []).map((r) => (r.id === run.id ? run : r));
        runLists[pipeline.workflow] = list;
        return await pipelineOf(pipeline.workflow, run, list);
      } catch (error) {
        console.error("[dispatch-board] 도는 배포 실행 읽기 실패", error instanceof Error ? error.message : error);
        return pipeline;
      }
    }),
  );
  // 기다리는 사이 readRuns 가 새 목록을 냈으면 그것을 두고, 그대로인 항목만 바꾼다.
  const fresh = new Map(started.map((pipeline, i) => [pipeline, runs[i]]));
  publish({ runs: status.runs.map((pipeline) => fresh.get(pipeline) ?? pipeline), runsCheckedAt: new Date().toISOString() });
  if (ended) void refreshRuns();
  if (targetEnded) void refreshTargets(true);
}

function scheduleActive() {
  if (stopped || activeTimer || activeJob || !active()) return;
  activeTimer = setTimeout(() => {
    activeTimer = null;
    activeJob = readActive()
      .catch((error) => console.error("[dispatch-board] 도는 배포 실행 갱신 실패", error instanceof Error ? error.message : error))
      .finally(() => {
        activeJob = null;
        scheduleActive();
      });
  }, ACTIVE_MS);
}

function refreshLive(): Promise<void> {
  if (!APPS) return Promise.resolve();
  if (liveJob) return liveJob;
  if (liveTimer) clearTimeout(liveTimer);
  liveTimer = null;
  liveJob = readLive()
    .catch((error) => console.error("[dispatch-board] 실제 배포 버전 읽기 실패", error instanceof Error ? error.message : error))
    .finally(() => {
      liveJob = null;
      if (stopped) return;
      const until = watchUntil(status.apps, status.runs);
      scheduleLive(until ? LIVE_FAST_MS : LIVE_SLOW_MS);
    });
  return liveJob;
}

function scheduleLive(delay: number) {
  if (liveTimer) clearTimeout(liveTimer);
  liveDueAt = Date.now() + delay;
  liveTimer = setTimeout(() => void refreshLive(), delay);
}

/**
 * 이 레포의 GitHub Actions 실행 이벤트(요청·시작·끝)를 웹훅으로 받으면 부른다. 빌드·배포 워크플로가 아닌 것(PR 검사 등)은 거른다.
 * 배포 대상의 레포는 main 의 검사 실행도 받는다. main 에 머지된 것이라 아직 안 나간 변경이 달라진다.
 */
export function onDeployWorkflowRun(repo: string, path: string, branch: string) {
  const workflow = [...WORKFLOWS.values()].find((one) => one.repo === repo && path.endsWith(`/${one.file}`));
  if (workflow || (branch === "main" && TARGETS.some((target) => target.repo === repo))) onDeployRepoChange(repo);
}

/** 이 레포의 배포 실행이 바뀌었거나, 끊겼던 웹훅이 다시 붙었다. 배포를 보이지 않는 레포면 아무것도 하지 않는다. */
export function onDeployRepoChange(repo: string) {
  const refresh = repo === DEPLOY_REPO ? refreshRuns : TARGETS.some((target) => target.repo === repo) ? () => refreshTargets(true) : null;
  if (stopped || !refresh) return;
  const waiting = settleTimers.get(repo);
  if (waiting) clearTimeout(waiting);
  settleTimers.set(
    repo,
    setTimeout(() => {
      settleTimers.delete(repo);
      void refresh();
    }, SETTLE_MS),
  );
}

/** 실행이 올린 커밋과, 견줄 직전 성공 실행의 커밋. 최근 실행 목록 밖이면 직전 것은 null 이다. */
export async function runRange(workflow: string, runId: number): Promise<{ base: string | null; head: string }> {
  // reload 직후에는 저장해 둔 상태만 있고 실행 목록은 아직 읽는 중이다.
  if (!runLists[workflow]) await (TARGET_OF.has(workflow) ? refreshTargets() : refreshRuns());
  const runs = runLists[workflow] ?? [];
  const run = runs.find((r) => r.id === runId);
  if (!run) throw new Error("최근 실행 목록에 없는 실행입니다");
  const older = runs.filter((r) => r.createdAt < run.createdAt && r.branch === run.branch && r.conclusion === "success");
  if (workflow !== "prodDeploy") return { base: older[0]?.sha ?? null, head: run.sha };
  // 운영 배포는 실행 커밋이 아니라, 직접 적은 커밋이나 그 시점의 최신 운영 빌드 이미지를 올린다.
  const image = async (at: Run) => {
    const picked = at.conclusion ? Object.values(await parsedRun(at, "production"))[0]?.sha : undefined;
    return picked ?? (runLists.prodBuild ?? []).find((build) => build.conclusion === "success" && build.updatedAt <= at.createdAt)?.sha ?? at.sha;
  };
  // 앱 몇 개만 올린 배포는 견줄 기준이 되지 않는다. 이 실행의 앱을 모두 다룬 직전 배포를 찾는다.
  const own = run.conclusion ? Object.keys(await parsedRun(run, "production")) : [];
  const apps = own.length ? own : [...APP_IDS];
  for (const previous of older) {
    const covered = await parsedRun(previous, "production");
    if (apps.every((app) => covered[app])) return { base: await image(previous), head: await image(run) };
  }
  return { base: null, head: await image(run) };
}

export async function getDeployStatus(input: { refresh?: boolean }): Promise<DeployStatus> {
  if (input.refresh || !status.runsCheckedAt) await Promise.all([refreshRuns(), refreshLive(), refreshTargets(input.refresh)]);
  return status;
}

export function startDeployStatus() {
  logCache = readCache();
  status = readSavedStatus() ?? emptyStatus();
  stopped = false;
  void refreshRuns().then(() => refreshLive());
  void refreshTargets();
  return () => {
    stopped = true;
    for (const timer of [runsTimer, liveTimer, activeTimer, targetsTimer, ...settleTimers.values()]) if (timer) clearTimeout(timer);
    runsTimer = liveTimer = activeTimer = targetsTimer = null;
    settleTimers.clear();
  };
}
