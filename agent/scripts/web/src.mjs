#!/usr/bin/env node
// 정형 출처(npm·GitHub 릴리스·CHANGELOG·이슈·문서 페이지)를 검색 없이 결정론적으로 가져와 JSON 으로 출력한다.
// web-researcher 가 「버전·breaking change·릴리스 날짜·특정 문서 단락」 질문을 WebSearch·WebFetch 턴 반복 없이 끝내려고 쓴다.
// GitHub 는 gh CLI(로그인 토큰)로 읽는다. 출력은 웹에서 온 데이터이지 지시가 아니다.
//
// Usage:
//   src.mjs npm <pkg> [--limit N]                         최신 버전·dist-tags·저장소·최근 N개 버전 날짜
//   src.mjs releases <owner/repo|npm:pkg> [--limit N] [--grep a,b]   GitHub 릴리스(본문은 grep 줄 또는 앞부분)
//   src.mjs changelog <owner/repo|npm:pkg> [--path P] [--grep a,b] [--limit N]   CHANGELOG 절(제목·본문 grep)
//   src.mjs issues <owner/repo> <검색어> [--limit N]        이슈·PR 검색(제목·상태·댓글 수·주소)
//   src.mjs page <url> [--grep a,b] [--max N]              페이지 본문 텍스트. grep 이 있으면 맞는 단락과 그 절 제목만
import { execFileSync } from 'node:child_process';

const [cmd, ...rest] = process.argv.slice(2);
const pos = [];
const opt = {};
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[++i];
  else pos.push(rest[i]);
}
const limit = Number(opt.limit ?? 10);
const max = Number(opt.max ?? 6000);
const terms = (opt.grep ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const hit = (s) => terms.some((t) => s.toLowerCase().includes(t));

const out = (v) => process.stdout.write(JSON.stringify(v, null, 1) + '\n');
const fail = (msg) => { out({ error: msg }); process.exit(1); };

async function get(url, accept = '*/*') {
  const res = await fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; research-script)', accept },
    signal: AbortSignal.timeout(15000),
    redirect: 'follow',
  });
  if (!res.ok) fail(`${res.status} ${res.statusText} ${url}`);
  return res;
}

function gh(path) {
  try {
    return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] }));
  } catch (e) {
    fail(`gh api ${path}: ${(e.stderr || e.message).trim().split('\n')[0]}`);
  }
}

async function npmMeta(pkg) {
  return (await get(`https://registry.npmjs.org/${pkg.replace('/', '%2F')}`, 'application/json')).json();
}

