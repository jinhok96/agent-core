import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const ROLES = ["main", "small", "review"];
/** core 와 프로필이 같은 모양으로 두는 폴더. */
const FILE_DIRS = ["agents", "skills", "scripts"];

export function readProfile(dir) {
  const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8"));
  if (!profile.name) throw new Error("profile.json 에 name 이 없습니다");
  if (!profile.core) throw new Error("profile.json 에 core(커밋 또는 태그)가 없습니다");
  for (const role of ROLES) if (!profile.models?.[role]) throw new Error(`profile.json 의 models.${role} 이 없습니다`);
  return { overrides: [], provider: "claude", ...profile, dir };
}

/** 프로필이 고정한 버전의 core 를 임시 폴더에 푼다. 작업 트리의 미완성 변경은 섞이지 않는다. */
export function checkoutCore(repo, ref) {
  const dir = mkdtempSync(join(tmpdir(), "agent-core-"));
  try {
    const tar = execFileSync("git", ["-C", repo, "archive", ref], { maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "pipe"] });
    execFileSync("tar", ["-x", "-C", dir], { input: tar });
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`core 버전 ${ref} 을 풀지 못했습니다: ${String(error.stderr ?? error.message).trim()}`);
  }
  return dir;
}

export function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && e.name !== ".gitkeep" && e.name !== ".DS_Store")
    .map((e) => relative(dir, join(e.parentPath, e.name)))
    .sort();
}

function layer(root, source) {
  const files = new Map();
  for (const top of FILE_DIRS)
    for (const path of walk(join(root, top))) {
      const from = join(root, top, path);
      files.set(`${top}/${path}`, { source, content: readFileSync(from), mode: statSync(from).mode & 0o111 ? 0o755 : 0o644 });
    }
  return files;
}

/** 객체는 합치고, 배열은 겹치지 않게 이어 붙이고, null 은 지운다. */
export function mergeSettings(base, over) {
  if (Array.isArray(base) && Array.isArray(over)) {
    const seen = new Set(base.map((v) => JSON.stringify(v)));
    return [...base, ...over.filter((v) => !seen.has(JSON.stringify(v)))];
  }
  const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  if (!isObject(base) || !isObject(over)) return over;
  const out = { ...base };
  for (const [key, value] of Object.entries(over)) {
    if (value === null) delete out[key];
    else out[key] = key in base ? mergeSettings(base[key], value) : value;
  }
  return out;
}

export function readSettings(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

/** core 와 프로필을 서비스와 무관한 한 벌로 합친다. 변환은 adapters/<provider> 가 한다. */
export function compose(coreDir, profile) {
  const files = layer(join(coreDir, "agent"), "core");
  for (const [path, file] of layer(profile.dir, profile.name)) {
    if (files.has(path) && !profile.overrides.includes(path))
      throw new Error(`${path} 가 core 에도 있습니다. 일부러 바꾸는 것이면 profile.json 의 overrides 에 적습니다`);
    files.set(path, file);
  }
  const instructions = [join(coreDir, "agent/instructions"), join(profile.dir, "instructions")]
    .flatMap((dir) => walk(dir).filter((p) => p.endsWith(".md")).map((p) => readFileSync(join(dir, p), "utf8").trim()));
  return { files, instructions, models: profile.models };
}
