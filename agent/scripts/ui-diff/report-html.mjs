#!/usr/bin/env node
// ui-diff 결과 폴더를 브라우저로 보는 report.html 을 만든다. 모델이 이미지를 읽지 않고 사람이 직접 보는 용도.
// ui-diff.mjs 가 끝날 때 자동으로 부른다. 예전 결과 폴더는 `node report-html.mjs <출력 폴더>` 로 다시 만든다.
// 화면: 왼쪽 목록(전·후 썸네일·픽셀 %) · 오른쪽 나란히/슬라이더/깜빡임/차이 보기 · 차이 영역 상자 · 내용·레이아웃·에러·쓰기 차이.
// 키: ↑↓(j k) 화면 이동 · 1 나란히 · 2 슬라이더 · 3 깜빡임 · 4 차이 · ←→ 슬라이더 이동 · r 영역 상자 · f 맞춤/원본 크기 · a 같음까지 보기.
// 이미지는 같은 폴더의 png 를 상대 경로로 읽는다(HTML 에 넣지 않음). 같은 입력이면 같은 HTML 이 나온다.
//
// Paseo 화면 비교 카드·탭(dispatch-board 플러그인)도 이 페이지 하나를 격리 프레임에 띄운다(renderHtml(…, { embed: true })).
// embed 에서는 png 를 부모에게 메시지로 받아 보이는 것만 읽고({uiDiffImage}), 「의도한 차이」 승인을 부모에게 맡기고({uiDiffApprove}),
// 색은 부모가 :root 변수를 덮어 앱 테마를 따른다. 좁은 폭(채팅 카드·모바일)에서는 목록이 위로 올라간다.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** embed: Paseo 프레임용(이미지·승인을 부모에게 맡김). dir: embed 에서 파일 목록 앞에 보일 결과 폴더. */
export const renderHtml = (results, meta = '', { embed = false, dir = '' } = {}) => {
  const data = JSON.stringify({ meta, results, embed, dir }).replace(/</g, '\\u003c');
  return PAGE.replace('__DATA__', () => data);
};

export const writeHtml = (outDir, results, meta = '') => {
  writeFileSync(join(outDir, 'report.html'), renderHtml(results, meta));
  return join(outDir, 'report.html');
};

