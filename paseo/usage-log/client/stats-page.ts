/*
 * 사용 통계 화면의 HtmlFrame 문서. 데이터는 화면(stats-screen.tsx)이 RPC 로 받아 postMessage 로 넘긴다.
 * 페이지 → 화면: {type:"ready"} (뜰 때마다)
 * 화면 → 페이지: {type:"theme", dark, colors}, {type:"data", stats, loading}, {type:"loading"}, {type:"error", message}
 * 차트 규칙은 dataviz 스킬(얇은 막대·4px 둥근 끝·2px 틈·호버 툴팁·표 보기·범례, 계열 색 고정 순서)을 따른다.
 * 이 문자열은 String.raw 라 안에서 백틱과 달러-중괄호를 쓰지 않는다.
 */
export const STATS_PAGE = String.raw`<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<style>
:root {
  color-scheme: light;
  --page: #f9f9f9; --surface: #ffffff; --fg: #191919; --muted: #666666; --grid: #e7e7e7; --axis: #c2c2c2;
  --border: rgba(11,11,11,0.10); --hover: rgba(11,11,11,0.05); --accent: #257de0;
  --s1: #257de0; --s2: #f47230; --s3: #00b894; --s4: #f2a600; --s5: #ee7fac;
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --page: #0b0b0b; --surface: #191919; --fg: #efefef; --muted: #9c9c9c; --grid: #303030; --axis: #474747;
  --border: rgba(255,255,255,0.10); --hover: rgba(255,255,255,0.06); --accent: #338ced;
  --s1: #338ced; --s2: #e76624; --s3: #00a888; --s4: #d28e05; --s5: #e24d8b;
}
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--page); color: var(--fg); }
body { font: 13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
.wrap { padding: 12px 24px 56px; }
.source { color: var(--muted); font-size: 12px; margin-top: 40px; }
.status { color: var(--muted); }
.status:not(:empty) { margin-bottom: 16px; }
.body { transition: opacity .15s; }
body.loading .body { opacity: .5; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 24px; }
.tile .label { color: var(--muted); }
.tile .value { font-size: 24px; font-weight: 600; margin-top: 2px; }
.tile .note { color: var(--muted); font-size: 12px; }
h2 { font-size: 16px; font-weight: 600; margin: 40px 0 4px; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(max(420px, 40%), 100%), 1fr)); gap: 40px 48px; margin-top: 16px; }
.card { min-width: 0; }
.grid.first { margin-top: 32px; }
.card.wide { grid-column: 1 / -1; }
.card h3 { font-size: 14px; font-weight: 600; margin: 0; }
.card .desc { color: var(--muted); font-size: 12px; margin-top: 2px; }
.legend { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-top: 10px; color: var(--muted); font-size: 12px; }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.legend i { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
.legend i.line { height: 2px; width: 14px; border-radius: 1px; }
.chart { margin-top: 10px; position: relative; }
.chart svg { display: block; overflow: visible; }
.chart text { fill: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.chart text.value { fill: var(--fg); }
.chart path, .chart rect:not(.hit), .chart text, .chart line, .chart circle { pointer-events: none; }
.hit { fill: transparent; outline: none; cursor: default; }
.hit:hover, .hit:focus { fill: var(--hover); }
.empty { color: var(--muted); padding: 24px 0; }
details { margin-top: 10px; }
summary { color: var(--muted); cursor: pointer; font-size: 12px; }
table { border-collapse: collapse; width: 100%; margin-top: 8px; font-size: 12px; }
th, td { text-align: right; padding: 4px 8px; border-bottom: 1px solid var(--border); font-variant-numeric: tabular-nums; white-space: nowrap; }
.scroll { overflow-x: auto; }
th:first-child, td:first-child { text-align: left; }
th { color: var(--muted); font-weight: 500; }
th.msg, td.msg { text-align: left; white-space: normal; word-break: break-all; width: 100%; }
.tip { position: fixed; pointer-events: none; background: var(--surface); color: var(--fg); border: 1px solid var(--border);
  border-radius: 8px; padding: 8px 10px; font-size: 12px; box-shadow: 0 4px 16px rgba(0,0,0,.18); display: none; z-index: 10; min-width: 140px; }
.tip .t { color: var(--muted); margin-bottom: 4px; }
.tip .r { display: flex; align-items: center; gap: 8px; }
.tip .r b { font-weight: 600; margin-left: auto; padding-left: 12px; }
.tip .r i { width: 12px; height: 2px; border-radius: 1px; display: inline-block; }
.error { color: #dc3c3d; margin-top: 12px; }
@media (max-width: 600px) { .wrap { padding: 16px 12px 40px; } }
</style>
</head>
<body class="loading">
<div class="wrap">
  <div class="status" id="status">불러오는 중…</div>
  <div id="error" class="error" hidden></div>
  <div class="body" id="body"></div>
  <div class="source" id="source">Paseo 사용 기록과 Claude Code 대화 기록(~/.claude/projects)을 일 단위로 집계합니다.</div>
</div>
<div class="tip" id="tip"></div>
<script>
(function () {
  var NS = 'http://www.w3.org/2000/svg';
  var state = { stats: null };
  // 차트는 카드를 모두 붙여 grid 칸 폭이 정해진 뒤에 그린다(하나씩 붙이며 재면 auto-fit 이 앞 카드를 줄 전체 폭으로 잡는다).
  var queue = [];
  var tip = document.getElementById('tip');
  var WEEK = ['일', '월', '화', '수', '목', '금', '토'];

  function post(msg) { window.parent.postMessage(msg, '*'); }
  function h(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function s(tag, attrs, parent) { var e = document.createElementNS(NS, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; }
  function num(n) { return Math.round(n).toLocaleString('ko-KR'); }
  function compact(n) {
    var a = Math.abs(n);
    if (a >= 1e9) return (n / 1e9).toFixed(a >= 1e10 ? 0 : 1).replace(/\.0$/, '') + 'B';
    if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
    if (a >= 1e4) return (n / 1e3).toFixed(0) + 'K';
    return num(n);
  }
  function minutes(m) { m = Math.round(m); if (m < 60) return m + '분'; var hh = Math.floor(m / 60), mm = m % 60; return hh + '시간' + (mm ? ' ' + mm + '분' : ''); }
  function seconds(sec) { if (sec == null) return '—'; if (sec < 60) return sec + '초'; return minutes(sec / 60); }
  function dayShort(d) { var p = d.split('-'); return Number(p[1]) + '/' + Number(p[2]); }
  function dayLong(d) { var p = d.split('-'); var dt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])); return Number(p[1]) + '월 ' + Number(p[2]) + '일 (' + WEEK[dt.getDay()] + ')'; }
  function color(slot) { return 'var(--s' + slot + ')'; }

  function niceStep(v) { var p = Math.pow(10, Math.floor(Math.log10(v))); var r = v / p; return (r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10) * p; }
  function scaleMax(v, fixed) { if (fixed) return { max: fixed, step: fixed / 4 }; if (!(v > 0)) return { max: 4, step: 1 }; var step = niceStep(v / 4); if (step < 1) step = 1; return { max: Math.ceil(v / step) * step, step: step }; }

  function showTip(evt, title, rows) {
    tip.textContent = '';
    tip.appendChild(h('div', 't', title));
    rows.forEach(function (r) {
      var row = h('div', 'r');
      if (r.color) { var key = h('i'); key.style.background = r.color; row.appendChild(key); }
      row.appendChild(h('span', null, r.name));
      row.appendChild(h('b', null, r.value));
      tip.appendChild(row);
    });
    tip.style.display = 'block';
    var x, y;
    if (evt.clientX != null) { x = evt.clientX; y = evt.clientY; } else { var b = evt.target.getBoundingClientRect(); x = b.left + b.width / 2; y = b.top; }
    var w = tip.offsetWidth, ht = tip.offsetHeight;
    var left = x + 14 + w > window.innerWidth ? x - 14 - w : x + 14;
    var top = Math.min(Math.max(8, y - ht / 2), window.innerHeight - ht - 8);
    tip.style.left = Math.max(8, left) + 'px'; tip.style.top = top + 'px';
  }
  function hideTip() { tip.style.display = 'none'; }
  function hover(target, fn) {
    target.setAttribute('tabindex', '0');
    target.addEventListener('pointermove', function (e) { fn(e); });
    target.addEventListener('pointerleave', hideTip);
    target.addEventListener('focus', function (e) { fn(e); });
    target.addEventListener('blur', hideTip);
  }

  // 통째로 다시 그려도(폭 변화·새 데이터) 펼쳐 둔 「표로 보기」와 스크롤 위치를 그대로 둔다.
  function keepView(draw) {
    var open = Array.prototype.map.call(document.querySelectorAll('details'), function (d) { return d.open; });
    var y = window.scrollY;
    draw();
    Array.prototype.forEach.call(document.querySelectorAll('details'), function (d, i) { if (open[i]) d.open = true; });
    window.scrollTo(0, y);
  }

  function legend(parent, items, line) {
    if (items.length < 2) return;
    var l = h('div', 'legend');
    items.forEach(function (it) { var sp = h('span'); var k = h('i', line ? 'line' : null); k.style.background = it.color; sp.appendChild(k); sp.appendChild(document.createTextNode(it.name)); l.appendChild(sp); });
    parent.appendChild(l);
  }

  function table(parent, head, rows) {
    var d = h('details'); d.appendChild(h('summary', null, '표로 보기'));
    var t = h('table'), tr = h('tr');
    head.forEach(function (c) { tr.appendChild(h('th', null, c)); });
    t.appendChild(tr);
    rows.forEach(function (r) { var row = h('tr'); r.forEach(function (c) { row.appendChild(h('td', null, c)); }); t.appendChild(row); });
    var sc = h('div', 'scroll'); sc.appendChild(t); d.appendChild(sc); parent.appendChild(d);
  }

  function card(parent, title, desc, wide) {
    var c = h('div', 'card' + (wide ? ' wide' : ''));
    c.appendChild(h('h3', null, title));
    if (desc) c.appendChild(h('div', 'desc', desc));
    parent.appendChild(c);
    return c;
  }

  // 위가 둥근(4px) 막대. 바닥은 각지다.
  function topRounded(x, y, w, hgt, r) {
    r = Math.min(r, w / 2, hgt);
    return 'M' + x + ',' + (y + hgt) + 'V' + (y + r) + 'Q' + x + ',' + y + ' ' + (x + r) + ',' + y + 'H' + (x + w - r) + 'Q' + (x + w) + ',' + y + ' ' + (x + w) + ',' + (y + r) + 'V' + (y + hgt) + 'Z';
  }

  /** 세로 막대(쌓기). labels: x 칸 이름, series: [{name, color, values}], fmt: 값 표기. */
  function columns(parent, o) {
    var box = h('div', 'chart'); parent.appendChild(box);
    legend(parent, o.series, false);
    queue.push(function () { drawColumns(box, parent, o); });
  }
  function drawColumns(box, parent, o) {
    var W = Math.max(240, parent.clientWidth), H = o.height || 180;
    var n = o.labels.length;
    var totals = o.labels.map(function (_, i) { return o.series.reduce(function (a, sr) { return a + (sr.values[i] || 0); }, 0); });
    var sc = scaleMax(Math.max.apply(null, totals.concat([0])));
    var fmt = o.fmt || compact;
    var left = Math.max(28, String(fmt(sc.max)).length * 7 + 10), right = 4, top = 8, bottom = 28;
    var pw = W - left - right, ph = H - top - bottom;
    var svg = s('svg', { width: W, height: H, role: 'img', 'aria-label': o.aria || '' }, box);
    for (var v = 0; v <= sc.max + 1e-9; v += sc.step) {
      var y = top + ph - (v / sc.max) * ph;
      if (v > 0) s('line', { x1: left, x2: left + pw, y1: y, y2: y, stroke: 'var(--grid)', 'stroke-width': 1 }, svg);
      s('text', { x: left - 6, y: y + 4, 'text-anchor': 'end' }, svg).textContent = fmt(v);
    }
    var band = pw / n, bw = Math.max(2, Math.min(24, band * 0.62));
    var every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(pw / (o.labelWidth || 40)))));
    for (var i = 0; i < n; i++) {
      var x = left + band * i + (band - bw) / 2, base = top + ph;
      var segs = [];
      o.series.forEach(function (sr) { var val = sr.values[i] || 0; if (val > 0) segs.push({ val: val, color: sr.color }); });
      segs.forEach(function (sg, k) {
        var hh = (sg.val / sc.max) * ph;
        var gap = k > 0 ? 2 : 0;
        var drawH = Math.max(1, hh - gap);
        var yTop = base - hh;
        if (k === segs.length - 1) s('path', { d: topRounded(x, yTop, bw, drawH, 4), fill: sg.color }, svg);
        else s('rect', { x: x, y: yTop, width: bw, height: drawH, fill: sg.color }, svg);
        base -= hh;
      });
      if (i % every === 0) s('text', { x: left + band * i + band / 2, y: H - 4, 'text-anchor': 'middle' }, svg).textContent = o.short ? o.short(o.labels[i]) : o.labels[i];
    }
    s('line', { x1: left, x2: left + pw, y1: top + ph, y2: top + ph, stroke: 'var(--axis)', 'stroke-width': 1 }, svg);
    for (var j = 0; j < n; j++) (function (j) {
      var hit = s('rect', { class: 'hit', x: left + band * j, y: top, width: band, height: ph, 'aria-label': o.labels[j] }, svg);
      svg.insertBefore(hit, svg.firstChild);
      hover(hit, function (e) {
        var rows = o.series.map(function (sr) { return { name: sr.name, value: fmt(sr.values[j] || 0), color: sr.color }; });
        if (o.series.length > 1) rows.push({ name: '합계', value: fmt(totals[j]) });
        if (o.extra) rows = rows.concat(o.extra(j));
        showTip(e, o.long ? o.long(o.labels[j]) : o.labels[j], rows);
      });
    })(j);
  }

  /** 가로 막대(한 계열). 끝에 값 하나. */
  function bars(parent, o) {
    var box = h('div', 'chart'); parent.appendChild(box);
    queue.push(function () { drawBars(box, parent, o); });
  }
  function drawBars(box, parent, o) {
    var W = Math.min(1200, Math.max(240, parent.clientWidth)), row = 28, labelW = Math.min(150, W * 0.36), valueW = 84;
    var H = o.rows.length * row + 4;
    var max = Math.max.apply(null, o.rows.map(function (r) { return r.value; }).concat([1]));
    var pw = W - labelW - valueW;
    var svg = s('svg', { width: W, height: H, role: 'img', 'aria-label': o.aria || '' }, box);
    o.rows.forEach(function (r, i) {
      var y = i * row + 4, w = (r.value / max) * pw;
      var hit = s('rect', { class: 'hit', x: 0, y: y - 2, width: W, height: row, 'aria-label': r.label }, svg);
      var lab = s('text', { x: labelW - 10, y: y + 14, 'text-anchor': 'end' }, svg); lab.textContent = r.label;
      if (w > 0) s('path', { d: 'M' + labelW + ',' + (y + 4) + 'H' + (labelW + w - Math.min(4, w)) + 'Q' + (labelW + w) + ',' + (y + 4) + ' ' + (labelW + w) + ',' + (y + 4 + Math.min(4, w)) + 'V' + (y + 18 - Math.min(4, w)) + 'Q' + (labelW + w) + ',' + (y + 18) + ' ' + (labelW + w - Math.min(4, w)) + ',' + (y + 18) + 'H' + labelW + 'Z', fill: color(1) }, svg);
      var val = s('text', { x: labelW + w + 6, y: y + 15, class: 'value' }, svg); val.textContent = o.fmt(r.value);
      hover(hit, function (e) { showTip(e, r.label, o.tip(r)); });
    });
    s('line', { x1: labelW, x2: labelW, y1: 0, y2: H, stroke: 'var(--axis)', 'stroke-width': 1 }, svg);
  }

  /** 시간 축 꺾은선. series: [{name, color, points: [[t, v]]}], y 는 0~yMax. */
  function lines(parent, o) {
    var box = h('div', 'chart'); parent.appendChild(box);
    legend(parent, o.series, true);
    queue.push(function () { drawLines(box, parent, o); });
  }
  function drawLines(box, parent, o) {
    var W = Math.max(240, parent.clientWidth), H = 180, left = 40, right = 72, top = 8, bottom = 22;
    var pw = W - left - right, ph = H - top - bottom;
    var all = [];
    o.series.forEach(function (sr) { sr.points.forEach(function (p) { all.push(p[0]); }); });
    var t0 = Math.min.apply(null, all), t1 = Math.max.apply(null, all);
    if (t1 === t0) t1 = t0 + 3600000;
    var X = function (t) { return left + ((t - t0) / (t1 - t0)) * pw; };
    var Y = function (v) { return top + ph - (v / o.yMax) * ph; };
    var svg = s('svg', { width: W, height: H, role: 'img', 'aria-label': o.aria || '' }, box);
    for (var v = 0; v <= o.yMax; v += o.yMax / 4) {
      if (v > 0) s('line', { x1: left, x2: left + pw, y1: Y(v), y2: Y(v), stroke: 'var(--grid)', 'stroke-width': 1 }, svg);
      s('text', { x: left - 6, y: Y(v) + 4, 'text-anchor': 'end' }, svg).textContent = v + '%';
    }
    s('line', { x1: left, x2: left + pw, y1: Y(0), y2: Y(0), stroke: 'var(--axis)', 'stroke-width': 1 }, svg);
    var tl = function (t) { var d = new Date(t); return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
    [t0, (t0 + t1) / 2, t1].forEach(function (t, k) { s('text', { x: X(t), y: H - 6, 'text-anchor': k === 0 ? 'start' : k === 2 ? 'end' : 'middle' }, svg).textContent = tl(t); });
    var ends = [];
    o.series.forEach(function (sr) {
      if (!sr.points.length) return;
      var d = sr.points.map(function (p, i) { return (i ? 'L' : 'M') + X(p[0]) + ',' + Y(p[1]); }).join('');
      s('path', { d: d, fill: 'none', stroke: sr.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
      var last = sr.points[sr.points.length - 1];
      s('circle', { cx: X(last[0]), cy: Y(last[1]), r: 4, fill: sr.color, stroke: 'var(--page)', 'stroke-width': 2 }, svg);
      ends.push({ y: Y(last[1]), x: X(last[0]), text: sr.name + ' ' + last[1] + '%' });
    });
    // 끝 라벨은 서로 떨어져 있을 때만 단다(붙으면 범례와 툴팁에 맡긴다).
    var apart = ends.every(function (a, i) { return ends.every(function (b, j) { return i === j || Math.abs(a.y - b.y) >= 14; }); });
    if (apart) ends.forEach(function (e) { s('text', { x: e.x + 8, y: e.y + 4, class: 'value' }, svg).textContent = e.text; });
    var cross = s('line', { x1: 0, x2: 0, y1: top, y2: top + ph, stroke: 'var(--axis)', 'stroke-width': 1, visibility: 'hidden' }, svg);
    var hit = s('rect', { class: 'hit', x: left, y: top, width: pw, height: ph, 'aria-label': o.aria || '' }, svg);
    hit.style.fill = 'transparent';
    var times = all.slice().sort(function (a, b) { return a - b; });
    hover(hit, function (e) {
      var t = t1;
      if (e.clientX != null) { var b = svg.getBoundingClientRect(); var target = t0 + ((e.clientX - b.left - left) / pw) * (t1 - t0); t = times.reduce(function (best, x) { return Math.abs(x - target) < Math.abs(best - target) ? x : best; }, times[0]); }
      cross.setAttribute('x1', X(t)); cross.setAttribute('x2', X(t)); cross.setAttribute('visibility', 'visible');
      var rows = o.series.map(function (sr) { var at = null; sr.points.forEach(function (p) { if (p[0] <= t) at = p[1]; }); return { name: sr.name, value: at == null ? '—' : at + '%', color: sr.color }; });
      showTip(e, tl(t), rows);
    });
    hit.addEventListener('pointerleave', function () { cross.setAttribute('visibility', 'hidden'); });
  }

  function tile(parent, label, value, note) {
    var t = h('div', 'tile'); t.appendChild(h('div', 'label', label)); t.appendChild(h('div', 'value', value)); if (note) t.appendChild(h('div', 'note', note)); parent.appendChild(t);
  }
  function sum(arr, f) { return arr.reduce(function (a, x) { return a + f(x); }, 0); }

  var FAMILIES = [['opus', 'Opus', 1], ['sonnet', 'Sonnet', 2], ['haiku', 'Haiku', 3], ['fable', 'Fable', 4]];
  function family(model) { for (var i = 0; i < FAMILIES.length; i++) if (model.indexOf(FAMILIES[i][0]) >= 0) return FAMILIES[i]; return ['other', '그 외', 5]; }
  function processed(t) { return t.input + t.cacheWrite + t.output; }

  function render() {
    var st = state.stats, body = document.getElementById('body');
    body.textContent = ''; hideTip();
    queue = [];
    if (!st) return;
    var days = st.days, n = days.length;
    document.getElementById('source').textContent = 'Paseo 사용 기록(' + st.logDir + ')과 Claude Code 대화 기록(~/.claude/projects)을 일 단위로 집계합니다.';
    var axis = { labels: days, short: dayShort, long: dayLong };
    var before = st.logFrom && days[0] < st.logFrom ? ' 사용 기록은 ' + dayLong(st.logFrom) + '부터 있습니다.' : '';

    var sessDaily = st.sessions.daily, errDaily = st.errors.daily;
    var tokensByDay = st.claude.daily.map(function (d) { return Object.keys(d).reduce(function (a, m) { return a + processed(d[m]); }, 0); });
    var tiles = h('div', 'tiles'); body.appendChild(tiles);
    tile(tiles, '앱 활동 시간', minutes(sum(st.screens, function (x) { return x.activeMin; })), '30초마다 입력이 있었던 구간');
    tile(tiles, '새 세션', num(sum(sessDaily, function (d) { return d.top + d.sub; })), '하위 ' + num(sum(sessDaily, function (d) { return d.sub; })) + '개 포함');
    tile(tiles, '턴', num(sum(sessDaily, function (d) { return d.turns; })), '중앙값 ' + seconds(st.sessions.turnMedianSec));
    tile(tiles, '오류', num(sum(errDaily, function (d) { return d.app + d.console + d.turnLimit + d.turnOther; })), '한도 도달 ' + num(sum(errDaily, function (d) { return d.turnLimit; })) + '건 포함');
    tile(tiles, 'Claude 처리 토큰', compact(sum(tokensByDay, function (x) { return x; })), '입력+캐시 쓰기+출력');

    // 화면
    var g1 = h('div', 'grid first'); body.appendChild(g1);
    var c1 = card(g1, '화면별 활동 시간', '그 화면에서 입력이 있었던 30초 구간의 합입니다. 툴팁·표에 들어간 횟수가 있습니다.' + before, true);
    if (st.screens.length) {
      // 1분도 쓰지 않은 화면은 한 줄로 접는다(화면마다의 값은 툴팁·표에 있다).
      var little = st.screens.filter(function (x) { return Math.round(x.activeMin) < 1; });
      if (little.length < 2) little = [];
      var rows = st.screens.filter(function (x) { return little.indexOf(x) < 0; }).map(function (x) { return { label: x.label, value: x.activeMin, visits: x.visits }; });
      if (little.length) rows.push({ label: '그 밖 ' + little.length + '개', value: sum(little, function (x) { return x.activeMin; }), little: little });
      bars(c1, { rows: rows, fmt: function (v) { return v > 0 && v < 1 ? '1분 미만' : minutes(v); }, aria: '화면별 활동 시간',
        tip: function (r) { if (r.little) return r.little.map(function (x) { return { name: x.label, value: num(x.visits) + '번' }; }); return [{ name: '활동 시간', value: minutes(r.value) }, { name: '들어간 횟수', value: num(r.visits) + '번' }]; } });
      table(c1, ['화면', '활동 시간', '들어간 횟수'], st.screens.map(function (x) { return [x.label, minutes(x.activeMin), num(x.visits)]; }));
    } else c1.appendChild(h('div', 'empty', '이 기간에 앱 기록이 없습니다.'));

    // 오류
    body.appendChild(h('h2', null, '오류 추이'));
    var g2 = h('div', 'grid'); body.appendChild(g2);
    var c2 = card(g2, '일별 오류', '앱 JS 오류·console.error 와 실패로 끝난 세션 턴입니다.' + before);
    var errSeries = [
      { name: '앱 JS 오류', color: color(1), values: errDaily.map(function (d) { return d.app; }) },
      { name: 'console.error', color: color(2), values: errDaily.map(function (d) { return d.console; }) },
      { name: '턴 실패(사용 한도)', color: color(3), values: errDaily.map(function (d) { return d.turnLimit; }) },
      { name: '턴 실패(그 외)', color: color(4), values: errDaily.map(function (d) { return d.turnOther; }) },
    ];
    columns(c2, Object.assign({ series: errSeries, aria: '일별 오류' }, axis));
    table(c2, ['날짜'].concat(errSeries.map(function (x) { return x.name; })), days.map(function (d, i) { return [d].concat(errSeries.map(function (x) { return num(x.values[i]); })); }));
    var c3 = card(g2, '200ms 넘는 긴 작업', '앱 화면이 멈칫한 횟수입니다.' + before);
    var longSeries = [{ name: '긴 작업', color: color(1), values: errDaily.map(function (d) { return d.longtask; }) }];
    columns(c3, Object.assign({ series: longSeries, aria: '일별 긴 작업' }, axis));
    table(c3, ['날짜', '긴 작업'], days.map(function (d, i) { return [d, num(errDaily[i].longtask)]; }));
    var c4 = card(g2, '자주 난 오류', '같은 꼴 메시지끼리 묶었습니다(긴 숫자·id 는 # 와 … 로 바꿈).', true);
    if (st.errors.top.length) {
      var t = h('table'), hr = h('tr');
      ['출처', '메시지', '횟수', '마지막'].forEach(function (c) { hr.appendChild(h('th', c === '메시지' ? 'msg' : null, c)); });
      t.appendChild(hr);
      st.errors.top.forEach(function (e) {
        var r = h('tr'); r.appendChild(h('td', null, e.source)); r.appendChild(h('td', 'msg', e.message)); r.appendChild(h('td', null, num(e.count)));
        var d = new Date(e.last); r.appendChild(h('td', null, (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')));
        t.appendChild(r);
      });
      var wrap = h('div', 'scroll'); wrap.appendChild(t); c4.appendChild(wrap);
    } else c4.appendChild(h('div', 'empty', '이 기간에 오류가 없습니다.'));

    // 세션
    body.appendChild(h('h2', null, '세션'));
    var g3 = h('div', 'grid'); body.appendChild(g3);
    var who = [{ key: 'top', name: '최상위', color: color(1) }, { key: 'sub', name: '하위', color: color(2) }];
    var c5 = card(g3, '일별 새 세션', '만들어진 에이전트 세션 수입니다.' + before);
    var sesSeries = who.map(function (w) { return { name: w.name, color: w.color, values: sessDaily.map(function (d) { return d[w.key]; }) }; });
    columns(c5, Object.assign({ series: sesSeries, aria: '일별 새 세션' }, axis));
    table(c5, ['날짜', '최상위', '하위'], days.map(function (d, i) { return [d, num(sessDaily[i].top), num(sessDaily[i].sub)]; }));
    var c6 = card(g3, '일별 턴', '시작된 세션 턴 수입니다.' + before);
    columns(c6, Object.assign({ series: [{ name: '턴', color: color(1), values: sessDaily.map(function (d) { return d.turns; }) }], aria: '일별 턴' }, axis));
    table(c6, ['날짜', '턴'], days.map(function (d, i) { return [d, num(sessDaily[i].turns)]; }));
    var c7 = card(g3, '세션 길이', '만든 때부터 닫거나 보관할 때까지입니다. 중앙값 ' + (st.sessions.medianMin == null ? '—' : minutes(st.sessions.medianMin)) + ', 아직 열린 세션 ' + num(st.sessions.open) + '개는 빠졌습니다.');
    var lenSeries = who.map(function (w) { return { name: w.name, color: w.color, values: st.sessions.length.map(function (b) { return b[w.key]; }) }; });
    columns(c7, { labels: st.sessions.length.map(function (b) { return b.bucket; }), series: lenSeries, aria: '세션 길이 분포', labelWidth: 64, fmt: num });
    table(c7, ['길이', '최상위', '하위'], st.sessions.length.map(function (b) { return [b.bucket, num(b.top), num(b.sub)]; }));
    var c8 = card(g3, '턴 길이', '턴 시작부터 끝까지입니다. 중앙값 ' + seconds(st.sessions.turnMedianSec) + ', 90% 가 ' + seconds(st.sessions.turnP90Sec) + ' 안에 끝났습니다.');
    columns(c8, { labels: st.sessions.turnLength.map(function (b) { return b.bucket; }), series: [{ name: '턴', color: color(1), values: st.sessions.turnLength.map(function (b) { return b.count; }) }], aria: '턴 길이 분포', labelWidth: 64, fmt: num });
    table(c8, ['길이', '턴'], st.sessions.turnLength.map(function (b) { return [b.bucket, num(b.count)]; }));

    // Claude
    body.appendChild(h('h2', null, 'Claude 사용량'));
    var g4 = h('div', 'grid'); body.appendChild(g4);
    var fams = [];
    st.claude.models.forEach(function (m) { var f = family(m); if (!fams.some(function (x) { return x[0] === f[0]; })) fams.push(f); });
    fams.sort(function (a, b) { return a[2] - b[2]; });
    var famDay = function (i, key, pick) { var d = st.claude.daily[i]; return Object.keys(d).reduce(function (a, m) { return family(m)[0] === key ? a + pick(d[m]) : a; }, 0); };
    var c9 = card(g4, '일별 처리 토큰', 'Claude Code 대화 기록의 입력+캐시 쓰기+출력 토큰을 모델 계열별로 더했습니다. 캐시 읽기는 툴팁·표에 있습니다.', true);
    var tokSeries = fams.map(function (f) { return { name: f[1], color: color(f[2]), values: days.map(function (_, i) { return famDay(i, f[0], processed); }) }; });
    if (tokSeries.length) {
      columns(c9, Object.assign({ series: tokSeries, aria: '일별 처리 토큰', extra: function (i) { return [{ name: '캐시 읽기', value: compact(fams.reduce(function (a, f) { return a + famDay(i, f[0], function (t) { return t.cacheRead; }); }, 0)) }]; } }, axis));
      var head = ['날짜'];
      fams.forEach(function (f) { head.push(f[1] + ' 입력', f[1] + ' 캐시 쓰기', f[1] + ' 출력', f[1] + ' 캐시 읽기'); });
      table(c9, head, days.map(function (d, i) { var r = [d]; fams.forEach(function (f) { ['input', 'cacheWrite', 'output', 'cacheRead'].forEach(function (k) { r.push(num(famDay(i, f[0], function (t) { return t[k]; }))); }); }); return r; }));
    } else c9.appendChild(h('div', 'empty', '이 기간에 Claude Code 대화 기록이 없습니다.'));
    var c10 = card(g4, '사용률', '5시간·주간 한도 사용률(%)이 바뀐 시점입니다. claude-usage-labels 가 남깁니다.', true);
    var rate = st.claude.rate;
    var rateSeries = [
      { name: '5시간', color: color(1), points: rate.filter(function (r) { return r.fiveHour != null; }).map(function (r) { return [r.t, r.fiveHour]; }) },
      { name: '주간', color: color(2), points: rate.filter(function (r) { return r.weekly != null; }).map(function (r) { return [r.t, r.weekly]; }) },
    ].filter(function (x) { return x.points.length; });
    if (rateSeries.length) {
      lines(c10, { series: rateSeries, yMax: 100, aria: '사용률 추이' });
      table(c10, ['시각', '5시간', '주간'], rate.map(function (r) { var d = new Date(r.t); return [d.toLocaleString('ko-KR'), r.fiveHour == null ? '—' : r.fiveHour + '%', r.weekly == null ? '—' : r.weekly + '%']; }));
    } else c10.appendChild(h('div', 'empty', '이 기간에 사용률 기록이 없습니다. 사용률이 바뀔 때마다 쌓입니다.'));
    queue.splice(0).forEach(function (draw) { draw(); });
  }

  window.addEventListener('message', function (e) {
    if (e.source !== window.parent) return;
    var m = e.data || {};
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
      state.stats = m.stats;
      document.getElementById('error').hidden = true;
      document.body.classList.toggle('loading', Boolean(m.loading));
      document.getElementById('status').textContent = m.loading ? '새로 읽는 중…' : '';
      keepView(render);
    } else if (m.type === 'loading') {
      document.body.classList.add('loading');
      document.getElementById('status').textContent = m.slow ? 'Claude Code 대화 기록을 처음 읽는 중입니다(1분 안팎)…' : '불러오는 중…';
    } else if (m.type === 'error') {
      var er = document.getElementById('error'); er.hidden = false; er.textContent = '불러오지 못했습니다: ' + m.message;
      document.body.classList.remove('loading'); document.getElementById('status').textContent = '';
    }
  });

  var lastWidth = 0;
  new ResizeObserver(function () { var w = document.body.clientWidth; if (Math.abs(w - lastWidth) > 4) { lastWidth = w; hideTip(); keepView(render); } }).observe(document.body);
  post({ type: 'ready' });
})();
</script>
</body>
</html>`;
