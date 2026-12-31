import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { PaseoApi } from "./paseo-api";
import { uiDiffResult } from "../shared/ui-diff";
import { allAgentRecords } from "./agent-store";

const run = promisify(execFile);

/** results.json 이 있는 폴더만 ui-diff 결과로 본다. */
function resultDir(dir: string) {
  const abs = resolve(dir);
  if (!existsSync(join(abs, "results.json"))) throw new Error(`ui-diff 결과가 없습니다: ${abs}`);
  return abs;
}

/** 「의도한 차이」로 승인한 시나리오 id 목록(결과 폴더의 approved.json). */
async function readApproved(abs: string): Promise<string[]> {
  const file = join(abs, "approved.json");
  return existsSync(file) ? (JSON.parse(await readFile(file, "utf8")) as string[]) : [];
}

export async function readUiDiff({ dir }: { dir: string }) {
  const abs = resultDir(dir);
  const raw: unknown[] = JSON.parse(await readFile(join(abs, "results.json"), "utf8"));
  const report = existsSync(join(abs, "report.md")) ? await readFile(join(abs, "report.md"), "utf8") : "";
  return { meta: report.split("\n")[1] ?? "", results: raw.map((r) => uiDiffResult.parse(r)), approved: await readApproved(abs) };
}

/** 결과 폴더별로 approved.json 읽고 쓰기를 한 줄로 세운다(동시에 승인하면 한쪽이 다른 쪽 승인을 덮어쓰지 않게). */
const approvedQueue = new Map<string, Promise<unknown>>();
function inQueue<T>(abs: string, fn: () => Promise<T>): Promise<T> {
  const run = (approvedQueue.get(abs) ?? Promise.resolve()).then(fn, fn);
  approvedQueue.set(abs, run.catch(() => undefined));
  return run;
}

/** 시나리오를 승인 목록에 넣고, 실행한 세션에 출력 폴더를 보내 다음 실행의 기준(UIDIFF_BASELINE)으로 쓰게 한다. 보내지 못하면 목록을 되돌린다. */
export async function approveUiDiff(paseo: PaseoApi, { agentId, dir, id }: { agentId: string; dir: string; id: string }) {
  const abs = resultDir(dir);
  const results = JSON.parse(await readFile(join(abs, "results.json"), "utf8")) as { id: string; status: string }[];
  if (!results.some((r) => r.id === id)) throw new Error(`없는 시나리오입니다: ${id}`);
  const file = join(abs, "approved.json");
  const { added, approved } = await inQueue(abs, async () => {
    const before = await readApproved(abs);
    if (before.includes(id)) return { added: false, approved: before };
    const next = [...before, id];
    await writeFile(file, JSON.stringify(next));
    return { added: true, approved: next };
  });
  const pending = results.filter((r) => (r.status === "diff" || r.status === "new") && !approved.includes(r.id)).map((r) => r.id);
  const text = [
    `[ui-diff 승인] ${id} 는 의도한 차이입니다.`,
    `출력 폴더: ${abs}`,
    `이 폴더에서 승인한 시나리오: ${approved.join(", ")}`,
    pending.length ? `아직 승인하지 않은 다름·신규: ${pending.join(", ")}` : "이 폴더의 다름·신규는 모두 승인했습니다.",
    `다음 ui-diff 실행에서 승인한 시나리오는 UIDIFF_BASELINE=${abs} 로 비교합니다.`,
  ].join("\n");
  await paseo.agents
    .ref(agentId)
    .send(text, { activeTurnBehavior: "queue" })
    .catch(async (error: unknown) => {
      // 그 사이 다른 승인이 들어왔을 수 있어 통째로 되돌리지 않고 이번에 넣은 id 만 뺀다.
      if (added) await inQueue(abs, async () => writeFile(file, JSON.stringify((await readApproved(abs)).filter((x) => x !== id)))).catch(() => {});
      throw error;
    });
  return { approved };
}

export async function readUiDiffImage({ dir, file }: { dir: string; file: string }) {
  // 결과 폴더 안의 png 만 읽는다.
  if (basename(file) !== file || !file.endsWith(".png")) throw new Error(`읽을 수 없는 파일: ${file}`);
  return { data: (await readFile(join(resultDir(dir), file))).toString("base64") };
}

