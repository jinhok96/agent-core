/*
 * 자동 작업·루틴 달력의 HtmlFrame 문서. 데이터는 화면(run-calendar.tsx)이 RPC 로 받아 postMessage 로 넘긴다.
 * 페이지 → 화면: {type:"ready"} (뜰 때마다), {type:"range", from, to} (주가 바뀔 때), {type:"open", id} (실행을 누를 때)
 * 화면 → 페이지: {type:"theme", dark, colors}, {type:"data", from, to, data, loading}, {type:"loading"}, {type:"error", message}
 * 모양은 작업 × 요일 표다. 작업마다 한 줄, 요일마다 한 칸이고 칸에 그날 실행 시각과 결과를 글자(✓ 성공·✕ 실패…)로 적는다.
 * 실패가 있는 칸은 빨갛게 칠한다. 상태는 아이콘과 글자로 말하므로 색만으로 구분하지 않는다(dataviz: 상태색은 아이콘 + 라벨과 함께).
 * 칸의 실행 줄은 호버하면 툴팁으로 결과 한 줄을 보이고, 누르면 세션이나 로그로 간다. 아래 「실행 목록」이 표 보기다.
 * 이 문자열은 String.raw 라 안에서 백틱과 달러-중괄호를 쓰지 않는다.
 */
