import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const MANIFEST = ".agent-core.json";
const hash = (content) => createHash("sha256").update(content).digest("hex");

export function readManifest(target) {
  const path = join(target, MANIFEST);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { files: {} };
}

export const writeManifest = (target, manifest) => writeFileSync(join(target, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);

/** 설치하면 무엇이 달라지는지. blocked 는 지난 설치 뒤 손으로 고쳤거나 우리가 만들지 않은 파일이다. */
export function plan(target, files) {
  const owned = readManifest(target).files;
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

/** targets 는 [폴더, 파일들] 목록. 한 곳이라도 막히면 어디에도 쓰지 않는다. info 는 설치 기록에 함께 남긴다. */
export function install(targets, info) {
  const plans = targets.map(([target, files]) => plan(target, files));
  const blocked = plans.flatMap((changes, i) => changes.blocked.map((path) => join(targets[i][0], path)));
  if (blocked.length)
    throw new Error(`덮어쓰지 않고 멈췄습니다. 설치한 뒤 직접 고쳤거나 agent-core 가 만들지 않은 파일입니다:\n  ${blocked.join("\n  ")}`);
  for (const [i, [target, files]] of targets.entries()) {
    mkdirSync(target, { recursive: true });
    const before = readManifest(target);
    // 쓰기 전에 남겨, 도중에 멈춰도 다음 설치가 무엇을 다시 빌드할지 안다.
    const unbuilt = [...new Set([...(before.unbuilt ?? []), ...plans[i].write, ...plans[i].remove])];
    writeManifest(target, { ...before, unbuilt });
    for (const path of plans[i].write) {
      const dest = join(target, path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(`${dest}.agent-core-tmp`, files.get(path).content);
      chmodSync(`${dest}.agent-core-tmp`, files.get(path).mode);
      renameSync(`${dest}.agent-core-tmp`, dest);
    }
    for (const path of plans[i].remove) rmSync(join(target, path));
    const owned = Object.fromEntries([...files].map(([path, file]) => [path, hash(file.content)]));
    writeManifest(target, { ...info, files: owned, unbuilt });
  }
  return plans;
}

export function markBuilt(target) {
  const { unbuilt, ...manifest } = readManifest(target);
  writeManifest(target, manifest);
}
