import { resolve } from "node:path";
import type { PaseoApi } from "./paseo-api";
import { prUrlsOf } from "../shared/contracts";
import { cli, HOME } from "./exec";
import { listAllAgents } from "./list-all";
import type { TurnItem } from "./turn-rows";

/*
 * 세션이 연 PR 을 `pr` 라벨에 자동으로 붙인다.
 * pr-open 스킬은 PR 을 열면 라벨을 달지만, 스킬 없이 `gh pr create` 를 바로 쓰면 라벨이 빠진다.
 * 턴이 끝날 때 그 턴의 쉘 기록에서 `gh pr create` 가 출력한 PR 주소를 찾아 라벨 뒤에 공백으로 붙인다.
 * 다른 PR 을 `gh pr view` 등으로 본 것은 붙이지 않는다. 플러그인 API 에 라벨 변경이 없어 paseo CLI 를 쓴다.
 */
const PASEO = process.env.PASEO_CLI ?? `${HOME}/.local/bin/paseo`;
/** 명령 자리(줄 처음, `;`·`&`·`|`·`(`·`then`·`else`·`do` 뒤)에서 부른 `gh pr create` 만. 문자열 안에 적힌 것(검색 스크립트 등)은 빼려고. */
export const PR_CREATE = /(^|[;&|(]|\b(?:then|else|do)\b)\s*gh\s+pr\s+create\b/m;
/**
 * `gh pr create` 는 만든 PR 주소를 한 줄로 따로 찍는다. 다른 출력 안에 섞인 주소는 빼려고 줄 전체가 주소인 것만 본다.
 * 그런 줄이 없으면(`--json`·`gh pr view` 로 이어 찍은 것) 출력에 나온 PR 이 하나뿐일 때만 그것으로 본다.
 */
const ANY_PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;
const PR_URL = /^\s*(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)\s*$/gm;

/** 턴이 끝날 때 찾으므로, 이보다 오래된 PR 은 이번에 연 것이 아니다. */
const JUST_NOW_MS = 6 * 3600_000;

/** 출력에 주소가 없으면(`| tail -1` 로 잘린 것 등) 그 브랜치의 PR 을 찾는다. 폴더는 명령에서 마지막으로 옮겨 간 곳, 없으면 세션 폴더다. */
async function branchPr(command: string, cwd: string): Promise<string[]> {
  const before = command.slice(0, command.search(PR_CREATE) + 1);
  const moved = [...before.matchAll(/(?:^|[;&|(\n])\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|)]+))/g)].at(-1);
  const to = (moved?.[1] ?? moved?.[2] ?? moved?.[3] ?? ".").replace(/^~(?=\/|$)|^\$HOME\b/, HOME);
  if (to.includes("$")) return [];
  const dir = resolve(cwd, to);
  const head = /\s(?:--head|-H)[\s=]+["']?([\w./-]+)/.exec(command)?.[1] ?? (await cli("git", ["-C", dir, "branch", "--show-current"])).trim();
  if (!head) return [];
  const found = JSON.parse(await cli("gh", ["pr", "list", "--head", head, "--state", "all", "--limit", "1", "--json", "url,createdAt"], { cwd: dir })) as { url: string; createdAt: string }[];
  return found.filter((pr) => Date.now() - Date.parse(pr.createdAt) < JUST_NOW_MS).map((pr) => pr.url);
}

async function createdPrUrls(items: TurnItem[], cwd: string) {
  const urls: string[] = [];
  for (const item of items) {
    if (item.type !== "tool_call" || item.detail?.type !== "shell") continue;
    if (!PR_CREATE.test(item.detail.command ?? "")) continue;
    const output = item.detail.output ?? "";
    const lines = [...output.matchAll(PR_URL)].map((m) => m[1]);
    const any = [...new Set(output.match(ANY_PR_URL) ?? [])];
    if (any.length > 0) urls.push(...(lines.length ? lines : any.length === 1 ? any : []));
    else urls.push(...(await branchPr(item.detail.command ?? "", cwd).catch(() => [])));
  }
  return urls;
}

/** 여러 줄 스크립트에 글로 적힌 `gh pr create` 와 지어낸 주소를 거른다. GitHub 이 없다고 답한 것만 빼고, 못 물었으면 둔다. */
const exists = (url: string) => cli("gh", ["pr", "view", url, "--json", "number"]).then(() => true, (error) => !/Could not resolve/i.test(String(error?.message ?? error)));

/** items 는 끝난 턴의 기록(turnItems). */
export async function linkCreatedPrs(paseo: PaseoApi, agentId: string, items: TurnItem[]): Promise<boolean> {
  if (!items.some((item) => item.detail?.type === "shell" && PR_CREATE.test(item.detail.command ?? ""))) return false;
  const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
  const labels = agent?.labels ?? {};
  // 사용자가 목록에서 뺀 PR 은 다시 붙이지 않는다.
  const off = prUrlsOf(labels["pr-off"]);
  const created = (await createdPrUrls(items, agent?.cwd ?? HOME)).filter((url) => !off.includes(url));
  const current = prUrlsOf(labels.pr);
  const fresh = [...new Set(created)].filter((url) => !current.includes(url));
  const real = await Promise.all(fresh.map(exists));
  const next = [...current, ...fresh.filter((_, i) => real[i])];
  if (next.length === current.length) return false;
  await setPrLabel(agentId, next);
  console.log(`[dispatch-board] PR 라벨 연결: ${agentId} ${next.slice(current.length).join(" ")}`);
  return true;
}

/** 세션 `pr` 라벨을 주어진 PR 들로 바꾼다(공백으로 잇는다). */
export function setPrLabel(agentId: string, urls: string[]) {
  return cli(PASEO, ["agent", "update", agentId, "--label", `pr=${urls.join(" ")}`]);
}

/** 사용자가 PR 을 세션 목록에서 뺀다. 같은 워크스페이스의 세션에 걸린 것도 함께 뺀다(상단바는 워크스페이스에 하나라서). */
export async function unlinkPr(paseo: PaseoApi, { agentId, url }: { agentId: string; url: string }) {
  const agents = (await listAllAgents(paseo)).entries.map((e) => e.agent);
  const workspaceId = agents.find((a) => a.id === agentId)?.workspaceId;
  const held = agents.filter((a) => !a.archivedAt && (a.id === agentId || (workspaceId && a.workspaceId === workspaceId)) && prUrlsOf(a.labels?.pr).includes(url));
  for (const a of held) {
    const off = [...new Set([...prUrlsOf(a.labels?.["pr-off"]), url])];
    await cli(PASEO, ["agent", "update", a.id, "--label", `pr=${prUrlsOf(a.labels?.pr).filter((u) => u !== url).join(" ")}`, "--label", `pr-off=${off.join(" ")}`]);
  }
  console.log(`[dispatch-board] PR 연결 풀기: ${held.map((a) => a.id).join(" ")} ${url}`);
  return { ok: held.length > 0 };
}
