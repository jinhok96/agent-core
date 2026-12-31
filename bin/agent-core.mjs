#!/usr/bin/env node
import { readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { install, plan } from "../lib/install.mjs";
import { lintCommits, lintTree, rules } from "../lib/lint.mjs";
import { checkoutCore, compose, readProfile } from "../lib/profile.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const USAGE = `agent-core plan  --profile <폴더> [--target <폴더>] [--dev]   달라질 파일만 보기
agent-core apply --profile <폴더> [--target <폴더>] [--dev]   core 와 프로필을 합쳐 설치
agent-core lint  [--public]                                    커밋할 내용의 오염 검사
agent-core lint-push                                           푸시할 커밋의 오염 검사(pre-push 훅의 stdin)

--dev 는 프로필이 고정한 버전 대신 core 작업 트리를 씁니다. --public 은 프로필 금지어 없이 공통 규칙만 봅니다.`;

function report(found) {
  if (!found.length) return console.log("오염 검사 통과");
  console.error(`core 에 넣을 수 없는 내용 ${found.length}건:\n  ${found.slice(0, 50).join("\n  ")}`);
  process.exitCode = 1;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { profile: { type: "string" }, target: { type: "string" }, dev: { type: "boolean" }, public: { type: "boolean" } },
  });
  const command = positionals[0];
  if (command === "lint") return report(lintTree(REPO, rules({ publicOnly: values.public })));
  if (command === "lint-push") {
    const ruleset = rules({ publicOnly: false });
    const zero = /^0+$/;
    return report(
      readFileSync(0, "utf8").split("\n").filter(Boolean).flatMap((line) => {
        const [, local, , remote] = line.split(" ");
        if (zero.test(local)) return [];
        return lintCommits(REPO, zero.test(remote) ? [local, "--not", "--remotes"] : [local, `^${remote}`], ruleset);
      }),
    );
  }
  if ((command !== "plan" && command !== "apply") || !values.profile) {
    console.log(USAGE);
    process.exitCode = 2;
    return;
  }
  const profile = readProfile(resolve(values.profile));
  const coreDir = values.dev ? REPO : checkoutCore(REPO, profile.core);
  try {
    const adapter = await import(pathToFileURL(join(coreDir, "adapters", profile.provider, "index.mjs")));
    const files = adapter.render(compose(coreDir, profile), { coreDir, profileDir: profile.dir });
    const target = resolve(values.target ?? join(homedir(), adapter.defaultTarget));
    const changes =
      command === "plan" ? plan(target, files) : install(target, files, { profile: profile.name, core: values.dev ? "dev" : profile.core });
    for (const [label, paths] of [["쓰기", changes.write], ["지우기", changes.remove], ["막힘", changes.blocked]])
      for (const path of paths) console.log(`${label}  ${path}`);
    console.log(`${target}: 쓰기 ${changes.write.length}, 지우기 ${changes.remove.length}, 그대로 ${changes.same.length}, 막힘 ${changes.blocked.length}`);
  } finally {
    if (!values.dev) rmSync(coreDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
