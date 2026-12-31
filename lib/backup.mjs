import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MANIFEST, readManifest } from "./install.mjs";

const INDEX = "backup.json";
const exists = (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
const copy = (from, to) => {
  mkdirSync(dirname(to), { recursive: true });
  rmSync(to, { force: true });
  cpSync(from, to, { verbatimSymlinks: true, preserveTimestamps: true });
};

/** 설치가 쓰거나 지울 수 있는 파일의 지금 모습을 dir 에 남긴다. built 는 설치 뒤 빌드가 만드는 파일. */
export function backup(targets, dir, built = []) {
  if (exists(dir)) throw new Error(`${dir} 가 이미 있습니다. 되돌릴 사본을 덮지 않게 새 폴더를 줍니다`);
  const entries = targets.map(([target, files]) => {
    const paths = [...new Set([...files.keys(), ...Object.keys(readManifest(target).files), ...built, MANIFEST])];
    return { target, saved: paths.filter((path) => exists(join(target, path))), absent: paths.filter((path) => !exists(join(target, path))) };
  });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [i, { target, saved }] of entries.entries()) for (const path of saved) copy(join(target, path), join(dir, `before/${i}`, path));
  // 다 옮긴 뒤에 적는다. 이 파일이 없으면 덜 된 사본이라 되돌리지 않는다.
  writeFileSync(join(dir, INDEX), `${JSON.stringify(entries, null, 2)}\n`);
}

/** backup 때로 되돌린다. 되돌리기 직전 모습은 after/ 에 남긴다. */
export function restore(dir) {
  if (!existsSync(join(dir, INDEX))) throw new Error(`${dir} 는 apply --backup 이 끝까지 만든 폴더가 아닙니다`);
  const after = join(dir, "after");
  if (exists(after)) throw new Error(`이미 되돌린 사본입니다(${after}). 다시 되돌리려면 그 폴더를 먼저 옮깁니다`);
  const entries = JSON.parse(readFileSync(join(dir, INDEX), "utf8"));
  // 사본을 만든 뒤의 apply 가 더 설치한 것도 지운다.
  for (const entry of entries) entry.absent = [...new Set([...entry.absent, ...Object.keys(readManifest(entry.target).files)])].filter((path) => !entry.saved.includes(path));
  for (const [i, { target, saved, absent }] of entries.entries())
    for (const path of [...saved, ...absent]) if (exists(join(target, path))) copy(join(target, path), join(after, String(i), path));
  for (const [i, { target, saved, absent }] of entries.entries()) {
    for (const path of absent) rmSync(join(target, path), { force: true });
    for (const path of saved) copy(join(dir, `before/${i}`, path), join(target, path));
  }
  return entries;
}
