import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const MANIFEST = ".agent-core.json";
const hash = (content) => createHash("sha256").update(content).digest("hex");

/** 설치하면 무엇이 달라지는지. blocked 는 지난 설치 뒤 손으로 고쳤거나 우리가 만들지 않은 파일이다. */
export function plan(target, files) {
  const manifest = join(target, MANIFEST);
  const owned = existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")).files : {};
  const result = { write: [], remove: [], same: [], blocked: [] };
  for (const [path, file] of files) {
    const dest = join(target, path);
    if (!existsSync(dest)) { result.write.push(path); continue; }
    const now = hash(readFileSync(dest));
    if (now === hash(file.content)) (((statSync(dest).mode & 0o111) !== 0) === (file.mode === 0o755) ? result.same : result.write).push(path);
    else (owned[path] === now ? result.write : result.blocked).push(path);
  }
  for (const [path, was] of Object.entries(owned)) {
    if (files.has(path) || !existsSync(join(target, path))) continue;
    (hash(readFileSync(join(target, path))) === was ? result.remove : result.blocked).push(path);
  }
  return result;
}

export function install(target, files, info) {
  const changes = plan(target, files);
  if (changes.blocked.length)
    throw new Error(`덮어쓰지 않고 멈췄습니다. 설치한 뒤 직접 고쳤거나 agent-core 가 만들지 않은 파일입니다:\n  ${changes.blocked.join("\n  ")}`);
  for (const path of changes.write) {
    const dest = join(target, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(`${dest}.agent-core-tmp`, files.get(path).content);
    chmodSync(`${dest}.agent-core-tmp`, files.get(path).mode);
    renameSync(`${dest}.agent-core-tmp`, dest);
  }
  for (const path of changes.remove) rmSync(join(target, path));
  mkdirSync(target, { recursive: true });
  const owned = Object.fromEntries([...files].map(([path, file]) => [path, hash(file.content)]));
  writeFileSync(join(target, MANIFEST), `${JSON.stringify({ ...info, files: owned }, null, 2)}\n`);
  return changes;
}
