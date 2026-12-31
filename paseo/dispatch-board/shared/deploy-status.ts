import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * 한 레포의 앱별 배포 상태(apps)와 통째로 올리는 배포 대상(targets)의 상태. 무엇을 볼지는 설정 deploy 가 정한다.
 * 단계마다 그 앱을 마지막으로 다룬 GitHub Actions 실행과, 실제 사이트가 내려 주는 버전을 담는다.
 */

/** 단계 하나(빌드 또는 배포)를 마지막으로 다룬 실행. */
const stageRun = z.object({
  status: z.enum(["queued", "running", "success", "failure", "cancelled"]),
  /** 실행 커밋 앞 7자. 이미지 태그·실제 버전의 sha 와 같은 값이다. */
  sha: z.string(),
  branch: z.string(),
  /** 이미지 태그(「20261204140525-adc345d」). 로그에서 못 찾으면 null. */
  tag: z.string().nullable(),
  /** 끝났으면 끝난 시각, 아니면 시작 시각. */
  at: z.string(),
  url: z.string(),
  /** 커밋 제목(수동 실행이면 워크플로 이름). */
  title: z.string(),
  actor: z.string().nullable(),
  event: z.string(),
  /** 실행이 끝나지 않아 이 앱이 대상인지 바뀐 파일로 추정했다. */
  guessed: z.boolean(),
});
export type StageRun = z.infer<typeof stageRun>;

/** 실제 사이트에서 읽은 버전(Next.js deploymentId = 이미지 태그). */
const liveVersion = z.object({
  sha: z.string().nullable(),
  tag: z.string().nullable(),
  /** 커밋 제목. 모르면 null. */
  title: z.string().nullable(),
  /** 여러 번 읽어 버전이 둘 이상 보였다(ECS 가 태스크를 바꾸는 중). */
  mixed: z.array(z.string()),
  checkedAt: z.string(),
  error: z.string().nullable(),
  url: z.string(),
});
export type LiveVersion = z.infer<typeof liveVersion>;

const deployApp = z.object({
  id: z.string(),
  dev: z.object({ deploy: stageRun.nullable(), live: liveVersion.nullable() }),
  prod: z.object({ build: stageRun.nullable(), deploy: stageRun.nullable(), live: liveVersion.nullable() }),
});
export type DeployApp = z.infer<typeof deployApp>;

const branchHead = z.object({ sha: z.string(), title: z.string(), at: z.string() });

/** 앱별 배포의 워크플로 셋. 배포 대상의 워크플로는 대상 id 로 부른다. */
export const APP_WORKFLOWS = ["devDeploy", "prodBuild", "prodDeploy"] as const;
export type AppWorkflow = (typeof APP_WORKFLOWS)[number];

/** 실행의 한 단계(GitHub Actions step 묶음). */
const runPhase = z.object({
  label: z.string(),
  status: z.enum(["pending", "running", "success", "failure", "skipped"]),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  /** 지난 성공 실행에서 이 단계가 걸린 시간(초). */
  typicalSeconds: z.number().nullable(),
});
export type RunPhase = z.infer<typeof runPhase>;

/** 빌드·배포 실행 하나. 단계와, 한 단계 안에서 차례로 처리하는 앱별 진행을 담는다. */
const pipelineRun = z.object({
  /** AppWorkflow 또는 배포 대상의 id. */
  workflow: z.string(),
  /** 실행 줄에 쓰는 이름. */
  label: z.string(),
  id: z.number(),
  url: z.string(),
  /** waiting: environment 승인 대기. */
  status: z.enum(["waiting", "queued", "running", "success", "failure", "cancelled"]),
  sha: z.string(),
  branch: z.string(),
  title: z.string(),
  actor: z.string().nullable(),
  event: z.string(),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
  phases: z.array(runPhase),
  /** 앱별 진행. 로그를 아직 못 읽었으면 대상 앱(추정 포함)이 모두 pending 이다. */
  apps: z.array(z.object({ id: z.string(), state: z.enum(["pending", "running", "success", "failure"]) })),
  appsGuessed: z.boolean(),
  /** 실행 중 로그를 읽어 앱별 진행을 알고 있다. */
  appsLive: z.boolean(),
});
export type PipelineRun = z.infer<typeof pipelineRun>;

