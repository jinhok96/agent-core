#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkCommit, checkPush, pushed } from "../lib/accounts.mjs";
import { backup, restore } from "../lib/backup.mjs";
import { bootstrap } from "../lib/bootstrap.mjs";
import { MANIFEST, install, markBuilt, plan, readManifest } from "../lib/install.mjs";
import { lintCommits, lintTags, lintTree, rules } from "../lib/lint.mjs";
import { buildPlugin } from "../lib/paseo.mjs";
import { pin } from "../lib/pin.mjs";
import { WINDOWS, copyQuote } from "../lib/platform.mjs";
import { checkoutCore, readProfile } from "../lib/profile.mjs";
import { commitApproved, review } from "../lib/promote.mjs";
import { buildTargets, loadAdapter } from "../lib/targets.mjs";
import { TOOLS, buildTools } from "../lib/windows.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** 사용자가 복사해 쓰는 명령. */
const SELF = `node ${copyQuote(join(REPO, "bin/agent-core.mjs"))}`;
const USAGE = `agent-core bootstrap --profile <폴더 | 소유자/레포> [--login <계정>]   새 컴퓨터 준비: 프로필 받기, 계정 분리, 설치, 플러그인 등록
agent-core plan    --profile <폴더>                    달라질 파일만 보기
agent-core apply   --profile <폴더> [--backup <폴더>]  core 와 프로필을 합쳐 설치
agent-core restore <폴더>                              apply --backup 이 남긴 모습으로 되돌리기
agent-core promote --profile <폴더> [--service] [<프로필 안의 경로>...]
                                                       프로필의 파일을 core 로 옮겨(경로가 없으면 스테이징한 것을) 검사하고 승인받을 내용 보기
agent-core promote --approve <값> --message <제목>     사용자가 승인한 내용을 커밋
agent-core pin     --profile <폴더> [<커밋·태그>]      프로필이 쓰는 core 버전 올리기(없으면 origin/main)
agent-core lint  [--public]                            커밋할 내용의 오염 검사
agent-core lint-push <주소>                            푸시할 커밋의 오염 검사(pre-push 훅의 stdin)
agent-core account-commit                              커밋할 작성자·커미터가 레포 소유자의 계정인지 검사
agent-core account-push <주소>                         푸시할 커밋의 계정 검사(pre-push 훅의 stdin)

--home <폴더> 는 홈 폴더 대신 설치할 곳입니다(시험용). 기기 설정도 그 폴더에서 읽습니다.
--dev 는 프로필이 고정한 버전 대신 core 작업 트리를 씁니다. --public 은 프로필 금지어 없이 공통 규칙만 봅니다.
--backup 은 바뀔 파일의 사본을 남기고, 직접 고쳤거나 원래 있던 파일도 덮습니다. --service 는 그 LLM 서비스에만 뜻이 있는 것(adapters/)으로 올립니다.`;

function report(name, found) {
  if (!found.length) return console.log(`${name} 통과`);
  console.error(`${name}에서 ${found.length}건이 걸렸습니다:\n  ${found.slice(0, 50).join("\n  ")}`);
  process.exitCode = 1;
}

/** 바뀐 것을 빌드한다. 설치나 빌드가 도중에 멈추면 기록에 남아 다음 apply 가 다시 돌린다. */
async function buildChanged(target, build) {
  await build(target, readManifest(target).unbuilt ?? []);
  markBuilt(target);
}

