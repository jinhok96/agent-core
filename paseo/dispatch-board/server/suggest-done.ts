import type { PaseoApi } from "./paseo-api";
import { isRoutineLabels, prUrlsOf, SUGGEST_DONE_KEY, suggestsDone, turnWaitOf } from "../shared/contracts";
import { listAsks } from "./asks";
import { expandHome, isInside } from "./core/system";
import { cli } from "./exec";
import { loadProjects } from "./projects";
import { commitsOf } from "./story";

/*
 * PR 없이 기본 브랜치에 바로 푸시하는 세션은 「머지됨」이 없어 카드가 저절로 「완료」로 가지 않는다. 일이 끝난 것으로 보이면
 * 세션 metadata 에 적어 작성창 알약과 보드 카드에 「완료할까요?」를 띄운다(사용자 결정 2026-12-30: 자동으로 옮기지 않고 제안만).
 */

/** 기본 브랜치에서 이만큼 최근 커밋만 본다. */
const RECENT = 500;

/** 이 레포들에서 git log 로 고른 커밋의 제목. */
async function titles(dirs: string[], ...range: string[]) {
  const logs = await Promise.all(dirs.map((dir) => cli("git", ["-C", dir, "log", "--format=%s", ...range]).catch(() => "")));
  return new Set(logs.flatMap((log) => log.split("\n")));
}

/** 이 세션이 커밋했고, PR 이 없고, 원격 기본 브랜치에 안 들어간 커밋이 없고, 부탁이 모두 끝났고, 바깥 일을 기다리지 않으면 끝난 것으로 본다. */
async function looksDone(paseo: PaseoApi, agentId: string) {
  const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
  if (!agent || agent.archivedAt || isRoutineLabels(agent.labels) || prUrlsOf(agent.labels?.pr).length) return false;
  const wait = turnWaitOf(agent.metadata);
  if (wait.waiting || wait.pending || wait.stopped) return false;
  const { items } = await listAsks({ agentId });
  if (!items.length || items.some((item) => item.state !== "done" && item.state !== "drop")) return false;
  const commits = await commitsOf(agentId);
  if (!commits.length) return false;
  // 세션은 작업 폴더 말고 같은 프로젝트의 다른 레포에도 커밋한다.
  const cwd = expandHome(agent.cwd);
  const projects = (await loadProjects()).filter((p) => [p.main, ...p.subs].some((dir) => isInside(cwd, dir)));
  const dirs = [...new Set([cwd, ...projects.flatMap((p) => [p.main, ...p.subs])])];
  const [pushed, local] = await Promise.all([titles(dirs, `-${RECENT}`, "origin/HEAD"), titles(dirs, "HEAD", "--branches", "--not", "origin/HEAD")]);
  // 어디에도 없는 제목은 메시지를 고쳐 다시 커밋한 것이라 넘긴다.
  return commits.some((title) => pushed.has(title)) && !commits.some((title) => local.has(title) && !pushed.has(title));
}

/** 턴이 끝나 부탁 목록까지 판정한 뒤 제안을 켜거나 끈다. */
export async function suggestDone(paseo: PaseoApi, agent: { id: string; parentAgentId: string | null; background: boolean }) {
  if (agent.parentAgentId || agent.background) return;
  const on = await looksDone(paseo, agent.id);
  const handle = paseo.agents.ref(agent.id);
  if (suggestsDone((await handle.refresh())?.agent.metadata) !== on) await handle.setMetadata({ [SUGGEST_DONE_KEY]: on });
}
