// xterm 을 묶어 server/terminal-asset.ts 로 만든다. 「실행」을 처음 누를 때만 RPC 로 받아 쓴다(앱이 뜰 때 받는 코드를 늘리지 않는다).
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const result = await build({
  entryPoints: [join(here, "main.ts")],
  bundle: true,
  format: "iife",
  minify: true,
  target: "es2022",
  write: false,
  logLevel: "warning",
});
const js = result.outputFiles[0].text;
const css = readFileSync(join(here, "..", "node_modules/@xterm/xterm/css/xterm.css"), "utf8");
writeFileSync(
  join(here, "..", "server", "terminal-asset.ts"),
  `// 자동 생성 파일(terminal/build.mjs). 고치지 말고 npm run build 로 다시 만든다.\nexport const TERMINAL_ASSET = ${JSON.stringify({ js, css })};\n`,
);
console.log(`terminal: ${((js.length + css.length) / 1024).toFixed(0)} KB`);
