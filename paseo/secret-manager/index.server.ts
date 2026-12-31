import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineAgentTool, type AgentToolContext, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { CaptureError, captureValue } from "./server/capture";
import { projectPath, projectRoot, runWithSecrets, type RunResult } from "./server/run";
import { dataPath } from "./server/core/data-path";
import { WINDOWS } from "./server/core/system";
import { deleteSecret, openVault, readSecrets, upsertSecret, vaultDir, visibleSecrets } from "./server/vault";
import { listSecrets, removeSecret, revealSecret, saveSecret, SECRET_NAME } from "./shared/contracts";

const PROMPT = [
  "API 키·토큰·테스트 계정 비밀번호 같은 시크릿이 필요하면 secrets_list 로 이름을 찾고,",
  'secrets_run 의 secrets 에 이름을 넣은 뒤 명령에서 "$NAME" 으로 참조한다. 값은 env 로만 주입되고 출력에서는 가려진다.',
  "시크릿 값을 출력·인코딩·파일 저장해 보려 하지 않고, 사용자에게 값을 묻지도 않는다. 필요한 시크릿이 없으면 사용자에게 「시크릿 관리」 화면에 등록해 달라고 이름을 제안한다.",
  "사용자가 값 저장을 요청하면 secrets_save 로 명령 출력·파일(.env 의 한 줄, JSON 필드 포함)·클립보드에서 값을 보지 않고 바로 저장한다. 그 값을 먼저 읽거나 출력하지 않는다(.env 도 열지 않고 envKey 로 넘긴다).",
].join(" ");

const listTool = defineAgentTool({
  name: "secrets_list",
  title: "시크릿 목록",
  description:
    "이 작업 폴더에서 쓸 수 있는 시크릿(환경변수) 이름과 설명을 돌려준다. 값은 돌려주지 않는다. 프로젝트 시크릿이 같은 이름의 전역 시크릿을 덮는다.",
  input: z.object({}),
  async execute(_input, { agent }) {
    const project = await projectRoot(agent.cwd);
    const secrets = visibleSecrets(await readSecrets(), project);
    if (secrets.length === 0) return { text: "등록된 시크릿이 없습니다." };
    const lines = secrets.map((s) => `- ${s.name} (${s.scope ? "프로젝트" : "전역"})${s.description ? `: ${s.description}` : ""}`);
    return { text: lines.join("\n"), structuredContent: { secrets: secrets.map(({ name, scope, description }) => ({ name, scope, description })) } };
  },
});

const FOREGROUND_TIMEOUT_SECONDS = 600;
const BACKGROUND_TIMEOUT_SECONDS = 7200;