const changeCommit = z.object({ sha: z.string(), title: z.string(), author: z.string().nullable(), url: z.string(), pr: z.number().nullable() });
export type ChangeCommit = z.infer<typeof changeCommit>;

/** 실제 버전 뒤로 main 에 들어왔지만 아직 나가지 않은 커밋. 새것부터. */
const pendingChanges = z.object({ compareUrl: z.string(), commits: z.array(changeCommit) });
export type PendingChanges = z.infer<typeof pendingChanges>;

/** 실행 하나가 통째로 올리는 배포 대상 하나. */
const deployTarget = z.object({
  id: z.string(),
  project: z.string(),
  label: z.string(),
  siteUrl: z.string(),
  /** 배포하는 실행의 이름. Actions 로 내지 않고 직접 릴리스하는 대상은 null. */
  run: z.string().nullable(),
  /** 실제 버전을 무엇으로 아는지. 읽을 수 없는 대상은 null. */
  liveBy: z.enum(["commit", "version", "release"]).nullable(),
  /** 마지막 배포 실행. */
  deploy: stageRun.nullable(),
  /** 실제 버전. tag 는 사람이 부르는 버전(v0.36.4)이고 커밋으로만 부르면 null. 읽을 수 없는 대상은 null. */
  live: liveVersion.nullable(),
  /** 실제 버전이 올라간 시각. */
  liveAt: z.string().nullable(),
  pending: pendingChanges.nullable(),
});
export type DeployTarget = z.infer<typeof deployTarget>;

export const deployStatus = z.object({
  /** 앱별 배포의 이름과 레포. 앱별 배포가 없으면 null. */
  project: z.string().nullable(),
  repo: z.string().nullable(),
  apps: z.array(deployApp),
  targets: z.array(deployTarget),
  branches: z.object({ dev: branchHead.nullable(), main: branchHead.nullable() }),
  /** 워크플로마다 도는 중·대기 중인 실행과 마지막으로 끝난 실행. */
  runs: z.array(pipelineRun),
  /** GitHub 실행을 마지막으로 읽은 시각. 아직 못 읽었으면 null. */
  runsCheckedAt: z.string().nullable(),
  liveCheckedAt: z.string().nullable(),
  /** 워크플로 이벤트를 웹훅으로 바로 받는 중인지. 아니면 주기적으로 읽는다. */
  eventDriven: z.boolean(),
  /** 배포가 끝나 실제 버전을 자주 다시 읽는 중이면 그 끝 시각. */
  liveWatchUntil: z.string().nullable(),
  errors: z.array(z.string()),
});
export type DeployStatus = z.infer<typeof deployStatus>;

export const getDeployStatus = defineRpc({
  name: "deploy.status",
  input: z.object({ refresh: z.boolean().optional() }),
  output: deployStatus,
});

/** 실행 하나에 담긴 PR. via 는 이 PR 을 묶어 온 릴리스 PR 번호. */
const changePr = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  author: z.string().nullable(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  via: z.number().nullable(),
});
export type ChangePr = z.infer<typeof changePr>;

const deployChanges = z.object({
  /** 견준 직전 성공 실행의 커밋. 찾지 못했으면 null 이고 이 실행의 커밋 하나만 담는다. */
  base: z.string().nullable(),
  head: z.string(),
  compareUrl: z.string().nullable(),
  prs: z.array(changePr),
  /** 새것부터. 브랜치를 합치기만 한 커밋은 뺀다. */
  commits: z.array(changeCommit),
  /** 커밋이 많아 최근 것만 담았으면 빠진 수. */
  omitted: z.number(),
});
export type DeployChanges = z.infer<typeof deployChanges>;

/** 실행이 직전 성공 실행보다 새로 담은 PR·커밋. */
export const getDeployChanges = defineRpc({
  name: "deploy.changes",
  input: z.object({ workflow: z.string(), runId: z.number() }),
  output: deployChanges,
});
