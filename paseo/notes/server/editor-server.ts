import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { EDITOR_ASSETS, EDITOR_ENTRY } from "./editor-assets";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { EDITOR_BODY } from "../shared/editor-page";
import { HTML_FRAME_PAGE, HTML_FRAME_POLICY } from "../shared/html-block";
import { clean, pagePath, readPage, ROOT, saveCopy, writePage, writePageIfUnchanged } from "./store";

/*
 * 데스크톱 편집기를 서빙하는 로컬 HTTP 서버. 127.0.0.1 에서만 듣고, API 는 토큰을 요구한다. 포트·토큰은 `.editor.json` 에 두고 다시 쓴다.
 * 편집기는 이 서버에서 페이지를 읽고 쓴다. 파일 변경 알림은 Paseo 화면이 플러그인 구독으로 받아 편집기에 넘긴다(편집기마다 연결을 열면 브라우저의 같은 서버 연결 수 한도에 걸린다).
 * 이름 바꾸기·지우기 직후 편집기가 옛 경로로 늦게 저장해도 파일이 되살아나지 않게, 최근 바뀐 경로를 잠시 기억한다.
 */

const MAX_BODY = 50 * 1024 * 1024;
/** 옛 경로로 늦게 오는 저장을 받아 줄 시간. */
const MOVE_MEMORY_MS = 60_000;