const runTool = defineAgentTool({
  name: "secrets_run",
  title: "시크릿 주입 실행",
  description: [
    `secrets 에 적은 시크릿을 환경변수로 넣고 command 를 에이전트 작업 폴더에서 로그인 셸(${WINDOWS ? "Git Bash, bash" : "zsh"} -lc)로 실행한다.`,
    'command 에서는 "$NAME" 으로 참조한다(예: agent-browser fill @e3 "$TEST_PASSWORD", curl -H "Authorization: Bearer $API_TOKEN" ...).',
    "stdout·stderr 를 합쳐 돌려주며 시크릿 값은 ***NAME*** 으로 가려진다. stdin 은 없다. 명령이 끝나면 백그라운드로 남긴 자식 프로세스도 종료되므로 오래 도는 서버는 띄울 수 없다.",
    "포그라운드 timeoutSeconds 는 600 까지다. 오래 걸리는 명령(ui-diff 전체 등)은 나눠 부르지 말고 background true 로 한 번에 돌린다(최대 7200초).",
    "그러면 바로 돌아오고, 가린 출력은 돌려준 로그 파일에 쌓이며, 끝나면 이 세션에 [secrets_run 끝] 메시지(종료 코드·출력 끝 부분)가 온다. 기다리는 동안 다른 일을 하거나 턴을 마쳐도 된다.",
    ...(WINDOWS ? ["Git Bash 는 「/」 로 시작하는 인자를 Windows 경로로 바꾼다. 값을 Windows 프로그램의 인자로 넘기면 명령 앞에 MSYS_NO_PATHCONV=1 을 붙인다."] : []),
  ].join(" "),
  input: z.object({
    command: z.string().min(1),
    secrets: z.array(z.string().regex(SECRET_NAME)).min(1),
    timeoutSeconds: z.number().int().min(1).max(BACKGROUND_TIMEOUT_SECONDS).optional().describe("기본 120, background 면 3600"),
    background: z.boolean().default(false),
  }),
  async execute(input, { agent, paseo, signal }) {
    const timeoutSeconds = input.timeoutSeconds ?? (input.background ? 3600 : 120);
    if (!input.background && timeoutSeconds > FOREGROUND_TIMEOUT_SECONDS) {
      return { isError: true, text: `포그라운드 timeoutSeconds 는 ${FOREGROUND_TIMEOUT_SECONDS} 까지입니다. 더 오래 걸리면 background true 로 부르세요.` };
    }
    const visible = visibleSecrets(await readSecrets(), await projectRoot(agent.cwd));
    const picked = input.secrets.map((name) => visible.find((s) => s.name === name));
    const missing = input.secrets.filter((_, i) => !picked[i]);
    if (missing.length > 0) return { isError: true, text: `없는 시크릿: ${missing.join(", ")}. secrets_list 로 이름을 확인하세요.` };
    const run = {
      command: input.command,
      cwd: agent.cwd,
      secrets: picked.filter((s) => s !== undefined),
      // 에이전트 셸과 같게 — 실행 기록을 세션에 묶는 스크립트(ui-diff 등)가 이 값을 읽는다.
      agentEnv: {
        PASEO_AGENT_ID: agent.id,
        PASEO_AGENT_CWD: agent.cwd,
        ...(agent.workspaceId ? { PASEO_WORKSPACE_ID: agent.workspaceId } : {}),
      },
      timeoutMs: timeoutSeconds * 1000,
    };
    if (input.background) return { text: startBackground(paseo, agent.id, run, timeoutSeconds) };
    const result = await runWithSecrets({ ...run, signal });
    return { isError: result.exitCode !== 0, text: `${statusText(result, timeoutSeconds)}\n${result.output}` };
  },
});

/** 끝 알림에 붙이는 출력 끝 부분 길이. 전체는 로그 파일에 있다. */
const NOTIFY_TAIL = 4_000;
const LOG_DIR = join(tmpdir(), "paseo-secrets-run");

type PaseoApi = AgentToolContext["paseo"];

/** 돌고 있는 백그라운드 실행. 플러그인을 내리면 멈추고 그 세션에 알린다. */
const jobs = new Map<string, { abort: AbortController; agentId: string; paseo: PaseoApi; command: string; logPath: string }>();
let disposing = false;

function statusText(result: RunResult, timeoutSeconds: number) {
  if (result.timedOut) return `시간 초과(${timeoutSeconds}초)로 중단했습니다`;
  return result.signal ? `signal ${result.signal}` : `exit code ${result.exitCode}`;
}

const clipCommand = (command: string) => (command.length > 120 ? `${command.slice(0, 120)}…` : command);

/**
 * 명령을 백그라운드로 돌리고 바로 안내 글을 돌려준다. 끝나면 그 세션에 결과를 보낸다(돌고 있는 턴은 끊지 않고 뒤에 줄 세운다).
 * 포그라운드는 600초 상한 때문에 긴 ui-diff 를 시나리오 몇 개씩 나눠 여러 번 부르게 됐다(2026-12 7일 집계: 3번 이상 이어 부른 묶음 53개·257회).
 */
