import { spawnProcess, terminateProcess } from "@getpaseo/plugin/server";
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname } from "node:path";
import { childEnv, WINDOWS } from "./core/system";
import { cli, PATH } from "./exec";
import { dataFile } from "./paths";

/*
 * GitHub PR 이벤트를 `gh webhook forward`(GitHub 가 웹소켓으로 이벤트를 넘겨 주는 gh 확장)로 받아,
 * 바뀐 PR 을 바로 알린다. 이 Mac 에 외부에서 닿는 주소를 열지 않는다(받는 서버는 127.0.0.1, 서명 검증).
 * 레포마다 전달기는 하나만 둘 수 있어, 다른 사람이 이미 쓰고 있으면 그 레포는 묶음 점검이 맡는다.
 */
/** workflow_run 은 배포 상태 화면(deploy-status)이 쓴다. */
const EVENTS = ["pull_request", "pull_request_review", "check_suite", "check_run", "workflow_run"];
/** 전달기가 끊기거나 못 뜨면 이만큼 뒤에 다시 띄운다. 그동안은 묶음 점검이 맡는다. */
const RETRY_MS = 60_000;
/** 같은 PR 의 이벤트(체크 여러 개 시작·끝)는 잠깐 모아 한 번만 다시 읽는다. */
const SETTLE_MS = 1_000;
/** 데몬이 강제로 죽어 지우지 못한 전달용 웹훅 id. 다음에 띄울 때 먼저 지운다. */
const hooksPath = () => dataFile("webhooks.json");

const secret = randomBytes(32).toString("hex");
type Forwarder = { child: ChildProcess | null; connected: boolean; retry: ReturnType<typeof setTimeout> | null };
const forwarders = new Map<string, Forwarder>();
const settling = new Map<string, ReturnType<typeof setTimeout>>();
let server: Server | null = null;
let port: Promise<number> | null = null;
let onPr: (url: string) => void = () => {};
let onConnect: (repo: string) => void = () => {};
let onDisconnect: (repo: string) => void = () => {};
let onDependabotPr: () => void = () => {};
let onWorkflowRun: (repo: string, path: string, branch: string) => void = () => {};
let stopped = false;

function readHooks(): Record<string, number> {
  try {
    return JSON.parse(readFileSync(hooksPath(), "utf8")) as Record<string, number>;
  } catch {
    return {};
  }
}

function writeHook(repo: string, id: number | null) {
  const hooks = readHooks();
  if (id === null) delete hooks[repo];
  else hooks[repo] = id;
  mkdirSync(dirname(hooksPath()), { recursive: true });
  writeFileSync(hooksPath(), JSON.stringify(hooks));
}

function deleteHook(repo: string, id: number) {
  return cli("gh", ["api", "-X", "DELETE", `repos/${repo}/hooks/${id}`])
    .catch(() => {})
    .then(() => writeHook(repo, null));
}

/** 이벤트에 걸린 PR 주소들. 체크 이벤트는 같은 레포 PR 번호만 준다. */
function prUrlsOf(event: string, body: Record<string, any>): string[] {
  const repo = body.repository?.full_name as string | undefined;
  if (event === "pull_request" || event === "pull_request_review") return body.pull_request?.html_url ? [body.pull_request.html_url] : [];
  const prs = (body[event]?.pull_requests ?? []) as { number: number }[];
  return repo ? prs.map((pr) => `https://github.com/${repo}/pull/${pr.number}`) : [];
}

