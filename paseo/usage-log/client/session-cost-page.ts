// 「사용 통계」 화면 「세션 비용」 탭의 HtmlFrame 안 페이지. 차트는 dataviz 스킬 규칙(기본 팔레트·마크 규격·표 보기·호버)을 따른다.
// 호스트와는 postMessage 로만 주고받는다.
//   페이지 → 호스트: {type:"ready"} · {type:"open", agentId}
//   호스트 → 페이지: {type:"theme", dark, colors} · {type:"loading"} · {type:"data", days, sessions, unpriced}
// 템플릿 문자열이라 이 안의 스크립트는 백틱과 달러-중괄호를 쓰지 않는다.
export const SESSION_COST_PAGE = String.raw`<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<style>
:root {
  color-scheme: light;
  --surface: #ffffff; --plane: #f9f9f9; --ink: #191919; --ink-2: #666666;
  --grid: #e7e7e7; --axis: #c2c2c2; --ring: rgba(11,11,11,0.10); --gray: #b0b0b0;
  --s1: #257de0; --s2: #f47230; --s3: #00b894; --s4: #f2a600;
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --surface: #191919; --plane: #0b0b0b; --ink: #efefef; --ink-2: #9c9c9c;
  --grid: #303030; --axis: #474747; --ring: rgba(255,255,255,0.10); --gray: #666666;
  --s1: #338ced; --s2: #e76624; --s3: #00a888; --s4: #d28e05;
}
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--surface); color: var(--ink); font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
body { padding: 0 24px 48px; }
.wrap { display: flex; flex-direction: column; gap: 32px; }
.filters { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; position: sticky; top: 0; z-index: 2; background: var(--surface); padding: 8px 0; }
select { max-width: 100%; font: inherit; color: var(--ink); background: var(--surface); border: 1px solid var(--ring); border-radius: 8px; padding: 5px 8px; }
.spacer { flex: 1; }
.note { color: var(--ink-2); font-size: 12px; }
.content { display: flex; flex-direction: column; gap: 40px; transition: opacity .15s; }
.content.loading { opacity: .5; }
.hero { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 24px 40px; }
.hero .big .label { color: var(--ink-2); }
.hero .big .value { font-size: 52px; font-weight: 600; line-height: 1.05; }
.tiles { display: flex; flex-wrap: wrap; gap: 16px 32px; }
.tile .label { color: var(--ink-2); font-size: 13px; }
.tile .value { font-size: 22px; font-weight: 600; }
.tile .sub { color: var(--ink-2); font-size: 12px; }
.charts { display: grid; gap: 40px 48px; grid-template-columns: repeat(auto-fit, minmax(min(420px, 100%), 1fr)); }
.charts > * { min-width: 0; }
.sections { display: flex; flex-direction: column; gap: 40px; }
section h2 { font-size: 15px; font-weight: 600; margin: 0; }
section .desc { color: var(--ink-2); font-size: 12px; margin: 2px 0 12px; }
.legend { display: flex; flex-wrap: wrap; gap: 4px 14px; color: var(--ink-2); font-size: 12px; margin-bottom: 8px; }
.seg-bar + .legend { margin: 10px 0 0; }
.legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 6px; vertical-align: -1px; }
svg { display: block; overflow: visible; }
svg text { fill: var(--ink-2); font-size: 11px; font-variant-numeric: tabular-nums; }
svg .val { fill: var(--ink); }
svg .mark { cursor: default; }
svg .mark:hover, svg .mark:focus { opacity: .8; outline: none; }
details { margin-top: 8px; }
summary { color: var(--ink-2); font-size: 12px; cursor: pointer; }
table { border-collapse: collapse; width: 100%; font-size: 12px; font-variant-numeric: tabular-nums; }
th, td { text-align: right; padding: 5px 8px; border-bottom: 1px solid var(--grid); white-space: nowrap; }
th:first-child, td:first-child { text-align: left; }
th { color: var(--ink-2); font-weight: 500; }
th.sortable { cursor: pointer; }
th.sorted { color: var(--ink); font-weight: 600; }
.waste table { font-size: 13px; }
.waste td:first-child { white-space: normal; min-width: 220px; }
.waste .title { display: block; max-width: 420px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink); background: none; border: 0; padding: 0; font: inherit; text-align: left; cursor: pointer; }
.waste tr.open { cursor: pointer; }
.waste tr.open:hover { background: var(--plane); }
.waste .meta { color: var(--ink-2); font-size: 12px; }
.thin { display: flex; height: 6px; border-radius: 3px; overflow: hidden; gap: 2px; margin-top: 4px; width: 160px; }
.more { margin-top: 8px; background: none; border: 1px solid var(--ring); color: var(--ink); border-radius: 8px; padding: 5px 12px; font: inherit; cursor: pointer; }
.tip { position: fixed; pointer-events: none; z-index: 5; background: var(--plane); color: var(--ink); border: 1px solid var(--ring); border-radius: 8px; padding: 8px 10px; font-size: 12px; box-shadow: 0 4px 16px rgba(0,0,0,.12); display: none; max-width: 280px; }
.tip .h { color: var(--ink-2); margin-bottom: 4px; }
.tip .r { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
.tip .r b { font-weight: 600; min-width: 56px; }
.tip .k { display: inline-block; width: 12px; height: 2px; border-radius: 1px; }
.empty { color: var(--ink-2); padding: 24px 0; }
@media (max-width: 640px) {
  body { padding: 12px 12px 40px; }
  .hero .big .value { font-size: 44px; }
  .charts { grid-template-columns: 1fr; }
  .filters { position: static; }
}
</style>
</head>
<body>
<div class="wrap">
  <div class="filters" id="filters"></div>
  <div class="content" id="content"><div class="empty">불러오는 중…</div></div>
</div>
<div class="tip" id="tip" role="tooltip"></div>
<script>
(function () {
  var KINDS = [["top", "상위"], ["child", "하위"], ["auto", "자동"], ["outside", "Paseo 밖"]];
  var KIND_NAME = {}; KINDS.forEach(function (k) { KIND_NAME[k[0]] = k[1]; });
  var KIND_COLOR = { top: "var(--s1)", child: "var(--s2)", auto: "var(--s3)", outside: "var(--s4)" };
  var CTX_EDGES = [0, 50000, 100000, 150000, 200000, 250000, 300000, 350000, 400000, 500000];
  var S = { project: "", kind: "", sort: "over250Cost", limit: 10, data: null, loading: true };
  var tip = document.getElementById("tip");
  var SVGNS = "http://www.w3.org/2000/svg";

  function post(m) { window.parent.postMessage(m, "*"); }
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === "text") e.textContent = attrs[k];
      else if (k === "style") e.style.cssText = attrs[k];
      else if (k.indexOf("on") === 0) e.addEventListener(k.slice(2), attrs[k]);
      else e.setAttribute(k, attrs[k]);
    }
    (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return e;
  }
  function sv(tag, attrs, text) {
    var e = document.createElementNS(SVGNS, tag);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function usd(v) { return v >= 100 ? "$" + Math.round(v).toLocaleString("en-US") : "$" + v.toFixed(v >= 10 ? 1 : 2); }
  function compact(v) {
    if (v >= 1e9) return (v / 1e9).toFixed(1) + "B";
    if (v >= 1e6) return (v / 1e6).toFixed(1) + "M";
    if (v >= 1e4) return Math.round(v / 1e3) + "K";
    return Math.round(v).toLocaleString("en-US");
  }
  function ktok(v) { return Math.round(v / 1000) + "k"; }
  function dur(ms) {
    var m = Math.round(ms / 60000);
    if (m < 60) return m + "분";
    var h = Math.floor(m / 60);
    return h + "시간" + (m % 60 ? " " + (m % 60) + "분" : "");
  }
  function dayLabel(d) { var p = d.split("-"); return Number(p[1]) + "/" + Number(p[2]); }
  function dayKey(t) {
    var d = new Date(t);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function sum(list, f) { var s = 0; list.forEach(function (x) { s += f(x); }); return s; }
  // 눈금 4칸이 깔끔한 값이 되게 칸 크기부터 고른다(정수 축은 2.5 단계를 쓰지 않는다).
  function niceMax(v, int) {
    if (!(v > 0)) return int ? 4 : 1;
    var raw = v / 4, p = Math.pow(10, Math.floor(Math.log10(raw)));
    var steps = int ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10];
    for (var i = 0; i < steps.length; i++) {
      var step = steps[i] * p;
      if (int && step < 1) continue;
      if (step >= raw) return step * 4;
    }
    return 40 * p;
  }
  var measureCtx = document.createElement("canvas").getContext("2d");
  function fit(text, px) {
    measureCtx.font = "11px system-ui, -apple-system, sans-serif";
    if (measureCtx.measureText(text).width <= px) return text;
    var t = text;
    while (t.length > 1 && measureCtx.measureText(t + "…").width > px) t = t.slice(0, -1);
    return t + "…";
  }

  // ---------- 툴팁 ----------
  function showTip(ev, head, rows) {
    tip.textContent = "";
    tip.appendChild(el("div", { class: "h", text: head }));
    rows.forEach(function (r) {
      tip.appendChild(el("div", { class: "r" }, [
        r.color ? el("span", { class: "k", style: "background:" + r.color }) : null,
        el("b", { text: r.value }), el("span", { text: r.name })
      ]));
    });
    tip.style.display = "block";
    var x = ev.clientX, y = ev.clientY;
    if (x === undefined) { var b = ev.target.getBoundingClientRect(); x = b.left + b.width / 2; y = b.top; }
    var w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.max(4, Math.min(window.innerWidth - w - 4, x + 12)) + "px";
    tip.style.top = Math.max(4, y - h - 12) + "px";
  }
  function hideTip() { tip.style.display = "none"; }
  function hover(node, head, rows) {
    node.setAttribute("tabindex", "0");
    node.classList.add("mark");
    node.setAttribute("aria-label", head + ": " + rows.map(function (r) { return r.name + " " + r.value; }).join(", "));
    node.addEventListener("pointermove", function (e) { showTip(e, head, rows); });
    node.addEventListener("pointerleave", hideTip);
    node.addEventListener("focus", function (e) { showTip(e, head, rows); });
    node.addEventListener("blur", hideTip);
  }

  // 데이터 끝만 4px 둥글린 막대(밑변은 각짐)
  function barPath(x, y, w, h, round) {
    var r = round ? Math.min(4, w / 2, h) : 0;
    return "M" + x + "," + (y + h) + "V" + (y + r) + (r ? "Q" + x + "," + y + " " + (x + r) + "," + y : "") +
      "H" + (x + w - r) + (r ? "Q" + (x + w) + "," + y + " " + (x + w) + "," + (y + r) : "") + "V" + (y + h) + "Z";
  }
  function hbarPath(x, y, w, h) {
    var r = Math.min(4, h / 2, w);
    return "M" + x + "," + y + "H" + (x + w - r) + "Q" + (x + w) + "," + y + " " + (x + w) + "," + (y + r) +
      "V" + (y + h - r) + "Q" + (x + w) + "," + (y + h) + " " + (x + w - r) + "," + (y + h) + "H" + x + "Z";
  }

  function tableView(headers, rows) {
    return el("details", null, [el("summary", { text: "표로 보기" }), el("table", null, [
      el("thead", null, [el("tr", null, headers.map(function (h) { return el("th", { text: h }); }))]),
      el("tbody", null, rows.map(function (r) { return el("tr", null, r.map(function (c) { return el("td", { text: String(c) }); })); }))
    ])]);
  }
  function legend(items) {
    return el("div", { class: "legend" }, items.map(function (it) { return el("span", null, [el("i", { style: "background:" + it.color }), it.name]); }));
  }
  function section(title, desc, body, cls) {
    return el("section", cls ? { class: cls } : null, [el("h2", { text: title }), desc ? el("p", { class: "desc", text: desc }) : el("div", { style: "height:10px" })].concat(body));
  }

  // ---------- 세로 막대(쌓기) ----------
  // cats: [{key,label}], series: [{key,name,color}], value(cat, s) -> 수, refs: [{value,label}]
  function columns(o) {
    var holder = el("div");
    var draw = function () {
      holder.textContent = "";
      var W = Math.max(260, holder.clientWidth || 600), H = o.height || 200, L = 44, R = 8, T = 14, B = 22;
      var totals = o.cats.map(function (c) { return sum(o.series, function (s) { return o.value(c, s) || 0; }); });
      var max = niceMax(Math.max.apply(null, totals.concat([0])), o.int);
      var svg = sv("svg", { width: W, height: H + T + B, role: "img", "aria-label": o.title });
      var pw = W - L - R, ph = H, band = pw / o.cats.length, bw = Math.min(24, band * 0.62);
      for (var i = 0; i <= 4; i++) {
        var y = T + ph - (ph * i) / 4;
        svg.appendChild(sv("line", { x1: L, x2: L + pw, y1: y, y2: y, stroke: i ? "var(--grid)" : "var(--axis)", "stroke-width": 1 }));
        svg.appendChild(sv("text", { x: L - 6, y: y + 4, "text-anchor": "end" }, o.fmtAxis(max * i / 4)));
      }
      var lastLabel = -1e9;
      o.cats.forEach(function (c, ci) {
        var x = L + band * ci + (band - bw) / 2, base = T + ph;
        // 그려질 만큼 큰 조각만 쌓아야 맨 위 조각의 둥근 끝과 2px 간격이 맞는다.
        var segs = o.series.map(function (s) { return { s: s, v: o.value(c, s) || 0 }; }).filter(function (p) { return (p.v / max) * ph >= 3; });
        var g = sv("g", {});
        segs.forEach(function (p, pi) {
          // 아래 조각과의 사이에 2px 바탕 간격을 둔다.
          var h = (p.v / max) * ph, top = base - h, segH = h - (pi ? 2 : 0);
          var fill = typeof o.color === "function" ? o.color(c, p.s) : p.s.color;
          if (segH > 0.5) g.appendChild(sv("path", { d: barPath(x, top, bw, segH, pi === segs.length - 1), fill: fill }));
          base = top;
        });
        var hit = sv("rect", { x: L + band * ci, y: T, width: band, height: ph, fill: "transparent" });
        g.appendChild(hit);
        hover(g, c.label, o.series.map(function (s) {
          return { name: s.name, value: o.fmt(o.value(c, s) || 0), color: typeof o.color === "function" ? o.color(c, s) : s.color };
        }).concat(o.series.length > 1 ? [{ name: "합계", value: o.fmt(totals[ci]) }] : []));
        svg.appendChild(g);
        // 눈금 이름은 앞 이름과 40px 넘게 떨어질 때만 적는다. edgeLabels 는 구간 왼쪽 끝(경계값)에 적는다.
        var lx = o.edgeLabels ? L + band * ci : L + band * ci + band / 2;
        if (lx - lastLabel >= 40) {
          svg.appendChild(sv("text", { x: lx, y: T + ph + 16, "text-anchor": o.edgeLabels && ci === 0 ? "start" : "middle" }, c.short || c.label));
          lastLabel = lx;
        }
      });
      (o.refs || []).forEach(function (r) {
        var x = r.x !== undefined ? L + band * r.x : null;
        if (x !== null) {
          svg.appendChild(sv("line", { x1: x, x2: x, y1: T - 6, y2: T + ph, stroke: "var(--ink-2)", "stroke-width": 1.5, "stroke-dasharray": "6 4" }));
          svg.appendChild(sv("text", { x: x + 4, y: T - 2 }, r.label));
        }
      });
      if (o.peakLabel) {
        var mi = totals.indexOf(Math.max.apply(null, totals));
        if (totals[mi] > 0) svg.appendChild(sv("text", { class: "val", x: L + band * mi + band / 2, y: T + ph - (totals[mi] / max) * ph - 5, "text-anchor": "middle" }, o.fmt(totals[mi])));
      }
      holder.appendChild(svg);
    };
    queue.push(draw);
    return holder;
  }

  // ---------- 가로 막대(순위) ----------
  function hbars(rows, fmt, color, unit) {
    var holder = el("div");
    var draw = function () {
      holder.textContent = "";
      if (!rows.length) { holder.appendChild(el("div", { class: "empty", text: "없음" })); return; }
      // 좁은 폭에서는 이름을 막대 위 줄로 올린다.
      var W = Math.max(260, holder.clientWidth || 600), narrow = W < 520, labelW = narrow ? 0 : Math.min(200, W * 0.34), valW = 84;
      var rowH = narrow ? 38 : 26, bh = 14, barY = narrow ? 18 : (rowH - bh) / 2;
      var max = Math.max.apply(null, rows.map(function (r) { return r.value; })) || 1;
      var svg = sv("svg", { width: W, height: rows.length * rowH, role: "img" });
      rows.forEach(function (r, i) {
        var y = i * rowH, w = Math.max(1, ((W - labelW - valW) * r.value) / max);
        svg.appendChild(sv("text", { x: 0, y: narrow ? y + 12 : y + rowH / 2 + 4 }, fit(r.name, narrow ? W : labelW - 8)));
        var g = sv("g", {});
        g.appendChild(sv("path", { d: hbarPath(labelW, y + barY, w, bh), fill: r.color || color }));
        g.appendChild(sv("rect", { x: 0, y: y, width: W, height: rowH, fill: "transparent" }));
        hover(g, r.name, [{ name: unit, value: fmt(r.value) }].concat(r.extra || []));
        svg.appendChild(g);
        svg.appendChild(sv("text", { class: "val", x: labelW + w + 6, y: y + barY + bh / 2 + 4 }, fmt(r.value)));
      });
      holder.appendChild(svg);
    };
    queue.push(draw);
    return holder;
  }

  // ---------- 굵은 분할 막대(한 전체를 나눔) ----------
  function tallSeg(parts, fmt) {
    var total = sum(parts, function (p) { return p.value; }) || 1;
    var bar = el("div", { class: "seg-bar", style: "display:flex;gap:2px;height:28px;width:100%" });
    parts.forEach(function (p) {
      if (p.value <= 0) return;
      var share = p.value / total;
      var block = el("div", { style: "flex:" + share + " 1 0;min-width:2px;background:" + p.color + ";border-radius:4px;display:flex;align-items:center;padding-left:8px;overflow:visible;color:" + (p.dark ? "#0b0b0b" : "#ffffff") + ";font-size:12px;font-weight:600" });
      if (share > 0.08) block.textContent = Math.round(share * 100) + "%";
      hover(block, p.name, [{ name: "비용", value: fmt(p.value) }, { name: "비중", value: Math.round(share * 1000) / 10 + "%" }]);
      bar.appendChild(block);
    });
    return [bar, legend(parts.map(function (p) { return { name: p.name, color: p.color }; }))];
  }

  var queue = [];
  function flush() { var q = queue; queue = []; q.forEach(function (f) { f(); redraws.push(f); }); }
  var redraws = [];
  var lastW = 0;
  new ResizeObserver(function () {
    var w = document.body.clientWidth;
    if (Math.abs(w - lastW) < 8) return;
    lastW = w;
    redraws.forEach(function (f) { f(); });
  }).observe(document.body);

  // ---------- 필터 ----------
  function filters() {
    var f = document.getElementById("filters");
    f.textContent = "";
    if (S.data) {
      var projects = {};
      S.data.sessions.forEach(function (s) { projects[s.project] = (projects[s.project] || 0) + sum(Object.values(s.byDay), function (d) { return d.cost; }); });
      var names = Object.keys(projects).sort(function (a, b) { return projects[b] - projects[a]; });
      // 기간을 줄여 고른 프로젝트가 목록에서 빠지면, 보이지 않는 필터가 남아 빈 표가 되지 않게 풀어 준다.
      if (S.project && names.indexOf(S.project) < 0) S.project = "";
      var ps = el("select", { "aria-label": "프로젝트", onchange: function (e) { S.project = e.target.value; render(); } },
        [el("option", { value: "", text: "모든 프로젝트" })].concat(names.map(function (n) { return el("option", { value: n, text: n }); })));
      ps.value = S.project;
      var ks = el("select", { "aria-label": "세션 종류", onchange: function (e) { S.kind = e.target.value; render(); } },
        [el("option", { value: "", text: "모든 종류" })].concat(KINDS.map(function (k) { return el("option", { value: k[0], text: k[1] }); })));
      ks.value = S.kind;
      f.appendChild(ps);
      f.appendChild(ks);
    }
    f.appendChild(el("div", { class: "spacer" }));
    f.appendChild(el("span", { class: "note", text: "비용은 API 가격 환산(구독 청구액 아님)" }));
  }

  // ---------- 세션 비용 탭 ----------
  function sessionsView(root) {
    var D = S.data, days = D.days;
    var list = D.sessions.filter(function (s) { return (!S.project || s.project === S.project) && (!S.kind || s.kind === S.kind); });
    var rows = list.map(function (s) {
      var ds = Object.values(s.byDay);
      var mainCalls = sum(ds, function (d) { return d.mainCalls; });
      return {
        s: s,
        cost: sum(ds, function (d) { return d.cost; }),
        over250Cost: sum(ds, function (d) { return d.over250Cost; }),
        keeperCost: sum(ds, function (d) { return d.keeperCost; }),
        keeperTurns: sum(ds, function (d) { return d.keeperTurns; }),
        activeMs: sum(ds, function (d) { return d.activeMs; }),
        openMs: Math.max(0, s.end - s.start),
        peak: Math.max.apply(null, ds.map(function (d) { return d.peak; }).concat([0])),
        avg: mainCalls ? sum(ds, function (d) { return d.ctxSum; }) / mainCalls : 0,
        compacts: s.compacts.length
      };
    });
    var total = sum(rows, function (r) { return r.cost; });
    var over = sum(rows, function (r) { return r.over250Cost; });
    var keeperCost = sum(rows, function (r) { return r.keeperCost; });
    var keeperTurns = sum(rows, function (r) { return r.keeperTurns; });
    var allCompacts = [].concat.apply([], list.map(function (s) { return s.compacts; }));
    var manual = allCompacts.filter(function (c) { return c.trigger === "manual"; }).length;
    var active = sum(rows, function (r) { return r.activeMs; });
    if (!list.length) { root.appendChild(el("div", { class: "empty", text: "이 조건에 맞는 세션이 없습니다." })); return; }

    root.appendChild(el("div", { class: "hero" }, [
      el("div", { class: "big" }, [el("div", { class: "label", text: "최근 " + days.length + "일 비용" }), el("div", { class: "value", text: usd(total) })]),
      el("div", { class: "tiles" }, [
        tile("세션", String(list.length) + "개", KINDS.map(function (k) { return k[1] + " " + list.filter(function (s) { return s.kind === k[0]; }).length; }).join(" · ")),
        tile("250k 초과 호출 비용", usd(over), total ? Math.round((over / total) * 100) + "% · compact 판단 구간을 넘긴 채 보낸 호출" : ""),
        tile("compact", allCompacts.length + "회", "수동 " + manual + " · 자동 " + (allCompacts.length - manual)),
        tile("keeper 핑", usd(keeperCost), keeperTurns + "턴"),
        tile("작업 시간", dur(active), "5분 넘게 끊긴 구간 제외")
      ])
    ]));

    var cats = days.map(function (d) { return { key: d, label: d, short: dayLabel(d) }; });
    var byDayKind = {};
    list.forEach(function (s) { Object.keys(s.byDay).forEach(function (d) {
      var k = d + "|" + s.kind; byDayKind[k] = (byDayKind[k] || 0) + s.byDay[d].cost;
    }); });
    var kindSeries = KINDS.filter(function (k) { return list.some(function (s) { return s.kind === k[0]; }); })
      .map(function (k) { return { key: k[0], name: k[1], color: KIND_COLOR[k[0]] }; });

    var waste = wasteTable(rows);
    var charts = el("div", { class: "charts" });
    charts.appendChild(section("일별 비용", "세션 종류별로 쌓음", [
      // 막대가 좁아 조각마다 이름을 달 수 없어, 범례에 이름과 기간 합계를 함께 적는다.
      kindSeries.length > 1 ? legend(kindSeries.map(function (k) {
        return { name: k.name + " " + usd(sum(days, function (d) { return byDayKind[d + "|" + k.key] || 0; })), color: k.color };
      })) : null,
      columns({ title: "일별 비용", cats: cats, series: kindSeries, value: function (c, s) { return byDayKind[c.key + "|" + s.key]; }, fmt: usd, fmtAxis: function (v) { return "$" + compact(v); }, peakLabel: true }),
      tableView(["날짜"].concat(kindSeries.map(function (s) { return s.name; })).concat(["합계"]), days.map(function (d) {
        var vals = kindSeries.map(function (s) { return byDayKind[d + "|" + s.key] || 0; });
        return [d].concat(vals.map(usd)).concat([usd(sum(vals, function (v) { return v; }))]);
      }))
    ]));

    var ctx = CTX_EDGES.map(function () { return 0; });
    list.forEach(function (s) { Object.values(s.byDay).forEach(function (d) { d.ctxCost.forEach(function (v, i) { ctx[i] += v; }); }); });
    var ctxCats = CTX_EDGES.map(function (e, i) {
      var label = i === CTX_EDGES.length - 1 ? ktok(e) + "+" : ktok(e) + "–" + ktok(CTX_EDGES[i + 1]);
      return { key: i, label: label, short: i === CTX_EDGES.length - 1 ? ktok(e) + "+" : ktok(e) };
    });
    var overIdx = CTX_EDGES.indexOf(250000);
    charts.appendChild(section("컨텍스트 크기별 비용", "호출을 보낼 때의 컨텍스트 크기로 나눔. 250k 넘는 구간만 색으로 표시", [
      columns({ title: "컨텍스트 크기별 비용", cats: ctxCats, series: [{ key: "v", name: "비용" }], value: function (c) { return ctx[c.key]; },
        color: function (c) { return c.key >= overIdx ? "var(--s1)" : "var(--gray)"; }, fmt: usd, fmtAxis: function (v) { return "$" + compact(v); }, edgeLabels: true,
        refs: [{ x: overIdx, label: "250k" }, { x: CTX_EDGES.indexOf(350000), label: "350k" }] }),
      tableView(["컨텍스트", "비용", "비중"], ctxCats.map(function (c) { return [c.label, usd(ctx[c.key]), total ? Math.round((ctx[c.key] / total) * 1000) / 10 + "%" : "0%"]; }))
    ]));

    var byProject = {};
    rows.forEach(function (r) { byProject[r.s.project] = (byProject[r.s.project] || 0) + r.cost; });
    var pRows = Object.keys(byProject).map(function (k) { return { name: k, value: byProject[k] }; }).sort(function (a, b) { return b.value - a.value; });
    if (pRows.length > 8) { var rest = pRows.slice(7); pRows = pRows.slice(0, 7).concat([{ name: "기타 " + rest.length + "개", value: sum(rest, function (r) { return r.value; }) }]); }
    charts.appendChild(section("프로젝트별 비용", "상위 7개, 나머지는 기타로 묶음", [hbars(pRows, usd, "var(--s1)", "비용"), tableView(["프로젝트", "비용"], pRows.map(function (r) { return [r.name, usd(r.value)]; }))]));

    var byModel = {};
    list.forEach(function (s) { Object.keys(s.byModel).forEach(function (m) { byModel[m] = (byModel[m] || 0) + s.byModel[m]; }); });
    var mRows = Object.keys(byModel).filter(function (m) { return byModel[m] > 0.005; }).map(function (m) { return { name: m.replace(/^claude-/, ""), value: byModel[m] }; }).sort(function (a, b) { return b.value - a.value; });
    charts.appendChild(section("모델별 비용", "하위 에이전트(Agent 도구) 호출 포함", [hbars(mRows, usd, "var(--s1)", "비용"), tableView(["모델", "비용"], mRows.map(function (r) { return [r.name, usd(r.value)]; }))]));

    var byType = { input: 0, read: 0, write: 0, output: 0 }, tok = { input: 0, read: 0, write: 0, output: 0 };
    list.forEach(function (s) { Object.values(s.byDay).forEach(function (d) { for (var k in byType) { byType[k] += d.costByType[k]; tok[k] += d.tokens[k]; } }); });
    var TYPES = [["read", "캐시 읽기", "var(--s1)"], ["write", "캐시 쓰기", "var(--s2)"], ["output", "출력", "var(--s3)"], ["input", "입력", "var(--s4)", true]];
    charts.appendChild(section("비용 구성", "토큰 종류별 비용", tallSeg(TYPES.map(function (t) { return { name: t[1], value: byType[t[0]], color: t[2], dark: t[3] }; }), usd).concat([
      tableView(["종류", "토큰", "비용"], TYPES.map(function (t) { return [t[1], compact(tok[t[0]]), usd(byType[t[0]])]; }))
    ])));

    var cByDay = {};
    allCompacts.forEach(function (c) { var k = dayKey(c.t) + "|" + c.trigger; cByDay[k] = (cByDay[k] || 0) + 1; });
    var cSeries = [{ key: "manual", name: "수동", color: "var(--s1)" }, { key: "auto", name: "자동", color: "var(--s2)" }];
    var avgPre = allCompacts.length ? sum(allCompacts, function (c) { return c.pre; }) / allCompacts.length : 0;
    charts.appendChild(section("일별 compact", "compact 직전 크기 평균 " + ktok(avgPre), [
      legend(cSeries),
      columns({ title: "일별 compact", cats: cats, series: cSeries, value: function (c, s) { return cByDay[c.key + "|" + s.key]; }, fmt: function (v) { return v + "회"; }, fmtAxis: function (v) { return String(Math.round(v)); }, height: 140, int: true }),
      tableView(["날짜", "수동", "자동"], days.map(function (d) { return [d, cByDay[d + "|manual"] || 0, cByDay[d + "|auto"] || 0]; }))
    ]));

    var keeperByDay = {};
    list.forEach(function (s) { Object.keys(s.byDay).forEach(function (d) { keeperByDay[d] = (keeperByDay[d] || 0) + s.byDay[d].keeperCost; }); });
    charts.appendChild(section("일별 keeper 핑 비용", "[session-keeper] 캐시 유지 핑 턴의 호출 비용", [
      columns({ title: "일별 keeper 핑 비용", cats: cats, series: [{ key: "v", name: "keeper 핑", color: "var(--s1)" }], value: function (c) { return keeperByDay[c.key]; }, fmt: usd, fmtAxis: function (v) { return "$" + (v < 10 ? v.toFixed(1) : compact(v)); }, height: 120, peakLabel: true }),
      tableView(["날짜", "비용"], days.map(function (d) { return [d, usd(keeperByDay[d] || 0)]; }))
    ]));

    var wrapper = el("div", { class: "sections" }, [waste, charts]);
    root.appendChild(wrapper);
  }

  function tile(label, value, sub) {
    return el("div", { class: "tile" }, [el("div", { class: "label", text: label }), el("div", { class: "value", text: value }), sub ? el("div", { class: "sub", text: sub }) : null]);
  }

  var COLS = [
    ["cost", "비용", usd], ["over250Cost", "250k 초과", usd], ["peak", "피크", ktok], ["avg", "평균 컨텍스트", ktok],
    ["compacts", "compact", String], ["keeperCost", "keeper", usd], ["activeMs", "작업 시간", dur], ["openMs", "열린 시간", dur]
  ];
  function wasteTable(rows) {
    var sorted = rows.slice().sort(function (a, b) { return b[S.sort] - a[S.sort]; });
    var shown = sorted.slice(0, S.limit);
    var maxCost = Math.max.apply(null, rows.map(function (r) { return r.cost; }).concat([0.01]));
    var table = el("table", null, [
      el("thead", null, [el("tr", null, [el("th", { text: "세션" })].concat(COLS.map(function (c) {
        return el("th", { class: "sortable" + (S.sort === c[0] ? " sorted" : ""), "aria-sort": S.sort === c[0] ? "descending" : "none", text: c[1] + (S.sort === c[0] ? " ↓" : ""), onclick: function () { S.sort = c[0]; render(); } });
      })))]),
      el("tbody", null, shown.map(function (r) {
        var t = r.s.agentId
          ? el("button", { class: "title", text: r.s.title, title: r.s.title })
          : el("span", { class: "title", text: r.s.title, title: r.s.title, style: "cursor:default" });
        var thin = el("div", { class: "thin", style: "width:" + Math.max(8, Math.round((160 * r.cost) / maxCost)) + "px" }, [
          el("div", { style: "flex:" + r.over250Cost + " 1 0;background:var(--s1)" }),
          el("div", { style: "flex:" + Math.max(0, r.cost - r.over250Cost) + " 1 0;background:var(--gray)" })
        ]);
        return el("tr", r.s.agentId ? { class: "open", onclick: function () { post({ type: "open", agentId: r.s.agentId }); } } : null, [el("td", null, [t, el("div", { class: "meta", text: r.s.project + " · " + KIND_NAME[r.s.kind] }), thinHover(thin, r)])]
          .concat(COLS.map(function (c) { return el("td", { text: c[2](r[c[0]]) }); })));
      }))
    ]);
    var kids = [el("div", { style: "overflow-x:auto" }, [table])];
    if (sorted.length > shown.length) kids.push(el("button", { class: "more", text: "더 보기 (" + (sorted.length - shown.length) + "개 남음)", onclick: function () { S.limit += 30; render(); } }));
    return section("낭비가 큰 세션", "기본 정렬은 컨텍스트 250k 를 넘긴 채 보낸 호출의 비용. 머리글을 누르면 그 값으로 정렬. 막대 길이는 세션 비용, 파랑은 그중 250k 초과 비용", kids, "waste");
  }
  function thinHover(node, r) {
    hover(node, r.s.title, [{ name: "250k 초과", value: usd(r.over250Cost), color: "var(--s1)" }, { name: "나머지", value: usd(r.cost - r.over250Cost), color: "var(--gray)" }]);
    return node;
  }

  function render() {
    hideTip();
    redraws = [];
    filters();
    var root = document.getElementById("content");
    root.classList.toggle("loading", S.loading);
    if (!S.data) return;
    root.textContent = "";
    sessionsView(root);
    if (S.data.unpriced && S.data.unpriced.length) root.appendChild(el("p", { class: "note", text: "단가를 모르는 모델(비용 0 으로 셈): " + S.data.unpriced.join(", ") }));
    flush();
  }

  function receive(m) {
    if (!m || typeof m !== "object") return;
    if (m.type === "theme") {
      document.documentElement.dataset.theme = m.dark ? "dark" : "light";
      if (m.colors) {
        var st = document.documentElement.style;
        st.setProperty("--surface", m.colors.surface0);
        st.setProperty("--plane", m.colors.surface1);
        st.setProperty("--ink", m.colors.foreground);
        st.setProperty("--ink-2", m.colors.foregroundMuted);
      }
    } else if (m.type === "loading") {
      S.loading = true;
      document.getElementById("content").classList.add("loading");
    } else if (m.type === "data") {
      S.loading = false;
      S.data = m;
      render();
    }
  }
  window.addEventListener("message", function (e) { receive(e.data); });
  window.__receive = receive;
  post({ type: "ready" });
})();
</script>
</body>
</html>
`;