function startBackground(paseo: PaseoApi, agentId: string, run: Omit<Parameters<typeof runWithSecrets>[0], "signal">, timeoutSeconds: number) {
  const id = randomUUID().slice(0, 8);
  mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
  const logPath = join(LOG_DIR, `${id}.log`);
  const abort = new AbortController();
  jobs.set(id, { abort, agentId, paseo, command: run.command, logPath });
  const started = Date.now();
  void runWithSecrets({ ...run, logPath, signal: abort.signal }).then(async (result) => {
    jobs.delete(id);
    if (disposing) return;
    const seconds = Math.round((Date.now() - started) / 1000);
    // 줄 처음부터 보이되, 끝 부분에 줄바꿈이 없거나 맨 끝에만 있으면(긴 한 줄) 글자 수로 자른다.
    const from = Math.max(result.output.length - NOTIFY_TAIL, 0);
    const lineEnd = from > 0 ? result.output.indexOf("\n", from) : -1;
    const tail = result.output.slice(lineEnd === -1 || lineEnd === result.output.length - 1 ? from : lineEnd + 1);
    const text = [
      `[secrets_run 끝] ${id}: ${statusText(result, timeoutSeconds)} (${seconds}초)`,
      `명령: ${clipCommand(run.command)}`,
      `전체 출력(가림): ${logPath}`,
      "출력 끝 부분:",
      tail,
    ].join("\n");
    await paseo.agents
      .ref(agentId)
      .send(text, { activeTurnBehavior: "queue" })
      .catch((error) => console.error("[secret-manager] 백그라운드 실행 결과 전달 실패", error instanceof Error ? error.message : error));
  });
  return `백그라운드로 시작했습니다(${id}, 최대 ${timeoutSeconds}초). 가린 출력은 ${logPath} 에 쌓입니다. 끝나면 이 세션에 [secrets_run 끝] 메시지가 옵니다.`;
}

const saveTool = defineAgentTool({
  name: "secrets_save",
  title: "시크릿 저장",
  description: [
    "값을 에이전트가 보지 않고 금고에 저장한다. 값은 돌려주지 않고 이름·범위·길이만 돌려준다. 사용자가 저장을 요청했을 때만 쓴다.",
    'source.kind "command": 명령(로그인 셸, 에이전트 작업 폴더)의 stdout 이 값이다(끝 줄바꿈 하나는 뗌). 예: gh auth token, ' + (WINDOWS ? "" : "security find-generic-password -s X -w, ") + "op read op://..., aws ... --query ... --output text.",
    '명령에 이미 있는 시크릿이 필요하면 source.secrets 에 이름을 넣고 "$NAME" 으로 참조한다. 실패하면 저장하지 않고 가린 stderr 만 돌려준다.',
    '"file": 파일 전체(끝 줄바꿈 하나는 뗌), envKey 를 주면 dotenv 의 그 KEY= 줄 값, field 를 주면 JSON 의 그 필드(점으로 이은 경로).',
    '"clipboard": 사용자가 복사해 둔 값.',
    "scope 는 project(에이전트 작업 폴더의 원본 git 레포, 기본)나 global. 같은 범위에 같은 이름이 있으면 overwrite 가 true 일 때만 값을 바꾼다.",
  ].join(" "),
  input: z.object({
    name: z.string().regex(SECRET_NAME),
    description: z.string().optional().describe("무엇에 쓰는 값인지. 비우면 기존 설명을 둔다"),
    scope: z.enum(["project", "global"]).default("project"),
    overwrite: z.boolean().default(false),
    source: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("command"),
        command: z.string().min(1),
        secrets: z.array(z.string().regex(SECRET_NAME)).default([]),
        timeoutSeconds: z.number().int().min(1).max(600).default(120),
      }),
      z.object({ kind: z.literal("file"), path: z.string().min(1), envKey: z.string().optional(), field: z.string().optional() }),
      z.object({ kind: z.literal("clipboard") }),
    ]),
  }),
  async execute(input, { agent, signal }) {
    const project = await projectRoot(agent.cwd);
    if (input.scope === "project" && !project) {
      return { isError: true, text: `${agent.cwd} 는 git 레포가 아니어서 프로젝트 범위로 저장할 수 없습니다. scope "global" 을 쓰세요.` };
    }
    const scope = input.scope === "project" ? project : null;
    const all = await readSecrets();
    const existing = all.find((s) => s.name === input.name && s.scope === scope);
    if (existing && !input.overwrite) {
      return {
        isError: true,
        text: `${input.name} 이(가) 이미 ${scope ? "이 프로젝트" : "전역"}에 있습니다. 값을 바꾸려면 사용자에게 확인받고 overwrite true 로 다시 부르세요.`,
      };
    }
    let value: string;
    try {
      if (input.source.kind === "command") {
        const visible = visibleSecrets(all, project);
        const picked = input.source.secrets.map((name) => visible.find((s) => s.name === name));
        const missing = input.source.secrets.filter((_, i) => !picked[i]);
        if (missing.length > 0) return { isError: true, text: `없는 시크릿: ${missing.join(", ")}. secrets_list 로 이름을 확인하세요.` };
        value = await captureValue(
          {
            kind: "command",
            command: input.source.command,
            secrets: picked.filter((s) => s !== undefined),
            agentEnv: { PASEO_AGENT_ID: agent.id, PASEO_AGENT_CWD: agent.cwd, ...(agent.workspaceId ? { PASEO_WORKSPACE_ID: agent.workspaceId } : {}) },
            timeoutMs: input.source.timeoutSeconds * 1000,
          },
          agent.cwd,
          signal,
        );
      } else value = await captureValue(input.source, agent.cwd, signal);
    } catch (error) {
      if (error instanceof CaptureError) return { isError: true, text: error.message };
      throw error;
    }
    await upsertSecret({ id: existing?.id, name: input.name, scope, description: input.description ?? existing?.description ?? "", value });
    const where = scope ? `프로젝트 ${scope}` : "전역";
    const verb = existing ? "값을 바꿨습니다" : "저장했습니다";
    return { text: `${verb}: ${input.name} (${where}, ${value.length}자). 값은 보이지 않으며 secrets_run 에서 "$${input.name}" 으로 씁니다.` };
  },
});

