import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { replaceFile } from "./platform.mjs";

export const MANIFEST = ".agent-core.json";
const hash = (content) => createHash("sha256").update(content).digest("hex");

export function readManifest(target) {
  const path = join(target, MANIFEST);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { files: {} };
}

export const writeManifest = (target, manifest) => writeFileSync(join(target, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 서비스도 직접 고치는 JSON(file.shared)에 우리 값만 넣는다. before 는 지난 설치에 넣은 값, ours 는 이번에 넣을 값, now 는 지금 파일이다.
 * 객체는 칸마다, 배열은 원소마다 견주고, 우리가 넣지 않은 것은 남긴다. 우리가 넣을 자리를 누가 고쳤거나 지웠으면 blocked 에 적는다.
 */
export function mergeShared(before, ours, now, blocked = [], path = "") {
  if (isObject(ours ?? before) && [before, ours, now].every((v) => v === undefined || isObject(v))) {
    const out = { ...now };
    for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(ours ?? {})])) {
      const value = mergeShared(before?.[key], ours?.[key], now?.[key], blocked, path ? `${path}.${key}` : key);
      if (value === undefined) delete out[key];
      else out[key] = value;
    }
    return ours === undefined && !Object.keys(out).length ? undefined : out;
  }
  if (Array.isArray(ours ?? before) && [before, ours, now].every((v) => v === undefined || Array.isArray(v))) {
    const has = (list, item) => (list ?? []).some((other) => same(other, item));
    if (ours?.some((item) => has(before, item) && !has(now, item))) blocked.push(path);
    const kept = (now ?? []).filter((item) => has(ours, item) || !has(before, item));
    const out = [...kept, ...(ours ?? []).filter((item) => !has(kept, item))];
    return ours === undefined && !out.length ? undefined : out;
  }
  if (same(now, ours) || (ours === undefined && now === undefined)) return now;
  if (ours === undefined && !same(now, before)) return now;
  if (!same(now, before)) blocked.push(path);
  return ours;
}

/** shared 파일에 쓸 내용. 달라질 것이 없으면 지금 내용 그대로다. */
function mergeFile(dest, file, before) {
  const text = existsSync(dest) ? readFileSync(dest, "utf8") : "{}";
  const blocked = [];
  let now;
  try {
    now = JSON.parse(text);
  } catch {
    return { blocked: ["JSON 이 아닙니다"] };
  }
  const merged = mergeShared(before, JSON.parse(file.content), now, blocked);
  return { blocked, content: same(merged, now) ? text : `${JSON.stringify(merged, null, 2)}\n` };
}

/** 설치하면 무엇이 달라지는지. blocked 는 지난 설치 뒤 손으로 고쳤거나 우리가 만들지 않은 파일(shared 는 그 안의 칸)이다.
 * forced 는 막힌 것 가운데 사본을 남기고 덮거나 지울 수 있는 것이다. */
export function plan(target, files) {
  const { files: owned, shared = {} } = readManifest(target);
  const result = { write: [], remove: [], same: [], blocked: [], forced: { write: [], remove: [] } };
  for (const [path, file] of files) {
    const dest = join(target, path);
    if (file.shared) {
      const { blocked, content } = mergeFile(dest, file, shared[path]);
      if (blocked.length) {
        result.blocked.push(...blocked.map((key) => `${path} (${key})`));
        if (content !== undefined) result.forced.write.push(path);
      }
      else (existsSync(dest) && content === readFileSync(dest, "utf8") ? result.same : result.write).push(path);
      continue;
    }
    if (!existsSync(dest)) { result.write.push(path); continue; }
    const now = hash(readFileSync(dest));
    if (now === hash(file.content)) (((statSync(dest).mode & 0o111) !== 0) === (file.mode === 0o755) ? result.same : result.write).push(path);
    else if (owned[path] === now) result.write.push(path);
    else { result.blocked.push(path); result.forced.write.push(path); }
  }
  for (const [path, was] of Object.entries(owned)) {
    if (files.has(path) || !existsSync(join(target, path))) continue;
    if (hash(readFileSync(join(target, path))) === was) result.remove.push(path);
    else { result.blocked.push(path); result.forced.remove.push(path); }
  }
  return result;
}

/** targets 는 [폴더, 파일들] 목록. 한 곳이라도 막히면 어디에도 쓰지 않는다. info 는 설치 기록에 함께 남긴다.
 * backup 을 주면 쓰기 전에 부르고, 막힌 파일도 덮는다. */
export function install(targets, info, backup) {
  const plans = targets.map(([target, files]) => plan(target, files));
  if (backup)
    for (const changes of plans) {
      changes.write.push(...changes.forced.write);
      changes.remove.push(...changes.forced.remove);
      const forced = new Set([...changes.forced.write, ...changes.forced.remove]);
      changes.blocked = changes.blocked.filter((path) => !forced.has(path.replace(/ \(.*\)$/, "")));
    }
  const blocked = plans.flatMap((changes, i) => changes.blocked.map((path) => join(targets[i][0], path)));
  if (blocked.length)
    throw new Error(`덮어쓰지 않고 멈췄습니다. 설치한 뒤 직접 고쳤거나 agent-core 가 만들지 않은 파일입니다:\n  ${blocked.join("\n  ")}`);
  backup?.();
  for (const [i, [target, files]] of targets.entries()) {
    mkdirSync(target, { recursive: true });
    // 가장 최근 사본을 기억해 되돌리는 순서가 뒤바뀌지 않게 한다.
    const before = { ...readManifest(target), ...(info.backup && { backup: info.backup }) };
    // 쓰기 전에 남겨, 도중에 멈춰도 다음 설치가 무엇을 다시 빌드할지 안다.
    const unbuilt = [...new Set([...(before.unbuilt ?? []), ...plans[i].write, ...plans[i].remove])];
    writeManifest(target, { ...before, unbuilt });
    for (const path of plans[i].write) {
      const dest = join(target, path);
      mkdirSync(dirname(dest), { recursive: true });
      const file = files.get(path);
      writeFileSync(`${dest}.agent-core-tmp`, file.shared ? mergeFile(dest, file, before.shared?.[path]).content : file.content);
      chmodSync(`${dest}.agent-core-tmp`, file.shared && existsSync(dest) ? statSync(dest).mode : file.mode);
      replaceFile(`${dest}.agent-core-tmp`, dest);
    }
    for (const path of plans[i].remove) rmSync(join(target, path));
    const entries = (picked, value) => Object.fromEntries([...files].filter(([, file]) => Boolean(file.shared) === picked).map(([path, file]) => [path, value(file.content)]));
    writeManifest(target, { ...info, backup: before.backup, files: entries(false, hash), shared: entries(true, (content) => JSON.parse(content)), unbuilt });
  }
  return plans;
}

export function markBuilt(target) {
  const { unbuilt, ...manifest } = readManifest(target);
  writeManifest(target, manifest);
}
