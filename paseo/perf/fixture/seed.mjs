// 시험용 홈을 채운다. 2026-12-24 사용자 데이터의 규모만 따랐고 내용은 모두 지어냈다.
//   세션 710(보관 635, 루틴 51, 보이는 세션 24 = 최상위 12 + 하위 12), 워크스페이스 698, 카드 344, 계획 파일 12, 일정 12, PR 181.
// 매번 같은 난수로 만들고 시각만 지금 기준으로 잡으므로 돌릴 때마다 같은 상태에서 시작한다.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CACHE, HOME, PASEO_HOME, until } from "../lib/daemon.mjs";
import { deflateSync } from "node:zlib";

const HOUR = 3_600_000;
const uuid = (name) => createHash("sha1").update(name).digest("hex").replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*/, "$1-$2-4$3-8$4-$5");
const wksId = (name) => `wks_${createHash("sha1").update(name).digest("hex").slice(0, 16)}`;
const write = (path, value) => (mkdirSync(dirname(path), { recursive: true }), writeFileSync(path, typeof value === "string" || value instanceof Uint8Array ? value : JSON.stringify(value)));
const REPOS = ["web", "api", "console"];
const repoPath = (i) => join(HOME, "repos", REPOS[i % REPOS.length]);
const FILLER = "진행 상황을 한 줄로 적은 요약입니다. ".repeat(40);

/** 시나리오가 이름으로 찾는 세션들. top-0 은 하위 6(그중 하나가 다시 2)을 둔 분배 세션이다. */
const PARENTS = { "kid-0": "top-0", "kid-1": "top-0", "kid-2": "top-0", "kid-3": "top-0", "kid-4": "top-0", "kid-5": "top-0", "kid-6": "kid-5", "kid-7": "kid-5", "kid-8": "top-1", "kid-9": "top-1", "kid-10": "top-2", "kid-11": "top-3" };
export const LIVE = [...Array.from({ length: 12 }, (_, i) => `top-${i}`), ...Object.keys(PARENTS)];
export const agentId = (name) => uuid(`agent:${name}`);
export const workspaceId = (name) => wksId(`ws:${name}`);
export const parentOf = (name) => PARENTS[name] ?? null;
export const titleOf = (name) => `시험 ${name}`;

/** 무작위 바이트로 만든 PNG(압축되지 않아 크기가 그대로다). */
function png(size, seed) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  let state = seed + 1;
  for (let i = 0; i < raw.length; i++) raw[i] = i % (size * 3 + 1) ? (state = (state * 1103515245 + 12345) >>> 0) >>> 24 : 0;
  const crcTable = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const b of body) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 0 })), chunk("IEND", Buffer.alloc(0))]);
}

export const SITE = join(HOME, "repos", "web", "design");
export const DESIGNS = ["a", "b", "c"].map((n) => join(SITE, `${n}.html`));

export const PLAYGROUND = join(HOME, "repos", "web", "play");

/** 시험 자료가 쓰는 npm 패키지(처음 한 번 설치). last 가 있으면 설치가 끝난 것이다. */
function ensurePackages(name, packages, last) {
  const dir = join(CACHE, name);
  if (!existsSync(join(dir, "node_modules", last, "package.json"))) {
    write(join(dir, "package.json"), '{"private":true}');
    execFileSync("npm", ["i", ...packages, "--no-audit", "--no-fund"], { cwd: dir, stdio: "ignore" });
  }
  return dir;
}

/** 시안에 넣을 글꼴 조각: @font-face 규칙들과, 조각마다 한 글자씩 써서 모두 불러오게 하는 글. */
function fontFaces(kb) {
  const dir = join(ensurePackages("font", ["@fontsource/noto-sans-kr@5.3.2"], "@fontsource/noto-sans-kr"), "node_modules", "@fontsource", "noto-sans-kr");
  const faces = [];
  let text = "";
  for (const [, file, range] of [...readFileSync(join(dir, "400.css"), "utf8").matchAll(/url\(\.\/(files\/noto-sans-kr-\d+-400-normal\.woff2)\)[\s\S]*?unicode-range: ([^;]+);/g)].reverse()) {
    if (faces.join("").length > kb * 1024) break;
    const data = readFileSync(join(dir, file)).toString("base64");
    if (data.length < 28 * 1024) continue; // 실제 시안의 조각은 하나에 약 35KB 다.
    faces.push(`@font-face{font-family:"Noto Sans KR";font-weight:400;src:url(data:font/woff2;base64,${data}) format("woff2");unicode-range:${range}}`);
    text += String.fromCodePoint(parseInt(range.slice(2), 16));
  }
  return { css: faces.join("\n"), text };
}

