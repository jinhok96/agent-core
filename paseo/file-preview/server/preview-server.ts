import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { dirname, extname, join, relative, sep } from "node:path";
import { run, WINDOWS } from "./core/system";

/*
 * 파일 탭에서 연 HTML 을 상대경로까지 살려 보여 주는 로컬 HTTP 서버. 127.0.0.1 에서만 듣는다.
 * 파일마다 읽어 줄 폴더(root)를 정한다: 파일이 든 git 레포 최상위, 레포 밖이면 파일이 든 폴더.
 * 주소는 `/<root 토큰>/<root 기준 경로>` 라서 페이지의 상대경로가 그대로 같은 root 아래로 풀린다.
 * 토큰은 root 마다 따로라 한 페이지의 스크립트가 다른 root 의 파일을 읽지 못하고, root 밖(심볼릭 링크 포함)은 거절한다.
 */

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".xhtml": "application/xhtml+xml; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".pdf": "application/pdf",
  ".wasm": "application/wasm",
};

/**
 * HTML 끝에 붙이는 스크롤 유지 스크립트. 탭을 옮겼다 오거나 파일이 바뀌어 iframe 이 다시 뜨면 문서가 새로 읽혀 맨 위로 가므로,
 * 페이지와 안쪽 스크롤 영역의 위치를 postMessage 로 패널(client/web.ts)에 맡겼다가, 다시 뜨면 받아서 되살린다.
 * iframe 의 sessionStorage 는 앱(Electron)에서 다시 뜰 때 이어지지 않아 쓰지 않는다.
 * 내용이 늦게 그려지는 페이지를 위해 3초 동안 다시 맞추고, 그 사이 사용자가 스크롤하면 멈춘다.
 * 휠·키·포인터 입력 직후의 스크롤만 저장한다. 앱은 탭을 옮겼다 돌아올 때 iframe 을 다시 읽지 않고 스크롤만 0 으로 되돌리므로,
 * 입력 없이 맨 위로 튄 스크롤은 저장하지 않고 곧바로 저장한 위치로 되돌린다.
 * 숨겨진 탭(높이 0)에서 생기는 스크롤도 저장하지 않고, 다시 보이면 되살린다.
 */
const SCROLL_KEEPER = `<script>(()=>{try{
if(parent===window)return;const tag="paseoPreviewScroll";
let saved={},touched=false,input=0,held=false;
const pathOf=el=>{const p=[];for(;el&&el.parentElement&&el!==document.body;el=el.parentElement)p.unshift([].indexOf.call(el.parentElement.children,el));return el&&el.parentElement?p.join("."):""};
const find=p=>{if(!p)return document.scrollingElement;let el=document.body;for(const i of p.split("."))el=el&&el.children[+i];return el};
const each=f=>Object.entries(saved).every(([p,[x,y]])=>{const el=find(p);return !el||f(el,x,y)});
const restore=()=>each((el,x,y)=>{el.scrollLeft=x;el.scrollTop=y;return true});
let restoring=false,hidden=false,until=0;
for(const t of["wheel","keydown","pointerdown","touchstart"])addEventListener(t,()=>{restoring=false;touched=true;input=Date.now()},{capture:true,passive:true});
addEventListener("pointerdown",()=>{held=true},true);addEventListener("pointerup",()=>{held=false;input=Date.now()},true);
const tick=()=>{if(!restoring)return;restore();
if((document.readyState==="complete"&&each((el,x,y)=>Math.abs(el.scrollLeft-x)<2&&Math.abs(el.scrollTop-y)<2))||Date.now()>until)restoring=false;else requestAnimationFrame(tick)};
addEventListener("message",e=>{const d=e.data;if(e.source!==parent||!d||d[tag]!=="restore"||touched||!d.saved)return;
saved=d.saved;restoring=Object.keys(saved).length>0;until=Date.now()+3000;if(restoring)requestAnimationFrame(tick)});
parent.postMessage({[tag]:"ready"},"*");
addEventListener("scroll",e=>{if(restoring||hidden||innerHeight===0)return;const el=e.target===document?document.scrollingElement:e.target;
if(!el)return;const k=e.target===document?"":pathOf(el);
if(!held&&Date.now()-input>1500){const s=saved[k];if(s&&s[1]>0&&el.scrollTop<1){const put=()=>{el.scrollLeft=s[0];el.scrollTop=s[1]};put();requestAnimationFrame(put)}return}
saved[k]=[el.scrollLeft,el.scrollTop];parent.postMessage({[tag]:"save",saved},"*")},{capture:true,passive:true});
addEventListener("resize",()=>{if(innerHeight===0)hidden=true;else if(hidden){hidden=false;restore()}});
}catch{}})()</script>`;