/** 저장된 report.html 에 실린 { meta, results }. results.json 에 없는 참고 메모(extra)까지 들어 있다. */
export const readData = (html) => {
  const m = html.match(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('report.html 에 데이터가 없습니다');
  const { meta, results } = JSON.parse(m[1]);
  return { meta, results };
};

const PAGE = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ui-diff</title><style>
:root{color-scheme:dark;--bg:#111214;--panel:#1a1b1e;--line:#2a2c31;--fg:#e6e6e6;--dim:#8a8d93;--red:#ff5c5c;--green:#4ade80;--blue:#5b9bff;--amber:#f5b942;--on:#fff}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:13px/1.5 -apple-system,system-ui,sans-serif;height:100vh;display:flex;flex-direction:column}
header{display:flex;gap:12px;align-items:center;padding:10px 16px;border-bottom:1px solid var(--line)}header b{font-size:15px}
.meta{color:var(--dim);flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.chip{padding:1px 8px;border-radius:4px;font-size:12px;white-space:nowrap;background:var(--line)}
.chip.diff{background:color-mix(in srgb,var(--red) 20%,transparent);color:var(--red)}.chip.error{background:color-mix(in srgb,var(--amber) 20%,transparent);color:var(--amber)}
.chip.same{background:color-mix(in srgb,var(--green) 20%,transparent);color:var(--green)}.chip.new{background:color-mix(in srgb,var(--blue) 20%,transparent);color:var(--blue)}
.ok{color:var(--green)}
main{flex:1;display:flex;min-height:0}
nav{width:330px;border-right:1px solid var(--line);display:flex;flex-direction:column;min-height:0}
nav .tools{display:flex;gap:6px;padding:8px}nav input{flex:1;min-width:0;background:var(--panel);border:1px solid var(--line);color:var(--fg);padding:4px 8px;border-radius:4px;font:inherit}
#list{overflow:auto;flex:1}
.item{padding:8px 10px;border-bottom:1px solid var(--line);cursor:pointer}.item:hover{background:color-mix(in srgb,var(--fg) 4%,transparent)}.item.sel{background:color-mix(in srgb,var(--fg) 9%,transparent);box-shadow:inset 3px 0 var(--blue)}
.item .row{display:flex;gap:6px;align-items:center}.item .id{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.item .pct{color:var(--dim);font-size:12px}
.thumbs{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px}.thumbs img{width:100%;height:70px;object-fit:cover;object-position:top;border-radius:3px;background:#fff}
section{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0}
.bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:8px 16px;border-bottom:1px solid var(--line)}.bar .title{flex:1;min-width:120px;font-size:14px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.seg{display:flex;gap:2px}
button{background:var(--panel);color:var(--fg);border:1px solid var(--line);border-radius:4px;padding:3px 10px;cursor:pointer;font:inherit}button.on{background:var(--blue);border-color:var(--blue);color:var(--on)}
button:disabled{cursor:default;opacity:.6}button.on:disabled{opacity:1}
.err{color:var(--red);padding:6px 16px 0}
#body{flex:1;overflow:auto;padding:12px 16px}
.views{display:flex;gap:12px;align-items:flex-start}.col{flex:1;min-width:0}.col h4{margin:0 0 4px;color:var(--dim);font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fit .stage{width:100%}.stage{position:relative;background:#fff;overflow:hidden;user-select:none;-webkit-user-select:none}
img{-webkit-user-drag:none;user-select:none;pointer-events:none}.stage img{position:absolute;top:0;left:0;display:block}.stage .top{clip-path:inset(0 0 0 var(--x))}.stage .hide{opacity:0}
.handle{position:absolute;top:0;bottom:0;left:var(--x);width:2px;margin-left:-1px;background:var(--blue);pointer-events:none}
.handle:after{content:'◀ ▶';position:absolute;top:12px;left:-22px;width:46px;text-align:center;font-size:10px;background:var(--blue);color:var(--on);border-radius:10px}
.slider .stage{cursor:ew-resize;touch-action:pan-y}.blink .stage{cursor:pointer}.lbl{display:flex;justify-content:space-between;color:var(--dim);margin-top:4px}
.box{position:absolute;border:2px solid var(--red);background:color-mix(in srgb,var(--red) 8%,transparent);pointer-events:none}.box.unstable{border-color:var(--amber);border-style:dashed}.box.shift{border-color:var(--blue);border-style:dotted}
.box.flash{animation:fl .9s 2}@keyframes fl{50%{background:color-mix(in srgb,var(--red) 50%,transparent)}}.noboxes .box{display:none}
.detail{margin-top:14px;display:grid;gap:10px}.card{background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:8px 12px}
.card h5{margin:0 0 4px;font-size:12px;color:var(--dim);font-weight:600}.card ul{margin:0;padding-left:18px}.card li{word-break:break-all}
.reg{cursor:pointer}.reg:hover{color:var(--blue)}
del{background:color-mix(in srgb,var(--red) 22%,transparent);color:var(--red);text-decoration:line-through}ins{background:color-mix(in srgb,var(--green) 22%,transparent);color:var(--green);text-decoration:none}
pre{margin:0;white-space:pre-wrap;word-break:break-all;font-size:12px}a{color:var(--blue)}.empty{color:var(--dim);padding:40px;text-align:center}.keys{color:var(--dim);font-size:12px;word-break:break-all}
@media (max-width:1000px){nav{width:240px}.thumbs img{height:50px}}
@media (max-width:720px){
header{padding:6px 10px}.meta,.hint{display:none}header b{flex:1}
main{flex-direction:column}nav{width:auto;max-height:26vh;border-right:0;border-bottom:1px solid var(--line)}nav .tools{padding:6px}.thumbs{display:none}.item{padding:5px 10px}
.bar{padding:6px 10px;gap:6px}.bar .title{flex-basis:100%}button{padding:2px 8px}#body{padding:10px}.views{gap:8px}
}
</style></head><body>
<header><b>ui-diff</b><span class="meta" id="meta"></span><span id="counts"></span></header>
<main><nav><div class="tools"><input id="q" placeholder="화면 찾기 (id)"><button id="all" title="a">같음 보기</button></div><div id="list"></div></nav>
<section><div class="bar"><span class="title" id="title"></span><span class="keys hint">↑↓ 이동</span>
<span class="seg"><button data-mode="side" title="1">나란히</button><button data-mode="slider" title="2">슬라이더</button><button data-mode="blink" title="3">깜빡임</button><button data-mode="diff" title="4">차이</button></span>
<button id="boxes" title="r">영역</button><button id="fit" title="f">맞춤</button><button id="approve" hidden></button></div><div class="err" id="err" hidden></div><div id="body"></div></section></main>
<script type="application/json" id="data">__DATA__</script>
<script>
const { meta, results, embed, dir } = JSON.parse(document.getElementById('data').textContent);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const f = (r, kind) => encodeURIComponent(r.files + '.' + kind);
const pct = (r) => (r.pixel ? (r.pixel.ratio * 100).toFixed(r.pixel.ratio < 0.001 ? 3 : 2) + '%' : '');
const LABEL = { diff: '다름', error: '실패', same: '같음', new: '신규' };
const order = { error: 0, diff: 1, new: 2, same: 3 };
const MODES = ['side', 'slider', 'blink', 'diff'];
// 격리 프레임에서는 localStorage·history 가 막힐 수 있다.
const store = (() => { try { return localStorage; } catch { return {}; } })();
let showAll = false, mode = MODES.includes(store.uidiffMode) ? store.uidiffMode : 'side', boxes = true, fit = true, x = 50, cur = null;
let blinkTimer = 0, paused = false, showBefore = false;
// 승인: Paseo 가 {uiDiffHost} 로 승인 목록과 승인 가능 여부를 알려 준다(브라우저로 열면 버튼을 숨긴다).
let host = null, sending = null;
$('meta').textContent = meta;
$('counts').innerHTML = ['diff', 'error', 'new', 'same'].filter((s) => s !== 'new' || results.some((r) => r.status === 'new')).map((s) => '<span class="chip ' + s + '">' + LABEL[s] + ' ' + results.filter((r) => r.status === s).length + '</span>').join(' ');

// 이미지: 브라우저는 같은 폴더의 png, embed 는 부모에게 받은 data URL(화면에 들어온 것만 요청).
const IMG = {}, asked = new Set();
const seen = embed && 'IntersectionObserver' in window ? new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && ask(e.target)), { rootMargin: '300px' }) : null;
const ask = (el) => {
  const name = el.dataset.img;
  seen?.unobserve(el);
  if (IMG[name]) return (el.src = IMG[name]);
  if (!asked.has(name)) { asked.add(name); parent.postMessage({ uiDiffImage: name }, '*'); }
};
const src = (r, kind) => (embed ? 'data-img="' + esc(r.files + '.' + kind) + '"' : 'src="' + f(r, kind) + '"');
const hydrate = (root) => { if (embed) root.querySelectorAll('img[data-img]:not([src])').forEach((el) => (seen ? seen.observe(el) : ask(el))); };

const visible = () => {
  const q = $('q').value.trim().toLowerCase();
  return results.filter((r) => (showAll || r.status !== 'same') && (!q || r.id.toLowerCase().includes(q))).sort((a, b) => order[a.status] - order[b.status]);
};
const isApproved = (id) => Boolean(host?.approved.includes(id));
const renderList = () => {
  const items = visible();
  $('all').classList.toggle('on', showAll);
  $('list').innerHTML = items.length ? items.map((r) => '<div class="item' + (r.id === cur ? ' sel' : '') + '" data-id="' + esc(r.id) + '"><div class="row"><span class="chip ' + r.status + '">' + LABEL[r.status] + '</span><span class="id">' + esc(r.id) + '</span>' + (isApproved(r.id) ? '<span class="ok" title="의도한 차이로 승인함">✓</span>' : '') + '<span class="pct">' + pct(r) + '</span></div>' + (r.files ? '<div class="thumbs">' + (r.status === 'new' ? '<span class="keys">전 없음 (신규)</span>' : '<img loading="lazy" ' + src(r, 'before.png') + '>') + '<img loading="lazy" ' + src(r, 'after.png') + '></div>' : '') + '</div>').join('') : '<div class="empty">' + (results.length ? '다른 화면이 없습니다 (a: 같음 보기)' : '결과가 없습니다') + '</div>';
  hydrate($('list'));
  if (!items.some((r) => r.id === cur)) select(items[0]?.id);
};
const box = (g, cls, W, H) => '<div class="box ' + cls + '" style="left:' + (g[0] / W) * 100 + '%;top:' + (g[1] / H) * 100 + '%;width:' + (g[2] / W) * 100 + '%;height:' + (g[3] / H) * 100 + '%"></div>';
// data-paseo-label·size: Paseo 화면 코멘트가 누른 점을 스크린숏 px 좌표로 보낸다. 이미지는 왼쪽 위에 붙어 있어 무대 좌표가 곧 스크린숏 좌표다.
const stage = (r, inner, label) => {
  const [W, H] = dims(r);
  const p = r.pixel ?? {};
  const bx = (p.regions ?? []).map((g) => box(g, '', W, H)).join('') + (p.unstableRegions ?? []).map((g) => box(g, 'unstable', W, H)).join('') + (p.shifted?.regions ?? []).map((g) => box(g, 'shift', W, H)).join('');
  return '<div class="stage" data-paseo-label="' + label + '" data-paseo-size="' + W + ',' + H + '" style="aspect-ratio:' + W + '/' + H + (fit ? '' : ';width:' + W + 'px') + '">' + inner + bx + '</div>';
};
const dims = (r) => { const [a, b] = r.pixel?.sizes ?? [[1, 1], [1, 1]]; return [Math.max(a[0], b[0]), Math.max(a[1], b[1])]; };
const img = (r, kind, size, cls = '') => '<img class="' + cls + '" ' + src(r, kind) + ' style="width:' + (size[0] / dims(r)[0]) * 100 + '%">';
const list = (title, arr, fmt = esc) => (arr?.length ? '<div class="card"><h5>' + title + ' ' + arr.length + '</h5><ul>' + arr.map((v, i) => '<li>' + fmt(v, i) + '</li>').join('') + '</ul></div>' : '');
const word = (s) => esc(s).replace(/\\[-([\\s\\S]*?)-\\]/g, '<del>$1</del>').replace(/\\{\\+([\\s\\S]*?)\\+\\}/g, '<ins>$1</ins>');
const region = (cls) => (g, i) => '<span class="reg" data-box="' + cls + i + '">' + g[0] + ',' + g[1] + ' ' + g[2] + '×' + g[3] + (g[4]?.length ? ' · ' + esc(g[4].join(' · ')) : '') + '</span>';
const renderApprove = (r) => {
  const b = $('approve');
  // 다름·신규를 의도한 차이로 승인하면 Paseo 가 실행한 세션에 출력 폴더를 보내 다음 실행의 기준(UIDIFF_BASELINE)으로 쓰게 한다.
  b.hidden = !host || !r || (r.status !== 'diff' && r.status !== 'new');
  if (b.hidden) return;
  const done = isApproved(r.id);
  b.classList.toggle('on', done);
  b.disabled = done || Boolean(sending) || !host.canApprove;
  b.textContent = done ? '승인함' : sending === r.id ? '보내는 중…' : host.canApprove ? '의도한 차이' : '의도한 차이 (세션 모름)';
};
const render = () => {
  clearInterval(blinkTimer);
  document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  $('boxes').classList.toggle('on', boxes);
  $('fit').textContent = fit ? '맞춤' : '원본';
  const r = results.find((v) => v.id === cur);
  $('title').textContent = r ? r.id + ' · ' + LABEL[r.status] + (r.pixel?.n ? ' · 픽셀 ' + pct(r) : '') : '';
  renderApprove(r);
  if (!r) return ($('body').innerHTML = '');
  if (r.status === 'error') return ($('body').innerHTML = '<div class="card"><h5>실패</h5><pre>전: ' + esc(r.error?.before ?? '정상') + '\\n후: ' + esc(r.error?.after ?? '정상') + '</pre></div>');
  const [sb, sa] = r.pixel.sizes;
  const hasDiff = r.pixel.n || r.pixel.unstable || r.pixel.shifted?.n;
  let v;
  // 신규 화면은 전이 없어 보기 방식과 관계없이 후만 그린다.
  if (r.status === 'new') v = '<div class="col"><h4>신규 ' + sa.join('×') + ' (전 없음)</h4>' + stage(r, img(r, 'after.png', sa), '후') + '</div>';
  else if (mode === 'slider') v = '<div class="col slider">' + stage(r, img(r, 'before.png', sb) + img(r, 'after.png', sa, 'top') + '<div class="handle"></div>', '슬라이더(전·후)') + '<div class="lbl"><span>전</span><span>후</span></div></div>';
  // 깜빡임: 0.7초마다 전·후를 바꾸고, 무대를 누르면 그때 보이던 쪽에 멈춘다.
  else if (mode === 'blink') v = '<div class="col blink"><h4><span id="now"></span> · <span>' + (paused ? '멈춤 · 누르면 계속' : '깜빡임 · 누르면 멈춤') + '</span></h4>' + stage(r, img(r, 'before.png', sb) + img(r, 'after.png', sa, 'blinkAfter'), '깜빡임(전·후)') + '</div>';
  else if (mode === 'diff') v = '<div class="col"><h4>차이 (빨강 차이 · 파랑 1px 미만 밀림)</h4>' + (hasDiff ? stage(r, img(r, 'diff.png', [dims(r)[0]]), '차이') : '<div class="empty">픽셀 차이가 없습니다</div>') + '</div>';
  else v = '<div class="col"><h4>전 ' + sb.join('×') + '</h4>' + stage(r, img(r, 'before.png', sb), '전') + '</div><div class="col"><h4>후 ' + sa.join('×') + '</h4>' + stage(r, img(r, 'after.png', sa), '후') + '</div>';
  const p = r.pixel;
  const pair = (label, k) => list(label + ' 후에만', r[k]?.onlyAfter) + list(label + ' 전에만', r[k]?.onlyBefore);
  const notes = [r.screenNote && '스텁 응답 뒤 화면 차이(참고)', r.misses?.length && '재생 기록에 없던 조회 ' + r.misses.length + '건', r.retries && '연결 실패로 다시 찍음 ' + r.retries + '회', r.sharedErrors && '전·후 모두 난 에러 ' + r.sharedErrors + '건', ...(r.extra ?? []), ...(r.flaky ?? []).map((t) => '1회성 차이(판정 제외): ' + t)].filter(Boolean);
  const names = [...(r.status === 'new' ? [] : ['before.txt']), 'after.txt', 'after.json', ...(r.status !== 'new' && (r.writes?.before || r.writes?.after) ? ['writes.txt'] : []), ...(hasDiff ? ['diff.png'] : [])];
  // 격리 프레임에서는 상대경로 링크가 열리지 않아 파일 이름만 보인다.
  const links = embed ? esc(dir ? dir + '/' : '') + names.map((k) => esc(r.files + '.' + k)).join(' · ') : names.map((k) => '<a href="' + f(r, k) + '" target="_blank">' + k + '</a>').join(' · ');
  $('body').innerHTML = '<div class="views' + (fit ? ' fit' : '') + (boxes ? '' : ' noboxes') + '">' + v + '</div><div class="detail">' +
    list('픽셀 차이 영역', p.regions, region('')) + (p.more ? '<div class="keys">… 영역 ' + p.more + '개 더</div>' : '') +
    list('불안정 영역(판정 제외, 점선 노랑)', p.unstableRegions, region('unstable')) + list('1px 미만 밀림(판정 제외, 점선 파랑)', p.shifted?.regions, region('shift')) +
    list('내용', r.content, word) + pair('레이아웃', 'layout') + pair('콘솔 에러', 'console') + pair('서버 로그', 'server') + pair('4xx·5xx', 'network') +
    list('쓰기 요청 차이 (전 ' + (r.writes?.before ?? 0) + '건 · 후 ' + (r.writes?.after ?? 0) + '건)', r.writes?.diff) + list('참고', notes) +
    '<div class="keys">파일: ' + links + '</div></div>';
  hydrate($('body'));
  // 영역 상자는 나란히 보기에서 두 장에 다 그려지므로 같은 순번의 상자를 모두 깜빡인다.
  const all = [...$('body').querySelectorAll('.stage')].map((s) => [...s.querySelectorAll('.box')]);
  const keyOf = (b, i, arr) => (b.classList.contains('unstable') ? 'unstable' : b.classList.contains('shift') ? 'shift' : '') + arr.filter((o, j) => j < i && o.className === b.className).length;
  all.forEach((arr) => arr.forEach((b, i) => (b.dataset.key = keyOf(b, i, arr))));
  setX(x);
  if (mode === 'blink' && r.status !== 'new') {
    const after = $('body').querySelector('.blinkAfter');
    const show = () => { after.classList.toggle('hide', showBefore); $('now').textContent = showBefore ? '전 ' + sb.join('×') : '후 ' + sa.join('×'); };
    show();
    if (!paused) blinkTimer = setInterval(() => { showBefore = !showBefore; show(); }, 700);
  }
};
const setX = (v) => { x = Math.max(0, Math.min(100, v)); $('body').querySelectorAll('.stage').forEach((s) => s.style.setProperty('--x', x + '%')); };
const select = (id) => {
  cur = id ?? null;
  if (cur) try { history.replaceState(null, '', '#' + encodeURIComponent(cur)); } catch {}
  document.querySelectorAll('.item').forEach((e) => e.classList.toggle('sel', e.dataset.id === cur));
  document.querySelector('.item.sel')?.scrollIntoView({ block: 'nearest' });
  $('body').scrollTop = 0;
  $('err').hidden = true;
  render();
};
const move = (d) => { const items = visible(); const i = items.findIndex((r) => r.id === cur); if (items.length) select(items[Math.max(0, Math.min(items.length - 1, i + d))].id); };
const setMode = (m) => { if (m !== mode) paused = false; mode = store.uidiffMode = m; render(); };
$('list').onclick = (e) => { const it = e.target.closest('.item'); if (it) select(it.dataset.id); };
$('q').oninput = renderList;
$('all').onclick = () => { showAll = !showAll; renderList(); };
document.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
$('boxes').onclick = () => { boxes = !boxes; render(); };
$('fit').onclick = () => { fit = !fit; render(); };
$('approve').onclick = () => {
  if (!cur || !host?.canApprove || sending) return;
  sending = cur;
  $('err').hidden = true;
  renderApprove(results.find((v) => v.id === cur));
  parent.postMessage({ uiDiffApprove: cur }, '*');
};
$('body').onclick = (e) => {
  const k = e.target.closest('.reg')?.dataset.box;
  if (k == null) return;
  if (!boxes) { boxes = true; render(); }
  const hits = [...$('body').querySelectorAll('.box[data-key="' + k + '"]')];
  hits[0]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  hits.forEach((b) => { b.classList.remove('flash'); void b.offsetWidth; b.classList.add('flash'); });
};
const drag = (e) => { const s = e.target.closest('.slider .stage'); if (!s || !(e.buttons & 1)) return; const b = s.getBoundingClientRect(); setX(((e.clientX - b.left) / b.width) * 100); };
$('body').addEventListener('pointerdown', (e) => { if (e.target.closest('.blink .stage')) { paused = !paused; render(); } else drag(e); });
$('body').addEventListener('pointermove', drag);
document.addEventListener('keydown', (e) => {
  if (e.target === $('q')) return e.key === 'Escape' && $('q').blur();
  if (e.target.closest?.('textarea,input')) return;
  const k = { ArrowDown: () => move(1), j: () => move(1), ArrowUp: () => move(-1), k: () => move(-1), 1: () => setMode('side'), 2: () => setMode('slider'), 3: () => setMode('blink'), 4: () => setMode('diff'), r: () => $('boxes').click(), f: () => $('fit').click(), a: () => $('all').click(), ArrowLeft: () => setX(x - 5), ArrowRight: () => setX(x + 5) }[e.key];
  if (k) { e.preventDefault(); k(); }
});
addEventListener('message', (e) => {
  const d = e.data;
  if (!d || typeof d !== 'object') return;
  if (d.uiDiffImage && d.data) {
    IMG[d.uiDiffImage] = d.data;
    document.querySelectorAll('img[data-img]').forEach((el) => el.dataset.img === d.uiDiffImage && (el.src = d.data));
  } else if (d.uiDiffHost) {
    host = d.uiDiffHost;
    renderList();
    renderApprove(results.find((v) => v.id === cur));
  } else if (d.uiDiffApproved) {
    host = { ...host, approved: d.uiDiffApproved };
    sending = null;
    renderList();
    renderApprove(results.find((v) => v.id === cur));
  } else if (d.uiDiffApproveError) {
    sending = null;
    $('err').textContent = d.uiDiffApproveError;
    $('err').hidden = false;
    renderApprove(results.find((v) => v.id === cur));
  }
});
const fromHash = decodeURIComponent(location.hash.slice(1));
if (results.some((r) => r.id === fromHash)) { cur = fromHash; showAll = results.find((r) => r.id === fromHash).status === 'same'; }
renderList();
render();
if (embed) parent.postMessage({ uiDiffReady: true }, '*');
</script></body></html>
`;

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const dir = resolve(process.argv[2] ?? '');
  if (!process.argv[2]) {
    console.error('usage: node report-html.mjs <ui-diff 출력 폴더>');
    process.exit(2);
  }
  const meta = readFileSync(join(dir, 'report.md'), 'utf8').split('\n')[1] ?? '';
  console.log(writeHtml(dir, JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8')), meta));
}
