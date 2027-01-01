import { z } from "zod";
import { OTHER_PROJECT_LABEL } from "../shared/contracts";
import { SETTINGS } from "./core/config";
import { expandHome } from "./core/system";

/* 쓰는 곳마다 다른 값(profile.json 의 paseo.settings.dispatch-board, 그 위에 기기 설정). 뜻은 OVERVIEW.md 「설정」에 있다. */

const path = z.string().transform(expandHome);

/** steps: 단계로 나눠 보일 주요 step 과 화면에 쓸 이름. */
const workflow = z.object({ file: z.string(), steps: z.array(z.tuple([z.string(), z.string()])) });

/** 한 레포에서 앱마다 이미지를 만들어 개발·운영에 올리는 배포. */
const appDeploy = z.object({
  /** 화면에 쓰는 이름. */
  project: z.string(),
  repo: z.string(),
  /** 이미지 이름. `{env}`(development·production)와 `{app}` 을 채운다. */
  image: z.string(),
  /** 앱이 로그인으로 넘기지 않고 404 페이지를 그리는 없는 경로. */
  probePath: z.string(),
  workflows: z.object({ devDeploy: workflow, prodBuild: workflow, prodDeploy: workflow }),
  /** id 는 배포 로그의 묶음 이름(`##[group]<id>`)이고, 로그에서 `\w` 로 읽는다. */
  apps: z.array(z.object({ id: z.string().regex(/^\w+$/), dev: z.string(), prod: z.string() })).min(1),
});

/** 실행 하나가 통째로 올리는 배포 대상. */
const target = z.object({
  id: z.string(),
  project: z.string(),
  label: z.string(),
  repo: z.string(),
  siteUrl: z.string(),
  /** 이 폴더를 건드린 커밋만 이 대상을 바꾼다. 비우면 모든 커밋이다. */
  paths: z.array(z.string()).default([]),
  /** 배포하는 Actions 워크플로. 직접 릴리스하면 없다. label 은 실행 줄에 쓰는 이름. */
  run: workflow.extend({ label: z.string() }).nullable().default(null),
  /** 실제 버전을 읽는 법. commit: 커밋이 적힌 파일, version: `version` 이 든 JSON(ref 의 `{version}` 이 그 태그), release: 최신 GitHub 릴리스. 읽을 수 없으면 없다. */
  live: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("commit"), url: z.string() }),
      z.object({ kind: z.literal("version"), url: z.string(), ref: z.string() }),
      z.object({ kind: z.literal("release") }),
    ])
    .nullable()
    .default(null),
});
export type Target = z.infer<typeof target>;

export const settings = z
  .strictObject({
    remoteHost: z.string().optional(),
    reposDir: path.prefault("~/repos"),
    directRepos: z.array(path).default([]),
    appNames: z.record(z.string(), z.string()).default({}),
    launchdPrefix: z.string().default(""),
    usageReviewProject: z.string().optional(),
    otherProjectName: z.string().trim().min(1).default(OTHER_PROJECT_LABEL),
    otherDir: path.prefault("~/scratch"),
    webhookRepos: z.array(z.string()).default([]),
    stories: z.object({ name: z.string(), repo: path, registry: z.string() }).optional(),
    deploy: z.object({ apps: appDeploy.optional(), targets: z.array(target).default([]) }).prefault({}),
  })
  .parse(SETTINGS);