function gitRoot(dir: string) {
  return run("git", ["-C", dir, "rev-parse", "--show-toplevel"], { timeout: 5000, env: { PATH: process.env.PATH } }).then((out) => out.trim() || null, () => null);
}

/**
 * 채팅의 `~/…` 링크로 연 파일은 Paseo 가 `~` 를 풀지 않고 워크스페이스 경로 뒤에 붙여 넘긴다
 * (`/repo/~/Documents/a.html`). 마지막 `~` 조각부터를 홈 폴더 기준으로 바꾼다.
 */
function expandHome(path: string) {
  // Windows 의 앱은 구분자를 / 로도 넘긴다.
  const parts = path.split(WINDOWS ? /[\\/]/ : sep);
  const at = parts.lastIndexOf("~");
  return at < 0 ? path : join(homedir(), ...parts.slice(at + 1));
}

function inside(path: string, root: string) {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

function send(res: ServerResponse, status: number, body: string) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}

export type PreviewServer = {
  /** path(절대 경로)를 보여 줄 주소와 그 root. */
  urlFor(path: string): Promise<{ url: string; root: string }>;
  close(): void;
};

export async function startPreviewServer(): Promise<PreviewServer> {
  const rootsByToken = new Map<string, string>();
  const tokensByRoot = new Map<string, string>();

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "읽기만 됩니다");
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const [, token = "", ...parts] = url.pathname.split("/");
    const root = rootsByToken.get(token);
    if (!root) return send(res, 404, "없음");
    let target: string;
    try {
      target = await realpath(join(root, ...parts.map((p) => decodeURIComponent(p))));
    } catch {
      return send(res, 404, "파일이 없습니다");
    }
    if (!inside(target, root)) return send(res, 403, "미리보기 폴더 밖입니다");
    let info = await stat(target);
    if (info.isDirectory()) {
      // 폴더 주소는 브라우저처럼 index.html 을 보여 준다.
      if (!url.pathname.endsWith("/")) {
        res.writeHead(301, { location: `${url.pathname}/` });
        return res.end();
      }
      try {
        // index.html 이 링크여도 미리보기 폴더 밖 파일을 내주지 않게 실제 경로로 다시 검사한다.
        target = await realpath(join(target, "index.html"));
        info = await stat(target);
      } catch {
        return send(res, 404, "index.html 이 없습니다");
      }
      if (!inside(target, root)) return send(res, 403, "미리보기 폴더 밖입니다");
    }
    const ext = extname(target).toLowerCase();
    // HTML 은 끝에 스크롤 유지 스크립트를 붙여 보낸다. doctype 앞에 넣으면 quirks 모드가 되므로 맨 끝에 둔다.
    const html = ext === ".html" || ext === ".htm" ? Buffer.concat([await readFile(target), Buffer.from(SCROLL_KEEPER)]) : null;
    res.writeHead(200, {
      "content-type": TYPES[ext] ?? "application/octet-stream",
      "content-length": html ? html.length : info.size,
      // 파일을 고치면 새로고침에 바로 보이게 캐시하지 않는다.
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    });
    if (req.method === "HEAD") return res.end();
    if (html) return res.end(html);
    createReadStream(target).on("error", () => res.destroy()).pipe(res);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (!res.headersSent) send(res, 500, error instanceof Error ? error.message : String(error));
      else res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;

  return {
    async urlFor(path) {
      const file = await realpath(expandHome(path));
      const root = await realpath((await gitRoot(dirname(file))) ?? dirname(file));
      let token = tokensByRoot.get(root);
      if (!token) {
        token = randomBytes(18).toString("hex");
        tokensByRoot.set(root, token);
        rootsByToken.set(token, root);
      }
      const rel = relative(root, file).split(sep).map(encodeURIComponent).join("/");
      return { url: `http://127.0.0.1:${port}/${token}/${rel}`, root };
    },
    close() {
      server.close();
    },
  };
}
