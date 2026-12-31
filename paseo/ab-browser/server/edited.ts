import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const SCREEN = ["tsx", "jsx", "css", "scss", "sass", "less", "html", "vue", "svelte", "astro", "mdx"].map((ext) => `*.${ext}`);
const read = (cmd: string, args: string[]) => run(cmd, args, { maxBuffer: 32 << 20 }).then((r) => r.stdout, () => "");

/** 그 포트의 개발 서버가 뜬 레포. 워크스페이스가 원본 체크아웃이어도 서버는 세션이 딴 워크트리에서 뜰 수 있다. */
async function servedFrom(port: string): Promise<string | null> {
  const pid = /^p(\d+)/m.exec(await read("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fp"]))?.[1];
  const cwd = pid && /^n(.+)/m.exec(await read("lsof", ["-a", "-p", pid, "-d", "cwd", "-Fn"]))?.[1];
  return (cwd && (await read("git", ["-C", cwd, "rev-parse", "--show-toplevel"])).trim()) || null;
}

/** since 뒤에 그 주소를 그리는 화면 코드가 바뀌었는지. 셸로 고친 것과 이미 커밋한 것도 알 수 있게 파일 시각으로 본다. */
export async function screenEdited(dir: string, since: number, url: string): Promise<boolean> {
  const { port, pathname } = new URL(url);
  const served = port ? await servedFrom(port) : null;
  for (const root of new Set([served, dir].filter((d) => d !== null))) {
    // 레포에 넣어 둔 시안·문서 HTML 은 지금 열어 둔 그 파일일 때만 이 화면의 코드다.
    const files = (await read("git", ["-C", root, "ls-files", "-co", "--exclude-standard", "-z", "--", ...SCREEN])).split("\0").filter((f) => f && (!f.endsWith(".html") || /^(index|app)\.html$/.test(basename(f)) || decodeURI(pathname).endsWith(`/${basename(f)}`)));
    for (let i = 0; i < files.length; i += 256)
      if ((await Promise.all(files.slice(i, i + 256).map((f) => stat(join(root, f)).then((s) => s.mtimeMs > since, () => false)))).includes(true)) return true;
  }
  return false;
}
