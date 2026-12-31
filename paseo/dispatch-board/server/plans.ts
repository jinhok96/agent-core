import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { type Plan, type PlanRow } from "../shared/contracts";
import { cli, fileStamp } from "./exec";
import { dataFile } from "./paths";

export const planDir = () => dataFile("plans", "~/.claude/dispatch");

/** 표 머리 이름 → PlanRow 키. 열 순서가 달라도 이름으로 찾는다. */
const COLUMNS: Record<string, keyof Omit<PlanRow, "prUrl">> = {
  ID: "id",
  제목: "title",
  "담당 파일·폴더": "files",
  의존: "deps",
  "모델·effort": "model",
  세션: "session",
  PR: "pr",
  head: "head",
  상태: "status",
};

/** 표 한 줄을 칸으로 나눈다. 셀 안의 `\|` 는 칸 구분이 아니다. */
function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
}

function field(lines: string[], key: string): string {
  const line = lines.find((l) => l.startsWith(`${key}:`));
  return line ? line.slice(key.length + 1).trim() : "";
}

/** 「레포·base:」 줄. 값이 비어 있으면 바로 아래 「- app = `경로`」 목록 줄들을 이어 붙인다. */
function repoField(lines: string[]): string {
  const index = lines.findIndex((l) => l.startsWith("레포·base:"));
  if (index < 0) return "";
  const parts = [lines[index].slice("레포·base:".length).trim()];
  for (const line of lines.slice(index + 1)) {
    if (!line.startsWith("- ")) break;
    parts.push(line.slice(2).trim());
  }
  return parts.filter(Boolean).join(" / ");
}

function parseTable(lines: string[]): Omit<PlanRow, "prUrl">[] {
  const start = lines.findIndex((l) => /^\|\s*ID\s*\|/.test(l));
  if (start < 0) return [];
  const header = cells(lines[start]);
  const rows: Omit<PlanRow, "prUrl">[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.trim().startsWith("|")) break;
    const values = cells(line);
    if (values.every((v) => /^:?-+:?$/.test(v))) continue;
    const row = { id: "", title: "", files: "", deps: "", model: "", session: "", pr: "", head: "", status: "" };
    header.forEach((name, i) => {
      const key = COLUMNS[name];
      if (key) row[key] = values[i] ?? "";
    });
    if (row.id) rows.push(row);
  }
  return rows;
}

/** 레포마다 origin 주소. origin 이 없다고 답한 레포는 그때의 .git/config 상태를 남겨, 파일이 바뀌면 다시 묻는다. */
const remotes = new Map<string, { base: string } | { without: string }>();

/** 레포 경로의 origin 을 `https://github.com/<owner>/<repo>` 로 바꾼다. */
async function githubBase(repoPath: string): Promise<string | null> {
  const known = remotes.get(repoPath);
  if (known && "base" in known) return known.base;
  const config = await fileStamp(join(repoPath, ".git", "config")).catch(() => null);
  if (known && known.without === config) return null;
  try {
    const url = (await cli("git", ["-C", repoPath, "remote", "get-url", "origin"])).trim();
    const match = url.match(/github\.com[:/]([^/]+)\/(.+?)(\.git)?$/);
    if (!match) return null;
    const base = `https://github.com/${match[1]}/${match[2]}`;
    remotes.set(repoPath, { base });
    return base;
  } catch (error) {
    // 2 는 「그런 원격이 없음」. 경로가 아직 없거나 시간이 지난 실패는 기억하지 않는다.
    if (config && (error as { code?: unknown }).code === 2) remotes.set(repoPath, { without: config });
    return null;
  }
}

/** 계획 파일마다 마지막으로 해석한 결과와 그때의 파일 상태. */
const parsed = new Map<string, { stamp: string; plan: Plan }>();

/** 계획 파일 하나. 파일이 그대로면 다시 읽고 해석하지 않는다(파일마다 수십~수백 KB). */
async function readPlan(file: string): Promise<Plan> {
  const path = join(planDir(), file);
  const stamp = await fileStamp(path);
  const known = parsed.get(file);
  if (known?.stamp === stamp) return known.plan;
  const { plan, settled } = await parsePlan(file, path);
  if (settled) parsed.set(file, { stamp, plan });
  else parsed.delete(file);
  return plan;
}

/** settled: 레포의 origin 을 모두 알아냈다. 못 알아낸 것은 나중에 생길 수 있어 다음에 다시 해석한다. */
async function parsePlan(file: string, path: string): Promise<{ plan: Plan; settled: boolean }> {
  const [text, info] = await Promise.all([readFile(path, "utf8"), stat(path)]);
  const lines = text.split("\n");
  const repo = repoField(lines);
  const repoPaths = [...new Set(repo.match(/(?:[A-Za-z]:[\\/]|\/)Users[\\/][^\s`·]+/g) ?? [])];
  const single = repoPaths.length === 1 ? await githubBase(repoPaths[0]) : null;
  // 레포가 여럿이면 「app `/경로`」처럼 붙은 이름으로 고른다. 줄의 담당 칸은 「app `…`」처럼 그 이름으로 시작한다.
  const named = new Map<string, string | null>();
  for (const match of repo.matchAll(/([A-Za-z][\w-]*)\s+(?:=\s+)?`?((?:[A-Za-z]:[\\/]|\/)Users[\\/][^\s`·]+)/g)) {
    named.set(match[1], await githubBase(match[2]));
  }
  const rows = parseTable(lines).map((row) => {
    const url = row.pr.match(/https:\/\/github\.com\/\S+\/pull\/\d+/)?.[0];
    const number = row.pr.match(/#(\d+)/)?.[1];
    const label = row.files.match(/^([A-Za-z][\w-]*)\s/)?.[1];
    const base = single ?? (label ? (named.get(label) ?? null) : null);
    return { ...row, prUrl: url ?? (base && number ? `${base}/pull/${number}` : null) };
  });
  const plan = {
    name: file.replace(/\.md$/, ""),
    goal: field(lines, "목표"),
    repo,
    dispatchSession: field(lines, "분배 세션"),
    updatedAt: info.mtime.toISOString(),
    rows,
  };
  return { plan, settled: (repoPaths.length !== 1 || single !== null) && ![...named.values()].includes(null) };
}

/** 계획 <name> 표에서 ID 가 id 인 줄. 계획 파일이나 줄이 없으면 null. */
export async function findPlanRow(name: string, id: string) {
  try {
    return (await readPlan(`${name}.md`)).rows.find((row) => row.id === id) ?? null;
  } catch {
    return null;
  }
}

export async function listPlans(): Promise<{ plans: Plan[] }> {
  let files: string[] = [];
  try {
    files = (await readdir(planDir())).filter((f) => f.endsWith(".md"));
  } catch {
    return { plans: [] };
  }
  for (const file of parsed.keys()) if (!files.includes(file)) parsed.delete(file);
  // 읽는 사이 지워졌거나 읽을 수 없는 파일 하나 때문에 목록 전체가 비지 않게 건너뛴다.
  const plans = (await Promise.all(files.map((f) => readPlan(f).catch(() => null)))).filter((p): p is Plan => p !== null);
  plans.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { plans };
}