const PAGE_HTML = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<link rel="stylesheet" href="/assets/${EDITOR_ENTRY.css}">
</head>
<body>
${EDITOR_BODY}
<script type="module" src="/assets/${EDITOR_ENTRY.js}"></script>
</body>
</html>`;

function under(path: string, prefix: string) {
  return path === prefix || path.startsWith(`${prefix}/`);
}

function send(res: ServerResponse, status: number, body: string, type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
}

function readBody(req: IncomingMessage) {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("본문이 너무 큽니다"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export type ApiResult = { status: number; body: string; type: string };

export type EditorServer = {
  url: string;
  token: string;
  moved(from: string, to: string): void;
  removed(path: string): void;
  /** 새로 만든 경로는 옛 기록(옮김·지움)을 따르지 않는다. */
  created(path: string): void;
  /** 원격 화면 편집기의 /api 요청(url 은 "/api/page?path=…" 꼴). 토큰은 플러그인 RPC 가 대신한다. */
  api(method: string, url: string, body?: string): Promise<ApiResult>;
  close(): void;
};

/** 포트·토큰을 기억해 두어 플러그인이 다시 떠도 열린 편집기가 같은 주소로 이어서 저장하게 한다. */
const endpointFile = () => join(ROOT, ".editor.json");

async function savedEndpoint(): Promise<{ port: number; token: string } | null> {
  try {
    const saved = JSON.parse(await readFile(endpointFile(), "utf8")) as { port?: unknown; token?: unknown };
    if (typeof saved.port === "number" && typeof saved.token === "string" && saved.token.length >= 32) return { port: saved.port, token: saved.token };
  } catch {
    // 처음이거나 깨졌으면 새로 만든다.
  }
  return null;
}

const assetBytes = new Map<string, Buffer>();

export async function startEditorServer(): Promise<EditorServer> {
  const saved = await savedEndpoint();
  const token = saved?.token ?? randomBytes(24).toString("hex");
  const moves: { from: string; to: string; at: number }[] = [];
  const removals: { path: string; at: number }[] = [];

  const recent = <T extends { at: number }>(list: T[]) => {
    const cutoff = Date.now() - MOVE_MEMORY_MS;
    while (list.length > 0 && list[0].at < cutoff) list.shift();
    return list;
  };
  /** 최근 이름 바꾸기·옮기기를 따라가 지금 경로를 찾는다. 최근에 지운 경로면 null. */
  const current = (path: string): string | null => {
    let p = path;
    for (const m of recent(moves)) if (under(p, m.from)) p = m.to + p.slice(m.from.length);
    if (recent(removals).some((r) => under(p, r.path))) return null;
    return p;
  };

  /** 편집기 /api 요청. 같은 컴퓨터의 편집기는 HTTP 로, 원격 화면의 편집기는 플러그인 RPC(editorApi)로 여기에 온다. */
  const api = async (method: string, url: URL, body: () => Promise<string>): Promise<ApiResult> => {
    const text = (status: number, value: string) => ({ status, body: value, type: "text/plain; charset=utf-8" });
    const json = (status: number, value: unknown) => ({ status, body: JSON.stringify(value), type: "application/json" });
    if (url.pathname === "/api/page") {
      if (method === "GET") {
        try {
          return json(200, await readPage(url.searchParams.get("path") ?? ""));
        } catch {
          return text(404, "페이지가 없습니다");
        }
      }
      if (method === "PUT") {
        const { path, text: page, baseHash } = JSON.parse(await body()) as { path: string; text: string; baseHash?: string };
        const target = current(pagePath(path));
        if (target === null) return text(410, "지운 페이지입니다");
        if (baseHash === undefined) await writePage(target, page);
        else {
          // 편집기가 마지막으로 본 원문과 지금 파일이 다르면(세션·다른 칸이 썼으면) 덮지 않고 알린다.
          const result = await writePageIfUnchanged(target, page, { hash: baseHash });
          if (!result.ok) return json(409, { path: target, current: result.current });
        }
        return json(200, { path: target });
      }
    }
    if (method === "POST" && url.pathname === "/api/copy") {
      const { path, text: page } = JSON.parse(await body()) as { path: string; text: string };
      return json(200, { path: await saveCopy(path, page) });
    }
    return text(404, "없음");
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/editor") {
      // 메모는 세션도 쓰므로 믿을 수 없는 내용이 들어올 수 있다. 스크립트·연결은 이 서버로만, 그림은 https·data 만 허용하고 Referer 는 보내지 않는다.
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "content-security-policy":
          "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'",
      });
      return res.end(PAGE_HTML);
    }
    if (req.method === "GET" && url.pathname.startsWith("/assets/")) {
      const name = url.pathname.slice("/assets/".length);
      const asset = EDITOR_ASSETS[name];
      if (!asset) return send(res, 404, "없음");
      // 문자열을 요청마다 다시 인코딩하지 않게 한 번 만든 바이트를 쓴다.
      let body = assetBytes.get(name);
      if (!body) assetBytes.set(name, (body = Buffer.from(asset.body, "utf8")));
      res.writeHead(200, { "content-type": asset.type, "cache-control": "public, max-age=31536000, immutable" });
      return res.end(body);
    }
    if (req.method === "GET" && url.pathname === "/html-frame") {
      // ```html 블록 미리보기 틀(editor/html-preview.ts). 데이터가 없는 빈 페이지라 토큰을 받지 않는다. 틀은 sandbox 라 이 서버 API 도 못 부른다.
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "content-security-policy": HTML_FRAME_POLICY,
      });
      return res.end(HTML_FRAME_PAGE);
    }
    if (!url.pathname.startsWith("/api/")) return send(res, 404, "없음");
    if ((req.headers["x-notes-token"] ?? url.searchParams.get("token")) !== token) return send(res, 403, "토큰이 맞지 않습니다");
    const result = await api(req.method ?? "GET", url, () => readBody(req));
    return send(res, result.status, result.body, result.type);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (!res.headersSent) send(res, 500, error instanceof Error ? error.message : String(error));
      else res.end();
    });
  });
  const listen = (port: number) =>
    new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
  // 지난번 포트가 쓰이고 있으면 아무 포트나 받는다.
  await listen(saved?.port ?? 0).catch(() => listen(0));
  const { port } = server.address() as AddressInfo;
  if (saved?.port !== port || saved?.token !== token) await mkdir(ROOT, { recursive: true }).then(() => writeFile(endpointFile(), JSON.stringify({ port, token }), { mode: 0o600 })).catch(() => {});

  return {
    url: `http://127.0.0.1:${port}/editor`,
    token,
    moved(from, to) {
      moves.push({ from: clean(from), to: clean(to), at: Date.now() });
    },
    removed(path) {
      removals.push({ path: clean(path), at: Date.now() });
    },
    created(path) {
      const p = clean(path);
      const related = (q: string) => under(p, q) || under(q, p);
      for (let i = removals.length - 1; i >= 0; i--) if (related(removals[i].path)) removals.splice(i, 1);
      for (let i = moves.length - 1; i >= 0; i--) if (related(moves[i].from)) moves.splice(i, 1);
    },
    api(method, url, body) {
      return api(method, new URL(url, "http://127.0.0.1"), async () => body ?? "");
    },
    close() {
      server.close();
    },
  };
}
