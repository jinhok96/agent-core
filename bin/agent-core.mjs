#!/usr/bin/env node
import { readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { checkCommit, checkPush, pushRanges, readConfig } from "../lib/accounts.mjs";
import { install, plan, readManifest, writeManifest } from "../lib/install.mjs";
import { lintCommits, lintTree, rules } from "../lib/lint.mjs";
import { buildPlugin, composePlugins } from "../lib/paseo.mjs";
import { checkoutCore, compose, mergeSettings, readFiles, readProfile } from "../lib/profile.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** 서비스와 무관하게 이 기기에 설치하는 것(플러그인, gh 래퍼)의 자리. */
const SHARE = ".local/share/agent-core";
const USAGE = `agent-core plan  --profile <폴더> [--home <폴더>] [--dev]   달라질 파일만 보기
agent-core apply --profile <폴더> [--home <폴더>] [--dev]   core 와 프로필을 합쳐 설치
agent-core lint  [--public]                                  커밋할 내용의 오염 검사
agent-core lint-push <remote>                                푸시할 커밋의 오염 검사(pre-push 훅의 stdin)
agent-core account-commit                                    커밋할 작성자·커미터가 레포 소유자의 계정인지 검사
agent-core account-push <remote> <주소>                      푸시할 커밋의 계정 검사(pre-push 훅의 stdin)

--home 은 홈 폴더 대신 설치할 곳입니다(시험용). 기기 설정도 그 폴더에서 읽습니다.
--dev 는 프로필이 고정한 버전 대신 core 작업 트리를 씁니다. --public 은 프로필 금지어 없이 공통 규칙만 봅니다.`;

function report(name, found) {
  if (!found.length) return console.log(`${name} 통과`);
  console.error(`${name}에서 ${found.length}건이 걸렸습니다:\n  ${found.slice(0, 50).join("\n  ")}`);
  process.exitCode = 1;
}

/** 바뀐 플러그인의 build 를 돌린다. 실패하면 기록에 남아 다음 apply 가 다시 돌린다. */
function buildChanged(target, changes, files) {
  const manifest = readManifest(target);
  const pending = new Set([...(manifest.pendingBuilds ?? []), ...[...changes.write, ...changes.remove].map((path) => /^paseo\/([^/]+)\//.exec(path)?.[1])]);
  const ids = [...pending].filter((id) => files.has(`paseo/${id}/paseo-plugin.json`));
  writeManifest(target, { ...manifest, pendingBuilds: ids });
  for (const id of ids) buildPlugin(join(target, "paseo", id));
  writeManifest(target, { ...manifest, pendingBuilds: [] });
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { profile: { type: "string" }, home: { type: "string" }, dev: { type: "boolean" }, public: { type: "boolean" } },
  });
  const [command, remote, url] = positionals;
  if (command === "lint") return report("오염 검사", lintTree(REPO, rules({ publicOnly: values.public })));
  if (command === "lint-push" && remote) {
    const ruleset = rules({ publicOnly: false });
    return report("오염 검사", pushRanges(readFileSync(0, "utf8"), remote).flatMap((range) => lintCommits(REPO, range, ruleset)));
  }
  if (command === "account-commit") return report("계정 검사", checkCommit());
  if (command === "account-push" && url) return report("계정 검사", checkPush(readFileSync(0, "utf8"), remote, url));
  if ((command !== "plan" && command !== "apply") || !values.profile) {
    console.log(USAGE);
    process.exitCode = 2;
    return;
  }
  const home = resolve(values.home ?? homedir());
  const profile = readProfile(resolve(values.profile));
  const coreDir = values.dev ? REPO : checkoutCore(REPO, profile.core);
  try {
    const adapter = await import(pathToFileURL(join(coreDir, "adapters", profile.provider, "index.mjs")));
    const share = new Map([...composePlugins(coreDir, profile, mergeSettings(profile.paseo ?? {}, readConfig(home).paseo ?? {}))].map(([path, file]) => [`paseo/${path}`, file]));
    // 래퍼는 고정한 core 버전이 아니라 지금 도는 이 도구의 것이라, 옛 버전을 고정한 프로필에서도 깔린다.
    for (const path of ["bin/gh", "lib/gh.mjs", "lib/accounts.mjs"]) share.set(path, readFiles(join(REPO, dirname(path)), "core").get(path.split("/")[1]));
    const targets = [
      [join(home, adapter.defaultTarget), adapter.render(compose(coreDir, profile), { coreDir, profileDir: profile.dir })],
      [join(home, SHARE), share],
    ];
    const plans =
      command === "plan"
        ? targets.map(([target, files]) => plan(target, files))
        : install(targets, { profile: profile.name, core: values.dev ? "dev" : profile.core });
    for (const [i, changes] of plans.entries()) {
      const [target] = targets[i];
      for (const [label, paths] of [["쓰기", changes.write], ["지우기", changes.remove], ["막힘", changes.blocked]])
        for (const path of paths) console.log(`${label}  ${join(target, path)}`);
      console.log(`${target}: 쓰기 ${changes.write.length}, 지우기 ${changes.remove.length}, 그대로 ${changes.same.length}, 막힘 ${changes.blocked.length}`);
    }
    if (command === "apply") buildChanged(targets[1][0], plans[1], share);
  } finally {
    if (!values.dev) rmSync(coreDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
