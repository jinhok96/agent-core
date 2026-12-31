// bootstrap·promote 테스트가 쓰는 임시 홈. gh·claude·paseo 는 가짜라 실제 계정·모델·데몬에 닿지 않는다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { realpath } from "../lib/platform.mjs";
import { FAKE_BIN, REPO, script } from "./fakes.mjs";

for (const key of Object.keys(process.env)) if (/^(GIT|GH)_|^(GITHUB_TOKEN|AGENT_CORE_CONFIG|PASEO_HOME|CARGO_TARGET_DIR)$/.test(key)) delete process.env[key];

export const ME = { owners: ["Octo"], login: "octo", name: "octo", email: "octo@example.org" };
export const read = (path) => readFileSync(path, "utf8");
export const json = (path) => JSON.parse(read(path));

/** 임시 홈에 core 사본(origin 은 로컬 bare 레포)과 프로필 레포를 둔다. */
export function setup(t) {
  const home = realpath(mkdtempSync(join(tmpdir(), "agent-core-setup-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, "fake-bin");
  mkdirSync(bin);
  const fake = (name, body) => script(join(bin, name), `#!/bin/sh\n${body}\n`);
  fake("gh", `for last; do :; done\n[ "$1 $2" = "auth token" ] && grep -qx "$last" "$HOME/logins" && echo "token-of-$last"`);
  fake("claude", `cat > "$HOME/claude.stdin"\n[ -f "$HOME/answer.json" ] && cat "$HOME/answer.json"`);
  fake("paseo", `[ -f "$HOME/plugins.json" ] || exit 1\necho "$*" >> "$HOME/paseo.log"\n[ "$2" = ls ] && cat "$HOME/plugins.json"\nexit 0`);
  // Windows 의 사용자 PATH 등록. 이 기기의 레지스트리를 건드리지 않고, 새 프로그램이 받을 [시스템, 사용자] PATH 를 답한다.
  fake("powershell", `echo "$AGENT_CORE_DIR" >> "$HOME/registered"\ncat "$HOME/paths.json"`);
  writeFileSync(join(home, "paths.json"), JSON.stringify(["", join(home, ".local/share/agent-core/bin")]));
  writeFileSync(join(home, "logins"), "octo\n");
  const env = { ...process.env, HOME: home, USERPROFILE: home, SHELL: "/bin/sh", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", PATH: [bin, ...FAKE_BIN, process.env.PATH].join(delimiter) };
  const sh = (command, args, cwd = home) => spawnSync(command, args, { cwd, encoding: "utf8", env });
  const git = (cwd, ...args) => {
    const result = sh("git", args, cwd);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const identity = ["-c", `user.name=${ME.name}`, "-c", `user.email=${ME.email}`];

  const core = join(home, "repos/agent-core");
  const files = git(REPO, "ls-files", "--cached", "--others", "--exclude-standard").split("\n").filter((path) => !path.startsWith("test/") && existsSync(join(REPO, path)));
  // 파일마다 부르는 cpSync 는 Windows 에서 몇 배 느리다.
  for (const dir of new Set(files.map(dirname))) mkdirSync(join(core, dir), { recursive: true });
  for (const path of files) copyFileSync(join(REPO, path), join(core, path));
  // 훅이 부르는 전체 테스트가 다시 이 테스트를 부르지 않게 한다.
  writeFileSync(join(core, "package.json"), JSON.stringify({ type: "module", scripts: { test: "true" } }));
  git(home, "init", "-q", "-b", "main", core);
  git(core, "add", "-A");
  git(core, ...identity, "commit", "-qm", "처음");
  const bare = join(home, "core.git");
  git(home, "clone", "-q", "--bare", core, bare);
  git(core, "remote", "add", "origin", bare);
  git(core, "remote", "set-url", "--push", "origin", "https://github.com/octo/agent-core.git");
  git(core, "fetch", "-q", "origin");

  const profile = join(home, "repos/my-profile");
  cpSync(join(REPO, "examples/profile"), profile, { recursive: true });
  const config = json(join(profile, "profile.json"));
  writeFileSync(join(profile, "profile.json"), JSON.stringify({ ...config, core: git(core, "rev-parse", "HEAD"), accounts: [ME] }, null, 2));
  writeFileSync(join(profile, "forbidden.txt"), "비밀회사\n");
  git(home, "init", "-q", "-b", "main", profile);
  git(profile, "remote", "add", "origin", "https://github.com/octo/my-profile.git");
  const run = (...args) => sh("node", [join(core, "bin/agent-core.mjs"), ...args]);
  const register = () => {
    mkdirSync(join(home, ".config/agent-core"), { recursive: true });
    writeFileSync(join(home, ".config/agent-core/config.json"), JSON.stringify({ profiles: [profile] }));
    for (const [key, value] of [["name", ME.name], ["email", ME.email]]) git(core, "config", `user.${key}`, value);
    git(core, "switch", "-qc", "work");
  };
  return { home, core, profile, bare, env, git, run, sh, register, identity };
}