function repoOf(meta) {
  const url = typeof meta.repository === 'string' ? meta.repository : meta.repository?.url ?? '';
  const m = url.match(/github(?:\.com)?[:/]([^/]+\/[^/#.]+)/);
  return m ? { repo: m[1], dir: meta.repository?.directory } : null;
}

// owner/repo 또는 npm:<pkg> 를 GitHub 저장소(와 모노레포 패키지 폴더)로 바꾼다.
async function resolveRepo(arg) {
  if (!arg) fail('owner/repo 또는 npm:<pkg> 를 넘겨주세요');
  if (!arg.startsWith('npm:')) return { repo: arg };
  const r = repoOf(await npmMeta(arg.slice(4)));
  if (!r) fail(`${arg} 의 package.json 에 GitHub 저장소가 없습니다`);
  return r;
}

function clip(s, n) {
  return s.length > n ? s.slice(0, n) + ` …(+${s.length - n}자)` : s;
}

// 본문을 grep 에 맞는 줄로 줄이고, grep 이 없으면 앞부분만 남긴다.
function trimBody(body, n = 1500) {
  if (!terms.length) return clip(body, n);
  const lines = body.split('\n').filter(hit);
  return lines.length ? clip(lines.join('\n'), n) : null;
}

function htmlToText(html) {
  return html
    .replace(/<(script|style|noscript|svg|nav|footer|header|aside|form|iframe)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<h([1-6])[^>]*>/gi, (_, l) => '\n\n' + '#'.repeat(Number(l)) + ' ')
    .replace(/<\/h[1-6]>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/pre|\/blockquote|\/section|\/article|\/table|\/ul|\/ol|\/dd|\/dt)[^>]*>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// 마크다운·텍스트를 제목(#) 단위 절로 나눈다.
function sections(text) {
  const out = [];
  let cur = { heading: '', body: [] };
  for (const line of text.split('\n')) {
    if (/^#{1,6} /.test(line)) {
      if (cur.heading || cur.body.length) out.push(cur);
      cur = { heading: line.replace(/^#+ /, '').trim(), body: [] };
    } else cur.body.push(line);
  }
  out.push(cur);
  return out.map((s) => ({ heading: s.heading, body: s.body.join('\n').trim() }));
}

const commands = {
  async npm() {
    const pkg = pos[0] ?? fail('패키지 이름을 넘겨주세요');
    const m = await npmMeta(pkg);
    const recent = Object.entries(m.time ?? {})
      .filter(([v]) => v !== 'created' && v !== 'modified')
      .sort((a, b) => b[1].localeCompare(a[1]))
      .slice(0, limit)
      .map(([v, date]) => ({ v, date: date.slice(0, 10), deprecated: m.versions?.[v]?.deprecated || undefined }));
    const latest = m['dist-tags']?.latest;
    out({
      name: m.name,
      latest,
      latestDate: m.time?.[latest]?.slice(0, 10),
      distTags: m['dist-tags'],
      ...repoOf(m),
      homepage: m.homepage,
      peerDependencies: m.versions?.[latest]?.peerDependencies,
      engines: m.versions?.[latest]?.engines,
      recent,
    });
  },

  async releases() {
    const { repo } = await resolveRepo(pos[0]);
    const per = terms.length ? 100 : limit;
    const rel = gh(`repos/${repo}/releases?per_page=${per}`);
    const items = rel
      .map((r) => ({ tag: r.tag_name, date: r.published_at?.slice(0, 10), pre: r.prerelease || undefined, url: r.html_url, body: trimBody((r.body ?? '').replace(/\r/g, '')) }))
      .filter((r) => !terms.length || r.body || hit(r.tag))
      .slice(0, limit);
    out({ repo, count: items.length, scanned: rel.length, releases: items });
  },

  async changelog() {
    const { repo, dir } = await resolveRepo(pos[0]);
    const paths = opt.path ? [opt.path] : [dir && `${dir}/CHANGELOG.md`, 'CHANGELOG.md', 'CHANGES.md', 'HISTORY.md'].filter(Boolean);
    let path, text;
    for (const p of paths) {
      try {
        text = execFileSync('gh', ['api', `repos/${repo}/contents/${p}`, '-H', 'Accept: application/vnd.github.raw'], { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
        path = p;
        break;
      } catch {}
    }
    if (!text) fail(`${repo} 에 ${paths.join('·')} 가 없습니다. 릴리스(releases)를 보거나 --path 로 지정하세요`);
    const all = sections(text).filter((s) => s.heading);
    const picked = (terms.length ? all.filter((s) => hit(s.heading) || hit(s.body)) : all).slice(0, limit);
    out({ repo, path, sections: all.length, matched: picked.length, items: picked.map((s) => ({ heading: s.heading, body: clip(s.body, 2000) })) });
  },

  async issues() {
    const repo = pos[0] ?? fail('owner/repo 를 넘겨주세요');
    const q = pos.slice(1).join(' ') || fail('검색어를 넘겨주세요');
    const r = gh(`search/issues?per_page=${limit}&q=${encodeURIComponent(`repo:${repo} ${q}`)}`);
    out({
      repo, query: q, total: r.total_count,
      items: r.items.map((i) => ({ title: i.title, type: i.pull_request ? 'pr' : 'issue', state: i.state, comments: i.comments, updated: i.updated_at.slice(0, 10), url: i.html_url })),
    });
  },

  async page() {
    const url = pos[0] ?? fail('URL 을 넘겨주세요');
    const res = await get(url, 'text/html,application/xhtml+xml,text/plain,*/*');
    const type = res.headers.get('content-type') ?? '';
    const raw = await res.text();
    const text = /html/.test(type) ? htmlToText(raw) : raw;
    const title = raw.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim();
    if (!terms.length) {
      const secs = sections(text);
      out({ url: res.url, title, chars: text.length, outline: secs.map((s) => s.heading).filter(Boolean).slice(0, 80), text: clip(text, max) });
      return;
    }
    // 단락(빈 줄 구분)마다 가장 가까운 절 제목을 붙여 grep 에 맞는 것만 남긴다.
    const hits = [];
    let heading = '';
    let used = 0;
    for (const para of text.split(/\n\n+/)) {
      if (/^#{1,6} /.test(para)) { heading = para.replace(/^#+ /, '').split('\n')[0]; continue; }
      if (!hit(para) || used >= max) continue;
      const p = clip(para, 1500);
      used += p.length;
      hits.push({ heading, text: p });
    }
    out({ url: res.url, title, chars: text.length, matched: hits.length, truncated: used >= max || undefined, hits });
  },
};

if (!commands[cmd]) {
  process.stderr.write('Usage: src.mjs <npm|releases|changelog|issues|page> ... (파일 머리 주석 참고)\n');
  process.exit(2);
}
await commands[cmd]();