/** ui-diff 스크립트의 리포트 템플릿. 카드·탭이 같은 페이지 하나를 쓰도록 결과 폴더에 저장된 HTML 이 아니라 지금 템플릿으로 다시 그린다. */
const TEMPLATE = join(homedir(), ".claude", "scripts", "ui-diff", "report-html.mjs");
type Template = { renderHtml(results: unknown[], meta: string, opts: { embed: boolean; dir: string }): string; readData(html: string): { meta: string; results: unknown[] } };

/**
 * 결과 폴더의 report.html 을 Paseo 격리 프레임용(embed)으로 다시 그린다. 데이터는 report.html 에 실린 것(results.json 에 없는 참고 메모까지)을 쓴다.
 * png 는 싣지 않고 프레임이 보이는 것만 메시지로 요청한다(client/ui-diff.tsx 의 Report).
 */
export async function readUiDiffReport({ dir }: { dir: string }) {
  const abs = resultDir(dir);
  if (!existsSync(join(abs, "report.html"))) throw new Error(`report.html 이 없습니다: ${abs}`);
  // 템플릿을 고치면 플러그인을 다시 띄우지 않아도 반영되게 파일 시각으로 다시 읽는다.
  const t = (await import(`${pathToFileURL(TEMPLATE).href}?v=${(await stat(TEMPLATE)).mtimeMs}`)) as Template;
  const { meta, results } = t.readData(await readFile(join(abs, "report.html"), "utf8"));
  return { html: t.renderHtml(results, meta, { embed: true, dir: abs }) };
}

const RUNS = join(homedir(), ".cache", "ui-diff", "runs.jsonl");

/** Paseo 세션 id → 제목·상위 세션 id·작업 폴더. 닫히거나 보관된 세션도 앱 상태에 없을 수 있어 데몬 저장소에서 읽는다. */
function sessionInfo() {
  const titles = new Map<string, string>();
  const parents = new Map<string, string>();
  const cwds = new Map<string, string>();
  for (const agent of allAgentRecords()) {
    if (agent.title) titles.set(agent.id, agent.title);
    const parent = agent.labels?.["paseo.parent-agent-id"];
    if (parent) parents.set(agent.id, parent);
    if (agent.cwd) cwds.set(agent.id, agent.cwd);
  }
  return { titles, parents, cwds };
}

/** 폴더의 원본 레포 경로(워크트리면 원래 레포). 레포가 아니거나 지워졌으면 null. */
async function repoRoot(cwd: string) {
  const out = await run("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"]).catch(() => null);
  return out ? dirname(out.stdout.trim()) : null;
}

/** 상위 세션 id 들(가까운 것부터). 고리가 있어도 멈춘다. */
function ancestorsOf(id: string | null, parents: Map<string, string>) {
  const out: string[] = [];
  for (let p = id ? parents.get(id) : undefined; p && !out.includes(p); p = parents.get(p)) out.push(p);
  return out;
}

export async function listUiDiffRuns() {
  const lines = existsSync(RUNS) ? (await readFile(RUNS, "utf8")).split("\n").filter(Boolean) : [];
  const { titles, parents, cwds } = sessionInfo();
  // 레포 밖(/tmp 등)에서 돌려 프로젝트가 비어 있으면 실행한 세션(없으면 상위 세션)의 작업 폴더로 채운다.
  const roots = new Map<string, Promise<string | null>>();
  const rootOf = (cwd: string) => roots.get(cwd) ?? roots.set(cwd, repoRoot(cwd)).get(cwd)!;
  const projectOf = async (ids: string[]) => {
    for (const id of ids) {
      const cwd = cwds.get(id);
      const root = cwd ? await rootOf(cwd) : null;
      if (root) return root;
    }
    return null;
  };
  const seen = new Set<string>();
  const runs = [];
  // 같은 폴더를 다시 쓰면 마지막 실행만 남긴다.
  for (const line of lines.reverse()) {
    let run: { dir: string; at: string; meta?: string; diff: number; error: number; same: number; new?: number; agent?: string | null; project?: string | null; branch?: string | null };
    try {
      run = JSON.parse(line);
    } catch {
      continue; // 쓰는 도중의 잘린 줄
    }
    if (seen.has(run.dir) || !existsSync(join(run.dir, "results.json"))) continue;
    seen.add(run.dir);
    const ancestors = ancestorsOf(run.agent ?? null, parents);
    const project = run.project ?? (run.agent ? await projectOf([run.agent, ...ancestors]) : null);
    runs.push({ ...run, meta: run.meta ?? "", new: run.new ?? 0, agent: run.agent ?? null, title: (run.agent && titles.get(run.agent)) || null, ancestors, project, branch: run.branch ?? null });
  }
  return { runs };
}