/**
 * 시안 카드용 시안 3개를 새로 써서 경로를 돌려준다. name 마다 경로와 내용이 달라 화면·서버 캐시가 듣지 않는다.
 * 크기와 구성은 2026-12-25 까지 실제로 띄운 가장 큰 카드를 따랐다: 시안마다 약 730KB(합 2.2MB)이고 그 대부분이 내장 글꼴, 요소 약 250개, 스크립트 24KB, 그림 없음.
 */
let fonts;
export function writeCardDesigns(name) {
  fonts ??= fontFaces(670);
  return ["a", "b", "c"].map((n) => {
    const path = join(SITE, "card", `${name}-${n}.html`);
    const sections = Array.from({ length: 48 }, (_, i) => `<section class="c${i}"><h2>${fonts.text.slice(i % 8)}</h2><p>본문 문단입니다. 시안에 들어가는 설명 글입니다.</p><div><button>단추 ${i}</button></div></section>`).join("");
    write(path, `<!doctype html><html><head><meta charset="utf-8"><style>${fonts.css}\n${Array.from({ length: 200 }, (_, i) => `.c${i}{padding:${i % 32}px;color:rgb(${i % 255},80,120)}`).join("\n")}body{margin:0;font-family:"Noto Sans KR",sans-serif}</style></head><body><h1>시안 ${name} ${n}</h1>${sections}<script>document.body.dataset.ready="1";\n${"// 스크립트 자리 채움\n".repeat(820)}</script></body></html>`);
    return path;
  });
}