export const RUN_CALENDAR_PAGE = String.raw`<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<style>
:root {
  color-scheme: light;
  --page: #f9f9f9; --surface: #ffffff; --fg: #191919; --muted: #666666; --grid: #e7e7e7; --group: #f3f3f3;
  --border: rgba(11,11,11,0.10); --hover: rgba(11,11,11,0.05); --accent: #257de0; --today: rgba(37,125,224,0.07);
  --critbg: #fdecec; --critfg: #b42324; --ok: #006c10; --held: #8a5a00;
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --page: #0b0b0b; --surface: #191919; --fg: #efefef; --muted: #9c9c9c; --grid: #303030; --group: #222222;
  --border: rgba(255,255,255,0.10); --hover: rgba(255,255,255,0.06); --accent: #338ced; --today: rgba(51,140,237,0.12);
  --critbg: rgba(220,60,61,0.20); --critfg: #ff8a8a; --ok: #53c556; --held: #f2b84b;
}
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--page); color: var(--fg); }
body { font: 13px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
.wrap { padding: 4px 0 32px; }
.bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 12px; }
.btn { font: inherit; color: var(--fg); background: transparent; border: 1px solid var(--border); border-radius: 8px; padding: 5px 12px; cursor: pointer; }
.btn:hover { background: var(--hover); }
.range { font-size: 15px; font-weight: 600; margin-left: 6px; }
.sum { color: var(--muted); }
.sum .f { color: var(--critfg); font-weight: 600; }
.body { transition: opacity .15s; }
body.loading .body { opacity: .5; }
.tbl { overflow-x: auto; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; }
table { border-collapse: separate; border-spacing: 0; width: 100%; }
.tbl table { min-width: 920px; }
th, td { border-bottom: 1px solid var(--grid); border-left: 1px solid var(--grid); padding: 8px 10px; vertical-align: top; text-align: left; }
th:first-child, td:first-child { border-left: 0; }
.tbl th:first-child, .tbl td:first-child { position: sticky; left: 0; background: var(--surface); z-index: 1; }
tr:last-child td { border-bottom: 0; }
thead th { font-weight: 600; white-space: nowrap; }
thead th .t { display: block; color: var(--accent); font-size: 11px; font-weight: 500; }
td.job { width: 230px; min-width: 180px; }
.job .n { font-weight: 500; word-break: break-all; }
.job .c { color: var(--muted); font-size: 12px; }
.tbl tr.grp td { background: var(--group); color: var(--muted); font-size: 12px; font-weight: 600; padding: 5px 10px; }
.today { background: var(--today); }
td.cell { font-size: 12px; min-width: 100px; }
td.cell.failed { background: var(--critbg); }
.ln { display: flex; gap: 6px; align-items: baseline; white-space: nowrap; font-variant-numeric: tabular-nums; border-radius: 4px; padding: 1px 4px; margin: 0 -4px; outline: none; }
.ln.link { cursor: pointer; }
.ln.link:hover, .ln:focus-visible { background: var(--hover); }
.tm { color: var(--muted); }
.st { font-weight: 600; white-space: nowrap; }
.st.ok { color: var(--ok); }
.st.failed { color: var(--critfg); }
.st.running { color: var(--accent); }
.st.held { color: var(--held); }
.st.next, .st.approx { color: var(--muted); font-weight: 400; }
.none { color: var(--muted); }
details { margin-top: 16px; }
summary { color: var(--muted); cursor: pointer; font-size: 12px; }
.list { margin-top: 8px; font-size: 12px; }
.list td { font-variant-numeric: tabular-nums; white-space: nowrap; border-left: 0; padding: 5px 8px; }
.list th { color: var(--muted); font-weight: 500; border-left: 0; padding: 5px 8px; }
.list td.msg { white-space: normal; word-break: break-all; width: 100%; color: var(--muted); }
.list tr.link { cursor: pointer; }
.list tr.link:hover { background: var(--hover); }
.tip { position: fixed; pointer-events: none; background: var(--surface); color: var(--fg); border: 1px solid var(--border);
  border-radius: 8px; padding: 8px 10px; font-size: 12px; box-shadow: 0 4px 16px rgba(0,0,0,.18); display: none; z-index: 10; max-width: 360px; }
.tip .v { font-weight: 600; }
.tip .t { color: var(--muted); }
.tip .x { margin-top: 4px; word-break: break-all; }
.tip .h { color: var(--muted); margin-top: 4px; font-size: 11px; }
.error { color: var(--critfg); margin: 8px 0; }
</style>
</head>
<body class="loading">
<div class="wrap">
  <div class="bar">
    <button class="btn" id="prev" aria-label="지난주">‹</button>
    <button class="btn" id="today">이번 주</button>
    <button class="btn" id="next" aria-label="다음 주">›</button>
    <span class="range" id="range"></span>
    <span class="sum" id="sum">불러오는 중…</span>
  </div>
  <div id="error" class="error" hidden></div>
  <div class="body" id="body"></div>
</div>
<div class="tip" id="tip"></div>
<script>
(function () {
  var WEEK = ['일', '월', '화', '수', '목', '금', '토'];
  var SOURCE = { schedule: 'Paseo 예약 작업', heartbeat: '하트비트', launchd: 'launchd 작업', 'task-scheduler': '작업 스케줄러 작업' };
  var LABEL = { ok: '성공', failed: '실패', running: '실행 중', held: '보류', next: '예정', approx: '예정(짐작)' };
  var ICON = { ok: '✓', failed: '✕', running: '●', held: '‖', next: '○', approx: '○' };
  /** 이보다 자주 도는 작업은 칸에 실행마다 줄을 쓰지 않고 결과별 횟수로 적는다. */
  var FREQUENT_MS = 6 * 3600000;
  var state = { anchor: startOfWeek(new Date()), data: null, from: null, to: null };
  var tip = document.getElementById('tip');

  function post(msg) { window.parent.postMessage(msg, '*'); }
  function h(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function startOfWeek(d) { var x = startOfDay(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
  function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function hm(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function dayLabel(d) { return (d.getMonth() + 1) + '월 ' + d.getDate() + '일 (' + WEEK[d.getDay()] + ')'; }
  function duration(ms) { var sec = Math.round(ms / 1000); if (sec < 60) return sec + '초'; var m = Math.round(sec / 60); if (m < 60) return m + '분'; return Math.floor(m / 60) + '시간 ' + (m % 60) + '분'; }
  function every(ms) { var m = Math.round(ms / 60000); return m % 60 === 0 ? (m / 60) + '시간마다' : m + '분마다'; }
  function status(st) { return h('span', 'st ' + st, ICON[st] + ' ' + LABEL[st]); }

  function requestRange() {
    state.from = state.anchor.toISOString(); state.to = addDays(state.anchor, 7).toISOString();
    document.body.classList.add('loading');
    var end = addDays(state.anchor, 6);
    document.getElementById('range').textContent = (state.anchor.getMonth() + 1) + '월 ' + state.anchor.getDate() + '일 – ' + (end.getMonth() !== state.anchor.getMonth() ? (end.getMonth() + 1) + '월 ' : '') + end.getDate() + '일';
    post({ type: 'range', from: state.from, to: state.to });
  }

  function laneOf(id) { var l = state.data.lanes; for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i]; return null; }
  function target(e) { return e.agentId ? (e.archived ? '누르면 대화 보기' : '누르면 세션으로 이동') : e.log ? '누르면 로그 보기' : null; }
  function eventTip(e) {
    var lane = laneOf(e.lane), at = new Date(e.at), rows = [];
    rows.push(['v', LABEL[e.state] + (e.end ? ' · ' + duration(new Date(e.end) - at) : '')]);
    rows.push(['t', (lane ? lane.name + ' · ' : '') + dayLabel(at) + ' ' + hm(at)]);
    if (e.state === 'approx' && lane && lane.intervalMs) rows.push(['t', '마지막 로그에서 ' + every(lane.intervalMs) + ' 더해 짐작한 시각입니다']);
    if (e.detail) rows.push(['x', e.detail]);
    var t = target(e); if (t) rows.push(['h', t]);
    return rows;
  }
  function showTip(evt, rows) {
    tip.textContent = '';
    rows.forEach(function (r) { tip.appendChild(h('div', r[0], r[1])); });
    tip.style.display = 'block';
    var x, y;
    if (evt.type === 'pointermove') { x = evt.clientX; y = evt.clientY; } else { var b = evt.target.getBoundingClientRect(); x = b.right; y = b.top + b.height / 2; }
    var w = tip.offsetWidth, ht = tip.offsetHeight;
    var left = x + 14 + w > window.innerWidth ? x - 14 - w : x + 14;
    var top = Math.min(Math.max(8, y - ht / 2), window.innerHeight - ht - 8);
    tip.style.left = Math.max(8, left) + 'px'; tip.style.top = top + 'px';
  }
  function hideTip() { tip.style.display = 'none'; }

  /** 칸 안 한 줄. 누를 실행(open)이 있으면 세션·로그로 간다. */
  function line(parts, rows, open) {
    var el = h('div', 'ln');
    parts.forEach(function (p) { el.appendChild(p); });
    el.tabIndex = 0;
    el.setAttribute('aria-label', rows.map(function (r) { return r[1]; }).join(', '));
    el.addEventListener('pointermove', function (evt) { showTip(evt, rows); });
    el.addEventListener('focus', function (evt) { showTip(evt, rows); });
    el.addEventListener('pointerleave', hideTip); el.addEventListener('blur', hideTip);
    if (open && target(open)) {
      el.classList.add('link'); el.setAttribute('role', 'button');
      el.addEventListener('click', function () { hideTip(); post({ type: 'open', id: open.id }); });
      el.addEventListener('keydown', function (k) { if (k.key === 'Enter' || k.key === ' ') { k.preventDefault(); hideTip(); post({ type: 'open', id: open.id }); } });
    }
    return el;
  }

  function fillCell(td, lane, evs) {
    if (!evs.length) { td.appendChild(h('span', 'none', '—')); return; }
    if (lane.intervalMs && lane.intervalMs < FREQUENT_MS) {
      ['failed', 'held', 'running', 'ok'].forEach(function (st) {
        var list = evs.filter(function (e) { return e.state === st; });
        if (!list.length) return;
        var last = list[list.length - 1];
        var rows = [['v', LABEL[st] + ' ' + list.length + '회'], ['t', lane.name + ' · ' + hm(new Date(list[0].at)) + (list.length > 1 ? '–' + hm(new Date(last.at)) : '')]];
        if (last.detail) rows.push(['x', '마지막: ' + last.detail]);
        if (target(last)) rows.push(['h', '누르면 마지막 실행 ' + target(last).replace('누르면 ', '')]);
        td.appendChild(line([status(st), h('span', null, list.length + '회')], rows, last));
      });
      evs.filter(function (e) { return e.state === 'next' || e.state === 'approx'; }).forEach(function (e) {
        td.appendChild(line([h('span', 'tm', hm(new Date(e.at))), status(e.state)], eventTip(e), null));
      });
      return;
    }
    var MAX = 4;
    evs.slice(0, MAX).forEach(function (e) { td.appendChild(line([h('span', 'tm', hm(new Date(e.at))), status(e.state)], eventTip(e), e)); });
    if (evs.length > MAX) {
      var rest = evs.slice(MAX);
      td.appendChild(line([h('span', 'tm', '+' + rest.length + '건')], rest.map(function (e) { return ['t', hm(new Date(e.at)) + ' ' + LABEL[e.state]]; }), null));
    }
  }

  function renderTable(body, data) {
    var from = new Date(state.from), now = new Date(data.now);
    var days = []; for (var i = 0; i < 7; i++) days.push(addDays(from, i));
    var wrap = h('div', 'tbl'), table = h('table'), thead = h('thead'), hr = h('tr');
    hr.appendChild(h('th', null, '작업'));
    days.forEach(function (d) {
      var th = h('th', sameDay(d, now) ? 'today' : null, d.getDate() + '일 ' + WEEK[d.getDay()]);
      if (sameDay(d, now)) th.appendChild(h('span', 't', '오늘'));
      hr.appendChild(th);
    });
    thead.appendChild(hr); table.appendChild(thead);
    var tbody = h('tbody'), last = null;
    data.lanes.forEach(function (lane) {
      if (lane.source !== last) {
        var g = h('tr', 'grp'), gd = h('td', null, SOURCE[lane.source]); gd.colSpan = 8; g.appendChild(gd); tbody.appendChild(g);
        last = lane.source;
      }
      var tr = h('tr'), job = h('td', 'job');
      job.appendChild(h('div', 'n', lane.name));
      job.appendChild(h('div', 'c', lane.cadence + (lane.note ? ' · ' + lane.note : '')));
      tr.appendChild(job);
      days.forEach(function (d) {
        var evs = data.events.filter(function (e) { return e.lane === lane.id && sameDay(new Date(e.at), d); });
        var failed = evs.some(function (e) { return e.state === 'failed'; });
        var td = h('td', 'cell' + (sameDay(d, now) ? ' today' : '') + (failed ? ' failed' : ''));
        fillCell(td, lane, evs);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody); wrap.appendChild(table); body.appendChild(wrap);
    if (!data.lanes.length) body.appendChild(h('div', 'none', '보일 작업이 없습니다'));
  }

  function renderList(body, data) {
    var past = data.events.filter(function (e) { return e.state !== 'next' && e.state !== 'approx'; });
    var det = h('details'); det.appendChild(h('summary', null, '실행 목록 (' + past.length + '건)'));
    var table = h('table', 'list'), head = h('tr');
    ['시각', '작업', '결과', '내용'].forEach(function (c) { head.appendChild(h('th', null, c)); });
    table.appendChild(head);
    past.slice().reverse().forEach(function (e) {
      var l = laneOf(e.lane), at = new Date(e.at), tr = h('tr');
      tr.appendChild(h('td', null, dayLabel(at) + ' ' + hm(at)));
      tr.appendChild(h('td', null, l ? l.name : e.lane));
      var st = h('td'); st.appendChild(status(e.state)); tr.appendChild(st);
      tr.appendChild(h('td', 'msg', e.detail || ''));
      if (target(e)) { tr.className = 'link'; tr.title = target(e); tr.addEventListener('click', function () { post({ type: 'open', id: e.id }); }); }
      table.appendChild(tr);
    });
    det.appendChild(table); body.appendChild(det);
  }

  function render() {
    var body = document.getElementById('body');
    body.textContent = ''; hideTip();
    var from = Date.parse(state.from), to = Date.parse(state.to);
    var data = { lanes: state.data.lanes, now: state.data.now, events: state.data.events.filter(function (e) { var t = Date.parse(e.at); return t >= from && t < to; }) };
    var runs = data.events.filter(function (e) { return e.state === 'ok' || e.state === 'failed' || e.state === 'running'; }).length;
    var fails = data.events.filter(function (e) { return e.state === 'failed'; }).length;
    var held = data.events.filter(function (e) { return e.state === 'held'; }).length;
    var sum = document.getElementById('sum'); sum.textContent = '실행 ' + runs + '건';
    if (fails) { sum.appendChild(document.createTextNode(' · ')); sum.appendChild(h('span', 'f', '실패 ' + fails + '건')); }
    if (held) sum.appendChild(document.createTextNode(' · 보류 ' + held + '건'));
    renderTable(body, data);
    renderList(body, data);
  }

  function shift(n) { state.anchor = addDays(state.anchor, 7 * n); requestRange(); }
  document.getElementById('prev').addEventListener('click', function () { shift(-1); });
  document.getElementById('next').addEventListener('click', function () { shift(1); });
  document.getElementById('today').addEventListener('click', function () { state.anchor = startOfWeek(new Date()); requestRange(); });

  window.addEventListener('message', function (event) {
    var m = event.data; if (!m || typeof m !== 'object') return;
    if (m.type === 'theme') {
      document.documentElement.setAttribute('data-theme', m.dark ? 'dark' : 'light');
      var c = m.colors || {}, root = document.documentElement.style;
      if (c.page) root.setProperty('--page', c.page);
      if (c.surface) root.setProperty('--surface', c.surface);
      if (c.fg) root.setProperty('--fg', c.fg);
      if (c.muted) root.setProperty('--muted', c.muted);
      if (c.border) root.setProperty('--border', c.border);
      if (c.accent) root.setProperty('--accent', c.accent);
    } else if (m.type === 'data') {
      if (m.from !== state.from || m.to !== state.to) return; // 앞 주의 늦은 응답
      document.getElementById('error').hidden = true;
      state.data = m.data;
      document.body.classList.toggle('loading', !!m.loading);
      render();
    } else if (m.type === 'loading') {
      document.body.classList.add('loading');
    } else if (m.type === 'error') {
      document.body.classList.remove('loading');
      var err = document.getElementById('error'); err.hidden = false; err.textContent = '달력을 못 읽었습니다: ' + m.message;
    }
  });

  post({ type: 'ready' });
  requestRange();
})();
</script>
</body>
</html>`;