function verified(signature: string | undefined, raw: Buffer) {
  if (!signature) return false;
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`);
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function listen(): Promise<number> {
  port ??= new Promise((resolve, reject) => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const raw = Buffer.concat(chunks);
        if (!verified(req.headers["x-hub-signature-256"] as string | undefined, raw)) {
          res.writeHead(401).end();
          return;
        }
        res.writeHead(204).end();
        try {
          const event = String(req.headers["x-github-event"]);
          const body = JSON.parse(raw.toString("utf8"));
          if (event === "pull_request" && body.action === "opened" && body.pull_request?.user?.login === "dependabot[bot]") onDependabotPr();
          if (event === "workflow_run" && body.repository?.full_name) onWorkflowRun(body.repository.full_name, String(body.workflow_run?.path ?? ""), String(body.workflow_run?.head_branch ?? ""));
          for (const url of prUrlsOf(event, body)) {
            const before = settling.get(url);
            if (before) clearTimeout(before);
            settling.set(url, setTimeout(() => {
              settling.delete(url);
              onPr(url);
            }, SETTLE_MS));
          }
        } catch (error) {
          console.error("[dispatch-board] 웹훅 이벤트 처리 실패", error instanceof Error ? error.message : error);
        }
      });
    });
    const onListenError = (error: Error) => {
      // 실패한 약속을 붙들고 있으면 이후 시작이 모두 같은 실패를 받으므로 다음 시도에 새로 연다.
      port = null;
      server = null;
      reject(error);
    };
    server.once("error", onListenError);
    server.listen(0, "127.0.0.1", () => {
      server?.off("error", onListenError);
      const address = server?.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    });
  });
  return port;
}

async function start(repo: string) {
  const entry = forwarders.get(repo);
  if (!entry || stopped) return;
  const stale = readHooks()[repo];
  if (stale) await deleteHook(repo, stale);
  const url = `http://127.0.0.1:${await listen()}/`;
  if (stopped || forwarders.get(repo) !== entry) return;
  const args = ["webhook", "forward", `--repo=${repo}`, `--events=${EVENTS.join(",")}`, `--url=${url}`, `--secret=${secret}`];
  // gh 가 확장 바이너리를 자식으로 띄우므로 프로세스 묶음째 끈다. Windows 는 묶음 대신 하위 프로세스를 찾아 끄고, detached 면 콘솔 창이 뜬다.
  const options: SpawnOptions = { env: childEnv({ PATH }), stdio: ["ignore", "pipe", "pipe"], detached: !WINDOWS };
  const child = WINDOWS ? spawnProcess("gh", args, options) : spawn("gh", args, options);
  entry.child = child;
  let output = "";
  const onOutput = (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-2_000);
    if (entry.connected || !output.includes("Forwarding Webhook events")) return;
    entry.connected = true;
    // 띄운 웹훅 id 를 적어 두어, 데몬이 강제로 죽어도 다음에 지운다. 레포에 전달용 웹훅은 하나뿐이다.
    void cli("gh", ["api", `repos/${repo}/hooks`, "--jq", '[.[] | select(.config.url == "https://webhook-forwarder.github.com/hook") | .id][0]'])
      .then((id) => Number(id) && writeHook(repo, Number(id)))
      .catch(() => {});
    onConnect(repo);
  };
  child.stdout?.on("data", onOutput);
  child.stderr?.on("data", onOutput);
  const onEnd = (detail: string) => {
    if (entry.child !== child) return;
    const wasConnected = entry.connected;
    entry.child = null;
    entry.connected = false;
    if (stopped || forwarders.get(repo) !== entry) return;
    onDisconnect(repo);
    if (!wasConnected) console.error(`[dispatch-board] PR 웹훅 전달기 실패(${repo}): ${detail}`);
    retryLater(repo, entry);
  };
  child.on("exit", () => onEnd(output.trim().split("\n").slice(-2).join(" ")));
  // gh 를 못 찾는 등 띄우기부터 실패하면 exit 없이 error 만 온다.
  child.on("error", (error) => onEnd(error.message));
}

/** 시작이 어디서 실패하든 같은 간격으로 다시 시도한다(조용히 멈추지 않게). */
function retryLater(repo: string, entry: Forwarder) {
  if (entry.retry || stopped || forwarders.get(repo) !== entry) return;
  entry.retry = setTimeout(() => {
    entry.retry = null;
    void start(repo).catch((error) => {
      console.error(`[dispatch-board] PR 웹훅 전달기 시작 실패(${repo})`, error instanceof Error ? error.message : error);
      retryLater(repo, entry);
    });
  }, RETRY_MS);
}

/** 이 레포들(설정 webhookRepos)의 PR 이벤트를 받는다. 여기 없는 레포의 PR 은 묶음 점검이 맡는다. 이미 받는 레포는 그대로 둔다. */
export function forwardRepos(repos: Iterable<string>) {
  if (stopped) return;
  for (const repo of repos) {
    if (forwarders.has(repo)) continue;
    const entry: Forwarder = { child: null, connected: false, retry: null };
    forwarders.set(repo, entry);
    void start(repo).catch((error) => {
      console.error(`[dispatch-board] PR 웹훅 전달기 시작 실패(${repo})`, error instanceof Error ? error.message : error);
      retryLater(repo, entry);
    });
  }
}

/** 전달기가 붙어 있어 이벤트로 받는 레포인지. 아니면 묶음 점검이 맡는다. */
export function isForwarded(repo: string) {
  return forwarders.get(repo)?.connected ?? false;
}

/**
 * onPr: PR 이벤트가 오면 그 PR 주소로 부른다. onConnect: 전달기가 (다시) 붙으면 부른다(끊긴 사이 놓친 변화를 다시 읽게).
 * onDisconnect: 전달기가 끊기면 부른다(다시 붙을 때까지 묶음 점검이 맡게). onDependabotPr: Dependabot 이 PR 을 열면 부른다.
 * onWorkflowRun: GitHub Actions 실행이 요청·시작·끝나면 그 레포와 워크플로 파일 경로(`.github/workflows/x.yaml`), 브랜치로 부른다.
 */
export function startPrWebhooks(handlers: {
  onPr: (url: string) => void;
  onConnect: (repo: string) => void;
  onDisconnect: (repo: string) => void;
  onDependabotPr: () => void;
  onWorkflowRun: (repo: string, path: string, branch: string) => void;
}) {
  stopped = false;
  ({ onPr, onConnect, onDisconnect, onDependabotPr, onWorkflowRun } = handlers);
  return () => {
    stopped = true;
    for (const [repo, entry] of forwarders) {
      if (entry.retry) clearTimeout(entry.retry);
      if (WINDOWS && entry.child) void terminateProcess(entry.child).catch(() => {});
      else if (entry.child?.pid) {
        try {
          process.kill(-entry.child.pid);
        } catch {}
      }
      // gh 확장은 끝나도 웹훅을 지우지 않는다.
      const id = readHooks()[repo];
      if (id) void deleteHook(repo, id);
    }
    forwarders.clear();
    settling.forEach(clearTimeout);
    settling.clear();
    server?.close();
    server = null;
    port = null;
  };
}
