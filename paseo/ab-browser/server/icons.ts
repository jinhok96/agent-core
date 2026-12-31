import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { IconShape, PageIcon } from "../shared/contracts";

/*
 * 바로 조절의 아이콘 고르기에 쓸 목록. 이 레포가 쓰는 lucide-react 에서 읽어, 그 버전에 있는 이름만 나온다.
 * 이 레포의 코드에서 이미 쓰는 아이콘이 앞에 온다.
 */

const run = promisify(execFile);
const lists = new Map<string, Promise<PageIcon[]>>();

/** lucide-react 가 깔린 자리: 레포 최상위나 그 앱·패키지. */
async function iconDir(dir: string): Promise<string | null> {
  const subs = await Promise.all(["apps", "packages"].map(async (d) => (await readdir(join(dir, d)).catch(() => [])).map((n) => join(dir, d, n))));
  for (const at of [dir, ...subs.flat()]) {
    const icons = join(at, "node_modules/lucide-react/dist/esm/icons");
    if ((await readdir(icons).catch(() => [])).length) return icons;
  }
  return null;
}

/** `["path", { d: "…", key: "…" }]` 꼴의 목록. 값이 모두 글이라 키만 따옴표로 감싸면 JSON 이 된다. */
function shapesOf(source: string): IconShape[] | null {
  const found = /__iconNode = (\[[\s\S]*?\n?\]);/.exec(source)?.[1];
  if (!found) return null;
  try {
    const nodes = JSON.parse(found.replace(/([{,]\s*)([\w-]+):/g, '$1"$2":').replace(/,(\s*[\]}])/g, "$1")) as [string, Record<string, string>][];
    return nodes.map(([tag, { key: _, ...attrs }]) => [tag, attrs]);
  } catch {
    return null;
  }
}

async function read(dir: string): Promise<PageIcon[]> {
  const icons = await iconDir(dir);
  if (!icons) return [];
  const files = (await readdir(icons)).filter((f) => f.endsWith(".js") && f !== "index.js");
  const found: PageIcon[] = [];
  // 1,700개쯤이라 한꺼번에 열지 않는다.
  for (let i = 0; i < files.length; i += 64)
    found.push(...(await Promise.all(files.slice(i, i + 64).map(async (f) => ({ name: f.slice(0, -3), shapes: shapesOf(await readFile(join(icons, f), "utf8")) })))).flatMap((one) => (one.shapes ? [{ name: one.name, shapes: one.shapes }] : [])));
  // `import { Clock, ChevronDown as Down } from "lucide-react"` 에서 쓰는 이름을 센다.
  const { stdout } = await run("git", ["-C", dir, "grep", "-lE", "from ['\"]lucide-react['\"]", "--", "*.tsx", "*.ts"]).catch(() => ({ stdout: "" }));
  const sources = await Promise.all(stdout.split("\n").filter(Boolean).slice(0, 1500).map((f) => readFile(join(dir, f), "utf8").catch(() => "")));
  const used = new Map<string, number>();
  for (const [, names] of sources.flatMap((text) => [...text.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from ['"]lucide-react['"]/g)])) for (const name of names.split(",")) {
    const plain = name.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, "").replace(/^Lucide(?=[A-Z])|Icon$/g, "").toLowerCase();
    if (plain) used.set(plain, (used.get(plain) ?? 0) + 1);
  }
  const uses = (icon: PageIcon) => used.get(icon.name.replace(/-/g, "")) ?? 0;
  return found.map((icon) => (uses(icon) ? { ...icon, used: uses(icon) } : icon)).sort((a, b) => (b.used ?? 0) - (a.used ?? 0) || (a.name < b.name ? -1 : 1));
}

export function pageIcons(dir: string): Promise<PageIcon[]> {
  const known = lists.get(dir);
  if (known) return known;
  const next = read(dir);
  lists.set(dir, next);
  // 아직 설치하지 않은 워크트리는 다음에 다시 본다.
  void next.then((list) => list.length || lists.delete(dir), () => lists.delete(dir));
  return next;
}
