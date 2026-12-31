import type { TerminalAsset } from "../shared/contracts";
import type { FrameTheme } from "../shared/frame";

const PAGE_CSS =
  "html,body{margin:0;height:100%;overflow:hidden}#terminal{position:absolute;top:10px;left:12px;right:4px;bottom:0}.xterm .xterm-viewport{background:transparent!important}";

/** 터미널 페이지. 색은 처음 것만 넣고, 바뀌면 메시지로 보낸다(다시 띄우지 않는다). */
export const terminalPage = (asset: TerminalAsset, theme: FrameTheme) =>
  `<style>${asset.css}${PAGE_CSS}</style><body data-theme='${JSON.stringify(theme)}' data-conpty="${asset.conptyBuild ?? ""}"><div id="terminal"></div><script>${asset.js.replace(/<\/script/gi, "<\\/script")}</script></body>`;