export async function seed(now = Date.now()) {
  const iso = (hoursAgo) => new Date(now - hoursAgo * HOUR).toISOString();
  // 앞 측정이 띄운 프로세스가 늦게 끝나며 파일을 쓰면 지우기가 실패할 수 있어 될 때까지 지운다.
  await until(() => (rmSync(HOME, { recursive: true, force: true, maxRetries: 5 }), !existsSync(HOME)), "시험용 홈 비우기", 10_000);
  for (const name of REPOS) {
    const dir = join(HOME, "repos", name);
    write(join(dir, "README.md"), `# ${name}\n`);
    const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=perf", "-c", "user.email=perf@localhost", ...args], { stdio: "ignore" });
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-q", "-m", "init");
  }

  // html-file.read 로 읽을 HTML(E): 스타일시트·스크립트·이미지 8장(합 약 3MB)을 상대경로로 쓰는 페이지.
  for (let i = 0; i < 8; i++) write(join(SITE, "img", `${i}.png`), png(360, i));
  write(join(SITE, "app.css"), Array.from({ length: 800 }, (_, i) => `.c${i}{padding:${i % 32}px;color:rgb(${i % 255},80,120)}`).join("\n") + "\nbody{margin:0;font-family:sans-serif}.hero{background:url(img/0.png);height:200px}");
  write(join(SITE, "app.js"), `document.body.dataset.ready="1";\n${"// 스크립트 자리 채움\n".repeat(4000)}`);
  DESIGNS.forEach((path, n) =>
    write(path, `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="app.css"></head><body><div class="hero"></div><h1>시안 ${n}</h1>${Array.from({ length: 8 }, (_, i) => `<section class="c${i * 9}"><img src="img/${i}.png" width="180"><p>${"본문 문단입니다. ".repeat(20)}</p></section>`).join("")}<script src="app.js"></script></body></html>`),
  );

  // 플레이그라운드로 띄울 컴포넌트. 번들이 실제 카드의 작은 쪽(약 480KB)이 되게 채운다.
  write(join(PLAYGROUND, "Button.tsx"), `import pad from "./pad";\nimport "./button.css";\nexport default function Button({ label }: { label: string }) {\n  return <button id="pg" data-pad={pad.length} style={{ padding: 12 }}>{label}</button>;\n}\n`);
  write(join(PLAYGROUND, "pad.ts"), `export default [${Array.from({ length: 4000 }, (_, i) => `(a: any) => (a.x${i} ? a.x${i}.map((v: number) => v * ${i}) : "항목 ${i}")`).join(",\n")}];`);
  write(join(PLAYGROUND, "button.css"), Array.from({ length: 1500 }, (_, i) => `.u${i}{margin:${i % 40}px}`).join("\n"));
  symlinkSync(join(ensurePackages("react", ["react@19.2.0", "react-dom@19.2.0"], "react-dom"), "node_modules"), join(PLAYGROUND, "node_modules"));

  const projects = REPOS.map((name) => ({ projectId: `prj_${createHash("sha1").update(name).digest("hex").slice(0, 16)}`, rootPath: join(HOME, "repos", name), kind: "git", displayName: name, projectKey: `perf:${name}`, customName: null, customIconRevision: null, createdAt: iso(400), updatedAt: iso(400), archivedAt: null }));
  const workspaces = [];
  const addWorkspace = (name, repo, hours, archived, background = false) =>
    workspaces.push({
      workspaceId: workspaceId(name), projectId: projects[repo % 3].projectId, cwd: repoPath(repo), kind: "directory", displayName: titleOf(name), title: titleOf(name), branch: null, worktreeRoot: null, baseBranch: null,
      isPaseoOwnedWorktree: false, isPaseoOwnedDirectory: false, mainRepoRoot: null, createdAt: iso(hours), updatedAt: iso(hours), archivedAt: archived ? iso(hours - 0.5) : null, autoArchivedChangeRequestUrl: null, pinnedAt: null,
      metadata: { progress: `${name} 진행 한 줄 요약입니다. 다음 단계를 기다립니다.` }, background,
    });
  const slug = (cwd) => cwd.replace(/^\//, "").replaceAll("/", "-");
  const addAgent = (name, { repo, hours, turns, archived = false, parent = null, workspace = name, labels = {}, prs = [] }) => {
    const persisted = { version: 1, data: { turns } };
    const cwd = repoPath(repo);
    write(join(PASEO_HOME, "agents", slug(cwd), `${agentId(name)}.json`), {
      id: agentId(name), provider: "perf-fixture", cwd, workspaceId: workspaceId(workspace), createdAt: iso(hours), updatedAt: iso(hours - 0.4), lastActivityAt: iso(hours - 0.4), lastUserMessageAt: iso(hours - 0.2), title: titleOf(name),
      labels: { ...labels, ...(parent ? { "paseo.parent-agent-id": agentId(parent) } : {}), ...(prs.length ? { pr: prs.join(" ") } : {}) },
      metadata: { ...(parent ? { "dispatch-board.parent": agentId(parent) } : {}), "perf.filler": FILLER },
      lastStatus: "idle", lastModeId: "build", config: { modeId: "build", model: "fixture-1" },
      runtimeInfo: { provider: "perf-fixture", sessionId: `plugin:${JSON.stringify(persisted)}`, model: "fixture-1", thinkingOptionId: null, modeId: "build" }, controls: [],
      persistence: { provider: "perf-fixture", sessionId: `plugin:${JSON.stringify(persisted)}`, metadata: { pluginProviderPersistence: persisted, cwd } },
      requiresAttention: false, attentionReason: null, attentionTimestamp: null, internal: false, resumeOnStartup: false, ...(archived ? { archivedAt: iso(hours - 0.5) } : {}),
    });
  };

  const prUrl = (n) => `https://github.com/perf-fixture/${REPOS[n % 3]}/pull/${n + 1}`;
  const cards = [];
  const card = (name, column, extra) => cards.push({ id: uuid(`card:${name}`), title: titleOf(name), body: "카드 본문입니다. ".repeat(12), column, sessionId: null, autoTitle: true, pinned: false, repo: REPOS[cards.length % 3], project: "project-0", attachments: [], createdAt: iso(cards.length + 1), updatedAt: iso(cards.length + 0.5), ...extra });

  // 보이는 세션에는 PR 을 달지 않는다. 머지된 PR 이면 플러그인이 세션을 보관하고, 열린 PR 이면 로그인이 없는 GitHub 를 계속 묻는다.
  LIVE.forEach((name, i) => {
    const parent = parentOf(name);
    addWorkspace(name, i, 10 + i, false);
    // top-11 은 긴 대화(60턴, 약 780행), 나머지는 실제 평균과 비슷한 10턴(약 130행).
    addAgent(name, { repo: i, hours: 10 + i, turns: name === "top-11" ? 60 : 10, parent });
    if (!parent) card(name, "doing", { sessionId: agentId(name), archived: false });
  });
  for (let i = 0; i < 51; i++) {
    const name = `routine-${i}`;
    addWorkspace(name, i, 5 + i * 5, false, true);
    addAgent(name, { repo: i, hours: 5 + i * 5, turns: 2, labels: { "paseo.schedule-id": createHash("sha1").update(`s${i % 12}`).digest("hex").slice(0, 8), "paseo.schedule-run": uuid(`run:${i}`) } });
  }
  for (let i = 0; i < 635; i++) {
    const name = `old-${i}`;
    if (i < 623) addWorkspace(name, i, 60 + i, true);
    addAgent(name, { repo: i, hours: 60 + i, turns: 10, archived: true, workspace: `old-${Math.min(i, 622)}`, prs: i < 59 ? [prUrl(i + 20)] : [] });
    if (i < 313) card(name, "done", { sessionId: agentId(name), archived: true, ...(i < 59 ? { prUrls: [prUrl(i + 20)] } : {}) });
  }
  for (let i = 0; i < 6; i++) card(`todo-${i}`, i ? "todo" : "backlog", { autoTitle: false });
  for (let i = 0; i < 13; i++) card(`gone-${i}`, "deleted", { sessionId: uuid(`gone:${i}`) });

  write(join(PASEO_HOME, "projects", "projects.json"), projects);
  write(join(PASEO_HOME, "projects", "workspaces.v2.json"), workspaces);
  for (let i = 0; i < 12; i++) {
    const id = createHash("sha1").update(`s${i}`).digest("hex").slice(0, 8);
    const runs = Array.from({ length: 4 }, (_, r) => i + r * 12).filter((n) => n < 51).map((n) => ({ id: uuid(`run:${n}`), scheduledFor: iso(5 + n * 5), startedAt: iso(5 + n * 5), endedAt: iso(4.9 + n * 5), status: "succeeded", agentId: agentId(`routine-${n}`), workspaceId: workspaceId(`routine-${n}`), output: "끝", error: null }));
    write(join(PASEO_HOME, "schedules", `${id}.json`), { id, name: `시험 루틴 ${i}`, prompt: "아무 일도 하지 않습니다.", cadence: { type: "cron", expression: `0 9 1 1 *`, timezone: "Asia/Seoul" }, target: { type: "new-agent", config: { provider: "perf-fixture", cwd: repoPath(i), modeId: "build", model: "fixture-1", archiveOnFinish: false } }, status: "paused", createdAt: iso(500), updatedAt: iso(5), nextRunAt: null, lastRunAt: runs[0]?.startedAt ?? null, pausedAt: iso(5), expiresAt: null, maxRuns: null, runs });
  }

  const claude = join(HOME, ".claude");
  write(join(claude, "board.json"), { columns: [["backlog", "백로그"], ["todo", "할 일"], ["doing", "진행 중"], ["review", "검토"], ["done", "완료"]].map(([id, title]) => ({ id, title })), cards });
  write(join(claude, "board-projects.json"), { projects: REPOS.map((name, i) => ({ id: `project-${i}`, name, main: repoPath(i), subs: [repoPath(i + 1)] })) });
  // 계획 파일 크기는 실제(4KB~240KB)처럼 고르지 않다.
  for (let i = 0; i < 12; i++)
    write(join(claude, "dispatch", `plan-${i}.md`), `# plan-${i}\n\n목표: 시험\n레포·base: \`${repoPath(i)}\` · main\n분배 세션: paseo:${agentId(`top-${i}`)}\n\n## PR\n| ID | 제목 | 담당 | 의존 | 세션 | PR | head | 상태 |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n${Array.from({ length: 10 }, (_, r) => `| P${r} | 작업 ${r} | \`src/${r}\` | — | ${agentId(`kid-${r}`)} | ${prUrl(i * 10 + r)} | abc1234 | ${r % 3 ? "머지" : "진행"} |`).join("\n")}\n\n## 기록\n${"- 2026-12-01 시험 기록 한 줄입니다. 결정과 근거를 적습니다.\n".repeat([60, 200, 800, 2400][i % 4])}`);
  // 머지된 PR 로 채워 GitHub 를 다시 묻지 않게 한다(시험용 홈에는 로그인도 없다).
  write(join(claude, "state", "dispatch-board", "prs.json"), Object.fromEntries(Array.from({ length: 181 }, (_, n) => [prUrl(n), { at: now, info: { number: n + 1, title: `시험 PR ${n}`, url: prUrl(n), state: "MERGED", draft: false, mergeable: "UNKNOWN", review: "none", base: "main", head: `branch-${n}`, checks: "pass", checkCounts: { total: 1, failed: 0, pending: 0, passed: 1 } } }])));
}
