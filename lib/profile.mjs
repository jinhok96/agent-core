import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WINDOWS, slash } from "./platform.mjs";

export const ROLES = ["main", "mid", "small", "review"];
/** core 와 프로필이 같은 모양으로 두는 폴더. */
const FILE_DIRS = ["agents", "skills", "scripts", "routines"];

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
    const tar = execFileSync("git", ["-C", repo, ...(WINDOWS ? ["-c", "core.autocrlf=false"] : []), "archive", ref], { maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "pipe"] });
    execFileSync("tar", ["-x", "-f", "-", "-C", slash(dir)], { input: tar });
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`core 버전 ${ref} 을 풀지 못했습니다: ${String(error.stderr ?? error.message).trim()}`);
  }
  return dir;
}

const SKIP = new Set([".gitkeep", ".DS_Store", "node_modules", "__pycache__"]);

export function walk(dir, prefix = "") {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => !SKIP.has(e.name))
    .flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name), `${prefix}${e.name}/`) : e.isFile() ? [prefix + e.name] : []))
    .sort();
}

export const readFiles = (dir, source) =>
  new Map(
    walk(dir).map((path) => {
      const from = join(dir, path);
      return [path, { source, content: readFileSync(from), mode: statSync(from).mode & 0o111 ? 0o755 : 0o644 }];
    }),
  );

const layer = (root, source) =>
  new Map(FILE_DIRS.flatMap((top) => [...readFiles(join(root, top), source)].map(([path, file]) => [`${top}/${path}`, file])));

/** 객체는 합치고, 배열은 겹치지 않게 이어 붙이고, null 은 지우고, {"$set": 값} 은 합치지 않고 통째로 바꾼다. */
export function mergeSettings(base, over) {
  if (Array.isArray(base) && Array.isArray(over)) {
    const seen = new Set(base.map((v) => JSON.stringify(v)));
    return [...base, ...over.filter((v) => !seen.has(JSON.stringify(v)))];
  }
  const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  if (isObject(over) && "$set" in over) return over.$set;
  if (!isObject(over)) return over;
  const out = isObject(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(over)) {
    if (value === null) delete out[key];
    else out[key] = mergeSettings(out[key], value);
  }
  return out;
}

export function readSettings(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

/** 예약 작업(launchd, Windows 는 작업 스케줄러) 정의의 틀에 이 기기의 홈과 라벨을 채운다. 만들기만 하고 등록은 사용자가 한다. */
export function scheduledJobs(coreDir, profile, { home, target }) {
  const [folder, ext] = WINDOWS ? ["task-scheduler", ".xml"] : ["launchd", ".plist"];
  const xml = (text) => text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
  const out = new Map();
  for (const dir of [`agent/${folder}`, `adapters/${profile.provider}/${folder}`])
    for (const [path, file] of readFiles(join(coreDir, dir), "core")) {
      const label = `${profile.launchdPrefix ?? "agent-core"}.${path.slice(0, -ext.length)}`;
      const values = { home, target, label };
      const text = file.content.toString().replace(/\{\{(\w+)\}\}/g, (all, key) => (key in values ? xml(values[key]) : all));
      // schtasks 는 BOM 이 있는 UTF-16 이 아니면 한글 경로를 깨뜨린다.
      out.set(`${folder}/${label}${ext}`, { ...file, content: WINDOWS ? Buffer.from(`\ufeff${text}`, "utf16le") : Buffer.from(text) });
    }
  return out;
}

/** core 와 프로필을 서비스와 무관한 한 벌로 합친다. 변환은 adapters/<provider> 가 한다. */
export function compose(coreDir, profile) {
  const files = layer(join(coreDir, "agent"), "core");
  // 그 서비스에만 뜻이 있는 것(새 모델 맞추기 스킬, 세션 기록을 읽는 스크립트 등)
  for (const [path, file] of layer(join(coreDir, "adapters", profile.provider), "core")) {
    if (files.has(path)) throw new Error(`${path} 가 agent 와 adapters/${profile.provider} 에 모두 있습니다`);
    files.set(path, file);
  }
  for (const [path, file] of layer(profile.dir, profile.name)) {
    if (files.has(path) && !profile.overrides.includes(path))
      throw new Error(`${path} 가 core 에도 있습니다. 일부러 바꾸는 것이면 profile.json 의 overrides 에 적습니다`);
    files.set(path, file);
  }
  const instructions = [join(coreDir, "agent/instructions"), join(profile.dir, "instructions")]
    .flatMap((dir) => walk(dir).filter((p) => p.endsWith(".md")).map((p) => readFileSync(join(dir, p), "utf8").trim()));
  return { files, instructions, models: profile.models, hooks: profile.hooks ?? {}, scripts: profile.scripts ?? {} };
}