export default function contribute(server: PluginServerContext) {
  openVault(dataPath(server, "secret-manager/vault"));
  disposing = false;
  server.handle(listSecrets, async (_input, { paseo }) => {
    const secrets = await readSecrets();
    const projects = new Set(secrets.flatMap((s) => (s.scope ? [s.scope] : [])));
    const workspaces = await paseo.workspaces.list().catch(() => null);
    for (const w of workspaces?.entries ?? []) if (w.projectKind === "git" && w.projectRootPath) projects.add(await projectPath(w.projectRootPath));
    return {
      secrets: secrets.map(({ id, name, scope, description, updatedAt }) => ({ id, name, scope, description, updatedAt })),
      projects: [...projects].sort(),
      vaultDir,
      windows: WINDOWS,
    };
  });
  server.handle(revealSecret, async ({ id }) => {
    const secret = (await readSecrets()).find((s) => s.id === id);
    if (!secret) throw new Error("시크릿을 찾지 못했습니다");
    return { value: secret.value };
  });
  server.handle(saveSecret, async (input) => ({ id: await upsertSecret(input) }));
  server.handle(removeSecret, async ({ id }) => {
    await deleteSecret(id);
    return {};
  });

  server.addHook("agent.open.before", async ({ request }) => {
    if (request.background || request.purpose !== "interactive") return undefined;
    return {
      ...request,
      tools: [...request.tools, listTool, runTool, saveTool],
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), PROMPT],
    };
  });
  return () => {
    // 플러그인을 내리면 결과를 전달할 수 없으므로 멈추고, 다시 돌리라고 알린다.
    disposing = true;
    for (const [id, job] of jobs) {
      job.abort.abort();
      void job.paseo.agents
        .ref(job.agentId)
        .send(`[secrets_run 끝] ${id}: 시크릿 관리 플러그인을 다시 불러오느라 중단했습니다. 명령: ${clipCommand(job.command)}. 지금까지 출력(가림): ${job.logPath}. 필요하면 다시 돌리세요.`, {
          activeTurnBehavior: "queue",
        })
        .catch(() => undefined);
    }
    jobs.clear();
  };
}
