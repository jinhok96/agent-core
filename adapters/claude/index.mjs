import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { ROLES, mergeSettings, readFiles, readSettings } from "../../lib/profile.mjs";

export const defaultTarget = ".claude";
const ROLE = new RegExp(`^model: *(${ROLES.join("|")}) *$`, "m");

/** 공통 한 벌을 Claude Code 가 읽는 파일로 바꾼다. */
export function render({ files, instructions, models, hooks }, { coreDir, profileDir }) {
  const out = new Map();
  if (instructions.length) out.set("CLAUDE.md", { content: Buffer.from(`${instructions.join("\n\n")}\n`), mode: 0o644 });
  for (const [path, file] of files) {
    // 에이전트의 model 칸은 역할 이름(ROLES)이다. 실제 모델은 프로필이 정한다.
    const content = path.startsWith("agents/")
      ? Buffer.from(file.content.toString().replace(ROLE, (_, role) => `model: ${models[role]}`))
      : file.content;
    out.set(path, { content, mode: file.mode });
  }
  // 훅 바이너리를 만드는 소스는 레포와 같은 배치로 둔다. build 가 여기서 빌드한다.
  for (const name of ["Cargo.toml", "Cargo.lock"]) out.set(`hooks/src/${name}`, { content: readFileSync(join(coreDir, name)), mode: 0o644 });
  for (const dir of ["agent/hooks", "adapters/claude/hooks"])
    for (const [path, file] of readFiles(join(coreDir, dir), "core")) out.set(`hooks/src/${dir}/${path}`, file);
  for (const [path, file] of readFiles(join(coreDir, "adapters/claude/hooks/shell"), "core")) out.set(`hooks/${path}`, file);
  out.set("hooks/config.json", { content: Buffer.from(`${JSON.stringify(hooks, null, 2)}\n`), mode: 0o644 });
  const settings = mergeSettings(
    { ...readSettings(join(coreDir, "adapters/claude/settings.json")), model: models.main },
    readSettings(join(profileDir, "providers/claude/settings.json")),
  );
  out.set("settings.json", { content: Buffer.from(`${JSON.stringify(settings, null, 2)}\n`), mode: 0o644, shared: true });
  return out;
}

/** 설치한 뒤 부른다. changed 는 지난 빌드 뒤 바뀐 파일. 도는 훅이 반쯤 쓰인 바이너리를 실행하지 않게 mv 로 바꾼다. */
export function build(target, changed) {
  const bin = join(target, "hooks/bin/claude-hooks");
  if (!existsSync(bin) || changed.some((path) => path.startsWith("hooks/src/"))) {
    const out = process.env.CARGO_TARGET_DIR ?? join(target, "hooks/target");
    const env = { ...process.env, CARGO_TARGET_DIR: out, PATH: [process.env.PATH, join(homedir(), ".cargo/bin")].join(delimiter) };
    try {
      execFileSync("cargo", ["build", "--release", "--locked", "--quiet", "--manifest-path", join(target, "hooks/src/Cargo.toml")], { env, stdio: ["ignore", "inherit", "inherit"] });
    } catch (error) {
      throw new Error(error.code === "ENOENT" ? "훅을 빌드할 Rust 가 없습니다. https://rustup.rs 로 설치한 뒤 apply 를 다시 돌립니다" : "훅 빌드가 실패했습니다");
    }
    mkdirSync(dirname(bin), { recursive: true });
    copyFileSync(join(out, "release/claude-hooks"), `${bin}.tmp`);
    renameSync(`${bin}.tmp`, bin);
  }
  try {
    execFileSync(bin, ["check-config"], { env: { ...process.env, HOME: dirname(target) }, stdio: ["ignore", "inherit", "inherit"] });
  } catch {
    throw new Error("profile.json 의 hooks 를 읽지 못했습니다");
  }
}