/** 바뀐 플러그인의 build 를 돌린다. */
const buildPlugins = (files) => async (target, changed) => {
  const ids = new Set(changed.map((path) => /^paseo\/([^/]+)\//.exec(path)?.[1]));
  for (const id of ids) if (files.has(`paseo/${id}/paseo-plugin.json`)) await buildPlugin(join(target, "paseo", id));
};

const OPTIONS = {
  profile: { type: "string" }, home: { type: "string" }, dev: { type: "boolean" }, public: { type: "boolean" }, backup: { type: "string" },
  login: { type: "string" }, service: { type: "boolean" }, approve: { type: "string" }, message: { type: "string" },
};

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: OPTIONS });
  const [command, ...rest] = positionals;
  const [url] = rest;
  const home = resolve(values.home ?? homedir());
  if (command === "lint") return report("오염 검사", lintTree(REPO, rules({ publicOnly: values.public })));
  if (command === "lint-push" && url) {
    const ruleset = rules({ publicOnly: false });
    const { range, tags } = pushed(readFileSync(0, "utf8"), url);
    return report("오염 검사", range ? [...lintCommits(REPO, range, ruleset), ...lintTags(tags, ruleset)] : []);
  }
  if (command === "account-commit") return report("계정 검사", checkCommit());
  if (command === "account-push" && url) return report("계정 검사", checkPush(readFileSync(0, "utf8"), url));
  if (command === "restore" && url) {
    const entries = restore(resolve(url));
    for (const { target, saved } of entries) console.log(`${target}: ${saved.length}개를 되돌렸습니다`);
    if (entries.some(({ saved }) => saved.includes(MANIFEST))) console.log("프로필을 그때 버전으로 돌린 뒤 apply 를 한 번 돌려 훅과 플러그인을 다시 빌드합니다");
    return console.log(`되돌리기 직전 모습은 ${join(resolve(url), "after")} 에 있습니다`);
  }
  if (command === "promote" && values.approve) {
    console.log(`${commitApproved({ repo: REPO, tree: values.approve, message: values.message })} 로 커밋했습니다. 푸시해 PR 을 열고, 머지된 뒤 프로필에서 pin 을 돌리면 옮긴 파일이 프로필에서 빠집니다`);
    return;
  }
  if (command === "bootstrap" && values.profile) {
    const applyArgs = [...(values.dev ? ["--dev"] : []), ...(values.backup ? ["--backup", resolve(values.backup)] : [])];
    return bootstrap({ repo: REPO, home, isolated: values.home !== undefined, target: values.profile, login: values.login, applyArgs });
  }
  if (command === "promote" && values.profile) return showReview(readProfile(resolve(values.profile)), rest, values.service);
  if (command === "pin" && values.profile) return showPin(resolve(values.profile), url, home);
  if ((command !== "plan" && command !== "apply") || !values.profile) {
    console.log(USAGE);
    process.exitCode = 2;
    return;
  }
  const profile = readProfile(resolve(values.profile));
  const coreDir = values.dev ? REPO : checkoutCore(REPO, profile.core);
  try {
    const { adapter, targets } = await buildTargets({ repo: REPO, coreDir, profile, home });
    const [[main], [shared, files]] = targets;
    const kept = values.backup && { id: randomUUID(), dir: resolve(values.backup) };
    const save = kept && (() => backup(targets, kept, [...adapter.built, ...(WINDOWS ? TOOLS : [])]));
    const plans =
      command === "plan"
        ? targets.map(([target, list]) => plan(target, list))
        : install(targets, { profile: profile.name, core: values.dev ? "dev" : profile.core, backup: kept }, save);
    for (const [i, changes] of plans.entries()) {
      const [target] = targets[i];
      for (const [label, paths] of [["쓰기", changes.write], ["지우기", changes.remove], ["막힘", changes.blocked]])
        for (const path of paths) console.log(`${label}  ${join(target, path)}`);
      console.log(`${target}: 쓰기 ${changes.write.length}, 지우기 ${changes.remove.length}, 그대로 ${changes.same.length}, 막힘 ${changes.blocked.length}`);
    }
    if (command === "apply") {
      // 훅이 먼저다. 플러그인 빌드가 실패해도 막는 훅은 돌아야 한다.
      if (adapter.build) await buildChanged(main, adapter.build);
      if (WINDOWS) buildTools(shared, readManifest(shared).unbuilt ?? []);
      await buildChanged(shared, buildPlugins(files));
      if (save) console.log(`되돌리기: ${SELF} restore ${copyQuote(kept.dir)}`);
    }
  } finally {
    if (!values.dev) rmSync(coreDir, { recursive: true, force: true });
  }
}

/** 사용자가 승인할지 정하는 데 필요한 것을 보인다. */
async function showReview(profile, paths, service) {
  const { askSmall } = await loadAdapter(REPO, profile.provider);
  const { tree, findings, failure, stat, author, url } = review({ repo: REPO, profile, paths, service, ask: (...args) => askSmall(profile.models.small, ...args) });
  console.log(`${stat}\n\n올릴 곳: ${url}\n작성자: ${author}\n금지어 검사: 통과`);
  if (!findings) console.log(`의미 검사: 하지 못했습니다(${failure}). 내용을 직접 읽고 정합니다`);
  else if (!findings.length) console.log("의미 검사: 의심되는 곳 없음(보조 검사라 내용을 직접 읽고 정합니다)");
  else console.log(`의미 검사: 의심되는 곳 ${findings.length}건\n${findings.map((f) => `  ${f.file}: 「${f.quote}」 ${f.reason}`).join("\n")}`);
  console.log(`\n아직 커밋하지 않았습니다. 에이전트는 위 내용을 사용자에게 보이고 승인을 받은 뒤에만 아래를 돌립니다.\n  내용 보기: git -C ${copyQuote(REPO)} diff --cached\n  승인: ${SELF} promote --approve ${tree} --message "<제목>"`);
}

async function showPin(dir, ref, home) {
  const { was, sha, drop, log, merged } = await pin({ repo: REPO, dir, ref, home });
  console.log(`core: ${was.slice(0, 12)} 에서 ${sha.slice(0, 12)} 로(커밋 ${log.length}개)`);
  for (const line of log) console.log(`  ${line}`);
  if (drop.length) console.log(`core 로 올라가 프로필에서 지운 파일:\n  ${drop.join("\n  ")}`);
  if (!merged) console.log("주의: 아직 core 의 main 에 없는 커밋입니다. main 에 머지된 뒤 프로필을 머지합니다");
  console.log("프로필을 커밋한 뒤 plan 으로 달라질 것을 보고 apply 합니다");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
