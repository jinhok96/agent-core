// 데스크톱 편집기(editor/main.ts)를 묶어 server/editor-assets.ts 로 만든다.
// 플러그인 서버는 자기 폴더 경로를 모르므로 결과물을 모듈 안 문자열로 넣는다. npm run build 로 다시 만든다.
import { build } from "esbuild";
import { writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const result = await build({
  entryPoints: [join(here, "main.ts")],
  bundle: true,
  splitting: true,
  format: "esm",
  minify: true,
  target: "es2022",
  outdir: "/assets",
  // 자산은 오래 캐시하므로 내용이 바뀌면 이름도 바뀌게 한다(옛 편집기가 남지 않게).
  entryNames: "[name]-[hash]",
  write: false,
  loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
  logLevel: "warning",
  // Crepe 의 katex 는 필요할 때 받는 대리 모듈로 바꾼다(katex-lazy.ts). 머메이드 등 다른 곳은 katex 를 이미 늦게 불러 그대로 둔다.
  // 대리 모듈은 katex/dist/katex.mjs 를 직접 불러 이 규칙에 걸리지 않는다.
  plugins: [
    {
      name: "lazy-katex",
      setup: (b) =>
        b.onResolve({ filter: /^katex$/ }, (args) => (args.importer.includes("@milkdown/crepe") ? { path: join(here, "katex-lazy.ts") } : undefined)),
    },
  ],
});

const types = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const assets = {};
let total = 0;
for (const file of result.outputFiles) {
  const name = basename(file.path);
  const ext = name.slice(name.lastIndexOf("."));
  // KaTeX 글꼴은 woff2·woff·ttf 를 모두 CSS 에 넣어 1.4MB 가 된다. 편집기가 도는 브라우저·WebView 는 모두 woff2 를 읽으므로
  // woff2 뒤에 붙은 woff·ttf 는 뺀다(원격 기기는 편집기를 열 때 CSS 를 통째로 받으므로 1MB 남짓 덜 받는다).
  const body = ext === ".css" ? file.text.replace(/,url\(data:font\/(?:woff|ttf);base64,[^)]*\) format\("(?:woff|truetype)"\)/g, "") : file.text;
  assets[name] = { type: types[ext] ?? "application/octet-stream", body };
  total += Buffer.byteLength(body);
}
const entry = (ext) => Object.keys(assets).find((name) => name.startsWith("main-") && name.endsWith(ext));
const out = join(here, "..", "server", "editor-assets.ts");
writeFileSync(
  out,
  `// 자동 생성 파일(editor/build.mjs). 고치지 말고 npm run build 로 다시 만든다.\n` +
    `export const EDITOR_ASSETS: Record<string, { type: string; body: string }> = ${JSON.stringify(assets)};\n` +
    `export const EDITOR_ENTRY = ${JSON.stringify({ js: entry(".js"), css: entry(".css") })};\n`,
);
console.log(`editor: ${Object.keys(assets).length} files, ${(total / 1024).toFixed(0)} KB → ${out}`);
