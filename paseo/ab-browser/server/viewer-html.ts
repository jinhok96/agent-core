import { SYSTEM } from "../shared/design-system";
import type { Extension } from "../shared/extension";
import { icon, type IconName } from "../shared/icons";

/** 뷰포트 고르기에 더하는 디자인 시스템의 반응형 기준. 값의 끝은 배율이다. */
const systemPresets = (system: Extension) =>
  `<optgroup label="${system.name} 반응형 기준">
${system.viewports.map((p) => `      <option value="${p.value}x${parseInt(p.value) < 1600 ? 2 : 1}">${system.name} ${p.label}</option>`).join("\n")}
    </optgroup>`;

/*
 * 브라우저 패널 iframe 에 뜨는 뷰어 페이지. agent-browser 스트림 WebSocket 에 붙어 화면 프레임을 그리고 마우스·키 입력을 돌려보낸다.
 * - 워크스페이스 세션(own)은 뷰포트를 패널 크기에 맞춘다. 다른 세션(에이전트가 쓰는 세션)은 뷰포트를 건드리지 않고 축소해 보여 준다.
 * - 한글 IME 는 숨긴 textarea 로 조합을 받아 확정된 글자만 char 이벤트로 보낸다.
 * - 요소 선택 표시는 페이지가 아니라 뷰어 위에 그려서 페이지의 overflow 에 잘리지 않는다.
 * 백틱과 달러-중괄호를 쓰지 않는다(String.raw 템플릿 안이다).
 */
const VIEWER_TEMPLATE = String.raw`<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<title>브라우저</title>
<style>
  :root { color-scheme: light dark; --bg: #f4f4f5; --fg: #18181b; --muted: #71717a; --line: #e4e4e7; --field: #fff; --hover: #e4e4e7; --accent: #3b82f6; }
  @media (prefers-color-scheme: dark) { :root { --bg: #18181b; --fg: #fafafa; --muted: #a1a1aa; --line: #3f3f46; --field: #27272a; --hover: #27272a; } }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: var(--bg); color: var(--fg); font: 13px/1.4 -apple-system, BlinkMacSystemFont, sans-serif; overflow: hidden; }
  body { display: flex; flex-direction: column; }
  /* 내장 브라우저 툴바와 같은 치수: 36px 줄, 28px 버튼, 6px 모서리, 16px lucide 아이콘. */
  .bar { height: 36px; flex: 0 0 36px; display: flex; align-items: center; gap: 4px; padding: 0 8px; border-bottom: 1px solid var(--line); user-select: none; }
  .bar button { border: 0; background: transparent; color: var(--muted); min-width: 28px; height: 28px; padding: 0 6px; border-radius: 6px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; transition: background-color .12s, color .12s; }
  .bar button svg { display: block; }
  .bar button:hover { background: var(--hover); color: var(--fg); }
  .bar button:active { background: color-mix(in srgb, var(--hover) 70%, var(--fg) 10%); }
  .bar button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .bar button.on { background: var(--accent); color: #fff; }
  .bar button.on:hover { background: color-mix(in srgb, var(--accent) 85%, var(--fg)); }
  #url { flex: 1; min-width: 0; height: 28px; margin: 0 4px; border: 1px solid var(--line); border-radius: 6px; background: var(--field); color: var(--fg); padding: 0 8px; font: 14px/1 -apple-system, BlinkMacSystemFont, sans-serif; outline: none; transition: border-color .12s, box-shadow .12s; }
  #url:hover { border-color: color-mix(in srgb, var(--line) 50%, var(--muted)); }
  #url:focus { border-color: var(--accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 25%, transparent); }
  #session, #preset { height: 28px; max-width: 150px; padding: 0 6px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--muted); font: inherit; cursor: pointer; transition: background-color .12s, color .12s; }
  #session:hover, #preset:hover { background: var(--hover); color: var(--fg); }
  #main { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  #main.side { flex-direction: row; }
  #stage { position: relative; flex: 1; min-height: 0; min-width: 0; overflow: hidden; outline: none; }
  #dt { display: none; flex: 0 0 45%; min-height: 0; min-width: 0; border-top: 1px solid var(--line); background: var(--bg); }
  #main.side #dt { border-top: 0; border-left: 1px solid var(--line); }
  #dt iframe { width: 100%; height: 100%; border: 0; display: block; background: #fff; }
  #main.devtools #dt { display: block; }
  #screen { position: absolute; left: 0; top: 0; user-select: none; -webkit-user-drag: none; image-rendering: auto; }
  #stage.picking, #stage.picking #screen { cursor: crosshair; }
  #box { position: absolute; display: none; pointer-events: none; border: 2px solid var(--accent); background: rgba(59,130,246,0.12); border-radius: 2px; }
  #tip { position: absolute; display: none; pointer-events: none; padding: 3px 8px; border-radius: 6px; background: rgba(24,24,27,0.96); color: #fff; font: 500 11px/1.45 ui-monospace, Menlo, Consolas, monospace; white-space: nowrap; max-width: 90%; overflow: hidden; text-overflow: ellipsis; }
  #tip .dim { color: #a1a1aa; margin-left: 6px; }
  #ime { position: absolute; left: 8px; bottom: 8px; width: 1px; height: 1px; opacity: 0; border: 0; padding: 0; resize: none; }
  #compose { position: absolute; left: 8px; bottom: 8px; display: none; padding: 4px 8px; border-radius: 6px; background: var(--fg); color: var(--bg); }
  #status { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; flex-direction: column; gap: 8px; color: var(--muted); text-align: center; padding: 16px; }
  #status button { border: 1px solid var(--line); background: var(--field); color: var(--fg); border-radius: 6px; padding: 4px 10px; cursor: pointer; }
  #toast { position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%); display: none; padding: 6px 12px; border-radius: 8px; background: rgba(24,24,27,0.96); color: #fff; }
</style>
</head>
<body>
<div class="bar">
  <button id="back" title="뒤로 (⌘[)">@@icon:back@@</button>
  <button id="forward" title="앞으로 (⌘])">@@icon:forward@@</button>
  <button id="reload" title="새로고침 (⌘R)">@@icon:reload@@</button>
  <input id="url" spellcheck="false" placeholder="주소 입력 후 Enter">
  <select id="preset" title="뷰포트 크기">
    <option value="fit">패널에 맞춤</option>
    <option value="390x844x3">모바일 390×844</option>
    <option value="844x390x3">모바일 가로 844×390</option>
    <option value="768x1024x2">태블릿 768×1024</option>
    <option value="1024x768x2">태블릿 가로 1024×768</option>
    <option value="1280x800x2">노트북 1280×800</option>
    <option value="1440x900x2">데스크톱 1440×900</option>
    <option value="1920x1080x1">FHD 1920×1080</option>
    @@system-presets@@
  </select>
  <button id="scheme" title="테마: 기본 (누르면 라이트·다크·기본 순)">@@icon:schemeAuto@@</button>
  <button id="devtools" title="개발자도구 (⌥⌘I)">@@icon:devtools@@</button>
  <button id="pick" title="요소 선택 (클릭하면 채팅 입력창에 넣기)">@@icon:pick@@</button>
  <select id="session" title="보는 agent-browser 세션"></select>
</div>
<div id="main">
<div id="stage" tabindex="0">
  <img id="screen" alt="">
  <div id="box"></div>
  <div id="tip"></div>
  <textarea id="ime" autocomplete="off" spellcheck="false"></textarea>
  <div id="compose"></div>
  <div id="status">연결 중…</div>
  <div id="toast"></div>
</div>
<div id="dt"><iframe id="dtframe" title="개발자도구"></iframe></div>
</div>
<script>
(function () {
  var params = new URLSearchParams(location.search);
  var OWN = params.get("session");
  var session = OWN;
  var startUrl = params.get("url");
  var $ = function (id) { return document.getElementById(id); };
  var stage = $("stage"), screen = $("screen"), box = $("box"), tip = $("tip"), ime = $("ime"), compose = $("compose");
  var statusEl = $("status"), urlEl = $("url"), sessionEl = $("session"), toastEl = $("toast"), pickBtn = $("pick");
  var ws = null, meta = null, layout = { x: 0, y: 0, scale: 1 }, picking = false, composing = false, retry = 0, generation = 0;

  // Windows 는 ⌘ 자리에 Ctrl 을 쓴다. 전체 선택·되돌리기 같은 편집 단축키는 Mac 과 달리 키만 보내도 페이지에서 된다.
  var MAC = /Mac/.test(navigator.userAgent);
  function mod(e) { return MAC ? e.metaKey : e.ctrlKey && !e.altKey; }
  if (!MAC) [["back", "뒤로 (Alt+←)"], ["forward", "앞으로 (Alt+→)"], ["reload", "새로고침 (Ctrl+R)"], ["devtools", "개발자도구 (Ctrl+Shift+I)"]].forEach(function (b) { $(b[0]).title = b[1]; });

  function api(body) {
    body.session = session;
    return fetch(location.pathname + "api", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); })
      .then(function (j) { if (j.error) throw new Error(j.error); return j.result; });
  }
  function showStatus(text, action) {
    statusEl.innerHTML = "";
    var p = document.createElement("div"); p.textContent = text; statusEl.appendChild(p);
    if (action) { var b = document.createElement("button"); b.textContent = action.label; b.onclick = action.run; statusEl.appendChild(b); }
    statusEl.style.display = "flex";
  }
  function toast(text) {
    toastEl.textContent = text; toastEl.style.display = "block";
    clearTimeout(toast.t); toast.t = setTimeout(function () { toastEl.style.display = "none"; }, 1800);
  }

  // 프레임을 패널 안에 맞춰 놓는다. own 세션은 뷰포트를 패널에 맞추므로 보통 1:1 이다.
  function place() {
    if (!meta) return;
    var w = stage.clientWidth, h = stage.clientHeight;
    var scale = Math.min(w / meta.cssWidth, h / meta.cssHeight, 1);
    var dw = meta.cssWidth * scale, dh = meta.cssHeight * scale;
    layout = { x: Math.max(0, (w - dw) / 2), y: session === OWN && preset === "fit" ? 0 : Math.max(0, (h - dh) / 2), scale: scale };
    screen.style.width = dw + "px"; screen.style.height = dh + "px";
    screen.style.left = layout.x + "px"; screen.style.top = layout.y + "px";
  }
  function toPage(e) {
    var r = stage.getBoundingClientRect();
    return { x: (e.clientX - r.left - layout.x) / layout.scale, y: (e.clientY - r.top - layout.y) / layout.scale };
  }

  var fitTimer = 0, lastFit = "", preset = "fit";
  // 뷰포트를 바꾼 뒤 정적인 페이지는 새 프레임을 보내지 않아 옛 크기 프레임이 남는다. 새 크기로 한 장 찍어 바로잡는다.
  function afterResize() { setTimeout(function () { requestSharp(true); }, 300); }
  function fitViewport() {
    if (session !== OWN || preset !== "fit") return;
    clearTimeout(fitTimer);
    fitTimer = setTimeout(function () {
      var w = Math.floor(stage.clientWidth), h = Math.floor(stage.clientHeight), s = Math.min(3, Math.max(1, Math.round(devicePixelRatio || 1)));
      var key = w + "x" + h + "@" + s;
      if (w < 200 || h < 150 || key === lastFit) return;
      lastFit = key;
      api({ op: "viewport", width: w, height: h, scale: s }).then(afterResize).catch(function (e) { toast("뷰포트: " + e.message); });
    }, 150);
  }
  new ResizeObserver(function () { place(); fitViewport(); }).observe(stage);

  // 뷰포트 프리셋. 「패널에 맞춤」 밖에서는 정한 크기로 두고 패널에 맞춰 줄여 보여 준다.
  var presetEl = $("preset");
  presetEl.addEventListener("change", function () {
    preset = presetEl.value;
    lastFit = "";
    if (preset === "fit") fitViewport();
    else {
      var v = preset.split("x").map(Number);
      api({ op: "viewport", width: v[0], height: v[1], scale: Math.max(v[2], Math.min(3, Math.round(devicePixelRatio || 1))) }).then(afterResize).catch(function (e) { toast("뷰포트: " + e.message); });
    }
    stage.focus();
  });

  // 개발자도구: 브라우저가 내장한 DevTools 화면을 지금 탭에 붙여 이 패널 안에 띄운다.
  var main = $("main"), dtFrame = $("dtframe"), dtBtn = $("devtools"), dtTarget = null;
  function syncDevtools() {
    var on = main.classList.contains("devtools");
    if (!on || !activeTarget || dtTarget === activeTarget) return;
    dtTarget = activeTarget;
    api({ op: "devtools", targetId: activeTarget }).then(function (u) { dtFrame.src = u; }).catch(function (e) { toast("개발자도구: " + e.message); });
  }
  function toggleDevtools() {
    var on = !main.classList.contains("devtools");
    main.classList.toggle("devtools", on);
    dtBtn.classList.toggle("on", on);
    if (on) { dtTarget = null; syncDevtools(); } else { dtFrame.removeAttribute("src"); dtTarget = null; }
  }
  dtBtn.onclick = toggleDevtools;
  new ResizeObserver(function () { main.classList.toggle("side", main.clientWidth > 1000); }).observe(main);

  function connect() {
    var gen = ++generation;
    if (ws) { ws.onclose = null; ws.close(); ws = null; }
    meta = null; lastFit = ""; lastFrame = null; screen.removeAttribute("src");
    showStatus(session === OWN ? "브라우저를 켜는 중…" : session + " 세션에 붙는 중…");
    api({ op: "attach", own: session === OWN }).then(function (r) {
      if (gen !== generation) return;
      var sock = new WebSocket("ws://127.0.0.1:" + r.port + "/?pacing=ack");
      ws = sock;
      sock.onmessage = function (m) {
        var d = JSON.parse(m.data);
        if (d.type === "frame") {
          // 화면이 그대로여도 같은 프레임이 0.3초마다 다시 온다. 바뀐 것이 없으면 그리지 않고(선명한 이미지를 지키고) 받았다고만 알린다.
          if (d.data === lastFrame) { sock.send(JSON.stringify({ type: "ack", seq: d.seq })); return; }
          lastFrame = d.data;
          frameSeq++;
          clearTimeout(sharpTimer);
          sharpTimer = setTimeout(requestSharp, 300);
          screen.onload = function () {
            // 프레임 높이는 메타데이터(deviceHeight)와 어긋날 때가 있어, 폭만 믿고 높이는 이미지 비율로 정한다.
            meta = { cssWidth: d.metadata.deviceWidth, cssHeight: d.metadata.deviceWidth * screen.naturalHeight / screen.naturalWidth };
            place(); statusEl.style.display = "none"; if (sock.readyState === 1) sock.send(JSON.stringify({ type: "ack", seq: d.seq })); };
          screen.src = "data:image/jpeg;base64," + d.data;
        } else if (d.type === "url") {
          if (document.activeElement !== urlEl) urlEl.value = d.url || "";
        } else if (d.type === "tabs") {
          var active = (d.tabs || []).filter(function (t) { return t.active; })[0];
          if (active && document.activeElement !== urlEl) urlEl.value = active.url || "";
          if (active) { document.title = active.title || "브라우저"; activeTarget = active.targetId; syncDevtools(); }
        }
      };
      sock.onopen = function () {
        retry = 0;
        fitViewport();
        if (startUrl && session === OWN) { var u = startUrl; startUrl = null; go(u); }
      };
      sock.onclose = function () {
        if (gen !== generation) return;
        if (retry < 3) { retry++; showStatus("연결이 끊겨 다시 붙는 중…"); setTimeout(function () { if (gen === generation) connect(); }, 1000 * retry); }
        else showStatus("브라우저와 연결이 끊겼습니다.", { label: "다시 연결", run: function () { retry = 0; connect(); } });
      };
    }).catch(function (e) {
      if (gen !== generation) return;
      showStatus(e.message, { label: "다시 시도", run: connect });
    });
  }
  // 화면이 300ms 멈추면 화면 배율로 찍은 선명한 이미지로 바꿔 끼운다(스트림 프레임은 CSS 픽셀 크기라 레티나에서 흐리다).
  var frameSeq = 0, sharpTimer = 0, activeTarget = null, lastFrame = null;
  function requestSharp(force) {
    var scale = Math.min(4, (devicePixelRatio || 1) * layout.scale);
    if (!activeTarget || !meta || (scale <= 1.05 && force !== true)) return;
    var seq = frameSeq, gen = generation;
    api({ op: "sharp", targetId: activeTarget, scale: scale }).then(function (r) {
      if (!r || seq !== frameSeq || gen !== generation) return;
      screen.onload = null;
      screen.src = "data:image/jpeg;base64," + r.data;
      // 뷰포트를 바꾸는 순간의 스트림 프레임은 크기가 어긋날 수 있어, 찍은 영역의 실제 크기로 비율을 바로잡는다.
      meta = { cssWidth: r.width, cssHeight: r.height };
      place();
    }).catch(function () {});
  }
  function sendInput(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }
  function modifiers(e) { return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0); }

  function go(raw) {
    var u = raw.trim();
    if (!u) return;
    if (!/^([a-z][a-z0-9+.-]*:\/\/|(about|data|file|chrome|view-source|mailto|blob|javascript):)/i.test(u)) u = /^(localhost|127\.|\[::1\])/.test(u) || /^[^\s]+\.[^\s]+$/.test(u) ? (/^(localhost|127\.)/.test(u) ? "http://" : "https://") + u : "https://www.google.com/search?q=" + encodeURIComponent(u);
    urlEl.value = u;
    api({ op: "open", url: u }).catch(function (e) { toast(e.message); });
  }
  // 주소창을 누르면 브라우저처럼 주소 전체를 고른다(바로 새 주소를 칠 수 있게).
  var urlFresh = false;
  urlEl.addEventListener("focus", function () { urlEl.select(); urlFresh = true; });
  urlEl.addEventListener("mouseup", function (e) { if (urlFresh) { e.preventDefault(); urlFresh = false; } });
  urlEl.addEventListener("keydown", function (e) {
    if (e.key === "Enter") { go(urlEl.value); stage.focus(); }
    if (e.key === "Escape") { urlEl.blur(); stage.focus(); }
  });
  $("back").onclick = function () { api({ op: "back" }).catch(function (e) { toast(e.message); }); };
  $("forward").onclick = function () { api({ op: "forward" }).catch(function (e) { toast(e.message); }); };
  $("reload").onclick = function () { api({ op: "reload" }).catch(function (e) { toast(e.message); }); };

  // 세션 고르기: 워크스페이스 세션과 지금 떠 있는 agent-browser 세션들.
  function loadSessions() {
    api({ op: "sessions" }).then(function (list) {
      var names = [OWN].concat((list || []).filter(function (n) { return n !== OWN; }));
      if (names.indexOf(session) < 0) names.push(session);
      sessionEl.innerHTML = "";
      names.forEach(function (n) {
        var o = document.createElement("option"); o.value = n; o.textContent = n === OWN ? "이 워크스페이스" : n; sessionEl.appendChild(o);
      });
      sessionEl.value = session;
    }).catch(function () {});
  }
  sessionEl.addEventListener("focus", loadSessions);
  sessionEl.addEventListener("change", function () { session = sessionEl.value; retry = 0; connect(); stage.focus(); });

  // 요소 선택
  function setPicking(on) {
    picking = on; pickBtn.classList.toggle("on", on); stage.classList.toggle("picking", on);
    screen.style.cursor = "";
    if (!on) { box.style.display = "none"; tip.style.display = "none"; }
  }
  pickBtn.onclick = function () { setPicking(!picking); stage.focus(); };
  var pickBusy = false, pickNext = null;
  function hoverPick(p) {
    if (pickBusy) { pickNext = p; return; }
    pickBusy = true;
    api({ op: "pick", x: p.x, y: p.y }).then(drawPick, function () {}).then(function () {
      pickBusy = false;
      if (pickNext && picking) { var n = pickNext; pickNext = null; hoverPick(n); }
    });
  }
  function drawPick(info) {
    if (!picking || !info) { box.style.display = "none"; tip.style.display = "none"; return; }
    var s = layout.scale, r = info.rect;
    var left = layout.x + r.x * s, top = layout.y + r.y * s, w = r.width * s, h = r.height * s;
    box.style.cssText = "display:block;left:" + left + "px;top:" + top + "px;width:" + w + "px;height:" + h + "px";
    tip.innerHTML = "";
    tip.appendChild(document.createTextNode(info.label));
    var dim = document.createElement("span"); dim.className = "dim"; dim.textContent = info.w + "×" + info.h; tip.appendChild(dim);
    tip.style.display = "block";
    var th = tip.offsetHeight, tt = top - th - 6;
    if (tt < 4) tt = Math.min(top + h + 6, stage.clientHeight - th - 4);
    tip.style.top = tt + "px";
    tip.style.left = Math.max(4, Math.min(left, stage.clientWidth - tip.offsetWidth - 4)) + "px";
  }
  function askParent(detail) {
    return new Promise(function (resolve) {
      if (parent === window) return resolve("none");
      var done = function (v) { window.removeEventListener("message", onReply); clearTimeout(timer); resolve(v); };
      // 패널이 요청 입력칸을 띄우고 사용자가 완료·취소할 때까지 기다린다. 오래된 앱이 답하지 않으면 30분 뒤 포기한다.
      var onReply = function (e) { if (e.source === parent && e.data && e.data.abPickResult) done(e.data.abPickResult); };
      var timer = setTimeout(function () { done("none"); }, 30 * 60 * 1000);
      window.addEventListener("message", onReply);
      parent.postMessage({ abPick: detail }, "*");
    });
  }
  function commitPick(p) {
    api({ op: "pick", x: p.x, y: p.y, commit: true }).then(function (info) {
      if (!info || !info.detail) return;
      // 패널이 세션 작성창에 넣는다. 작성창이 없거나 답이 없으면 클립보드로 복사한다.
      return askParent(info.detail).then(function (result) {
        if (result === "cancel") return;
        if (result === "composer") { toast("요소를 채팅 입력창에 첨부했습니다."); return; }
        return navigator.clipboard.writeText(info.detail).then(function () { toast("요소 정보를 복사했습니다. 채팅에 붙여 넣으세요."); });
      });
    }).catch(function (e) { toast("요소 정보를 넘기지 못했습니다: " + e.message); });
    setPicking(false);
  }

  // 커서: 스트림에는 커서가 없어 마우스 아래 요소의 CSS cursor 를 읽어 뷰어 커서로 쓴다(한 번에 하나만 묻고 최신 위치만 남긴다).
  var cursorBusy = false, cursorNext = null;
  function hoverCursor(p) {
    if (!activeTarget) return;
    if (cursorBusy) { cursorNext = p; return; }
    cursorBusy = true;
    api({ op: "cursor", targetId: activeTarget, x: p.x, y: p.y }).then(function (c) {
      if (!picking) screen.style.cursor = c || "default";
    }, function () {}).then(function () {
      cursorBusy = false;
      if (cursorNext) { var n = cursorNext; cursorNext = null; hoverCursor(n); }
    });
  }

  // 테마(prefers-color-scheme). 기본 → 라이트 → 다크 순으로 돈다.
  var SCHEMES = [["no-preference", '@@icon:schemeAuto@@', "기본(지정 안 함)"], ["light", '@@icon:light@@', "라이트"], ["dark", '@@icon:dark@@', "다크"]], schemeIdx = 0, schemeBtn = $("scheme");
  schemeBtn.onclick = function () {
    schemeIdx = (schemeIdx + 1) % SCHEMES.length;
    var sc = SCHEMES[schemeIdx];
    schemeBtn.innerHTML = sc[1];
    schemeBtn.title = "테마: " + sc[2] + " (누르면 라이트·다크·기본 순)";
    schemeBtn.classList.toggle("on", schemeIdx !== 0);
    api({ op: "media", scheme: sc[0] }).then(afterResize).catch(function (e) { toast("테마: " + e.message); });
    stage.focus();
  };

  // 마우스
  var BUTTONS = ["left", "middle", "right"];
  var moveQueued = null;
  stage.addEventListener("mousemove", function (e) {
    var p = toPage(e);
    if (picking) { hoverPick(p); return; }
    hoverCursor(p);
    var first = !moveQueued;
    moveQueued = { x: p.x, y: p.y, modifiers: modifiers(e), buttons: e.buttons };
    if (first) requestAnimationFrame(function () {
      var m = moveQueued; moveQueued = null;
      sendInput({ type: "input_mouse", eventType: "mouseMoved", x: m.x, y: m.y, button: "none", buttons: m.buttons, modifiers: m.modifiers });
    });
  });
  stage.addEventListener("mousedown", function (e) {
    if (e.target === urlEl) return;
    e.preventDefault();
    ime.focus();
    var p = toPage(e);
    if (picking) { if (e.button === 0) commitPick(p); return; }
    sendInput({ type: "input_mouse", eventType: "mousePressed", x: p.x, y: p.y, button: BUTTONS[e.button] || "left", buttons: e.buttons, clickCount: e.detail || 1, modifiers: modifiers(e) });
  });
  window.addEventListener("mouseup", function (e) {
    if (picking) return;
    var p = toPage(e);
    sendInput({ type: "input_mouse", eventType: "mouseReleased", x: p.x, y: p.y, button: BUTTONS[e.button] || "left", buttons: e.buttons, clickCount: e.detail || 1, modifiers: modifiers(e) });
  });
  stage.addEventListener("contextmenu", function (e) { e.preventDefault(); });
  stage.addEventListener("wheel", function (e) {
    e.preventDefault();
    var p = toPage(e), k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? stage.clientHeight : 1;
    sendInput({ type: "input_mouse", eventType: "mouseWheel", x: p.x, y: p.y, deltaX: e.deltaX * k, deltaY: e.deltaY * k, modifiers: modifiers(e) });
    if (picking) box.style.display = tip.style.display = "none";
  }, { passive: false });

  // 키보드. 화면을 누르면 숨긴 textarea 에 포커스가 가고, 거기서 키를 받는다.
  function shortcut(e) {
    var k = e.key.toLowerCase();
    if (!MAC && e.altKey && !e.ctrlKey && (k === "arrowleft" || k === "arrowright")) { $(k === "arrowleft" ? "back" : "forward").onclick(); return true; }
    if (!MAC && mod(e) && e.shiftKey && k === "i") { toggleDevtools(); return true; }
    if (!mod(e) || (!MAC && e.shiftKey && k !== "r")) return false;
    if (k === "r") { $("reload").onclick(); return true; }
    if (k === "l") { urlEl.focus(); urlEl.select(); return true; }
    if (MAC && k === "[") { $("back").onclick(); return true; }
    if (MAC && k === "]") { $("forward").onclick(); return true; }
    if (MAC && k === "i" && e.altKey) { toggleDevtools(); return true; }
    if (k === "c" || k === "x") {
      if (!activeTarget) return true;
      api({ op: "selection", targetId: activeTarget }).then(function (t) {
        if (!t) return;
        return navigator.clipboard.writeText(t).then(function () {
          if (k === "x") return editCommand(e, "delete");
          toast("복사했습니다");
        });
      }).catch(function (err) { toast("복사 실패: " + err.message); });
      return true;
    }
    return false;
  }
  // macOS 편집 단축키 → Chrome 편집 명령. 키 이벤트만으로는 페이지에서 동작하지 않아 서버가 CDP 로 명령과 함께 보낸다.
  function editCommandFor(e) {
    if (!MAC) return null;
    var k = e.key, sel = e.shiftKey ? "AndModifySelection" : "";
    if (e.metaKey && !e.altKey) {
      var l = k.toLowerCase();
      if (l === "a") return "selectAll";
      if (l === "z") return e.shiftKey ? "redo" : "undo";
      if (k === "ArrowLeft") return "moveToBeginningOfLine" + sel;
      if (k === "ArrowRight") return "moveToEndOfLine" + sel;
      if (k === "ArrowUp") return "moveToBeginningOfDocument" + sel;
      if (k === "ArrowDown") return "moveToEndOfDocument" + sel;
      if (k === "Backspace") return "deleteToBeginningOfLine";
    }
    if (e.altKey && !e.metaKey) {
      if (k === "ArrowLeft") return "moveWordLeft" + sel;
      if (k === "ArrowRight") return "moveWordRight" + sel;
      if (k === "Backspace") return "deleteWordBackward";
      if (k === "Delete") return "deleteWordForward";
    }
    return null;
  }
  function editCommand(e, command) {
    if (!activeTarget) return Promise.resolve();
    return api({ op: "key", targetId: activeTarget, command: command, key: e.key, code: e.code, vk: e.keyCode, modifiers: modifiers(e) }).catch(function (err) { toast(err.message); });
  }
  // 붙여 넣기: paste 이벤트가 오면 그 글을, 앱이 ⌘V 를 paste 로 바꿔 주지 않으면 클립보드를 직접 읽어 넣는다.
  var pasteSeen = false;
  function insertText(t) {
    if (!t || !activeTarget) return;
    api({ op: "insert", targetId: activeTarget, text: t }).catch(function (err) { toast("붙여 넣기 실패: " + err.message); });
  }
  ime.addEventListener("keydown", function (e) {
    if (e.isComposing || e.keyCode === 229) return; // IME 조합 중인 키는 compositionend 에서 한 번에 보낸다.
    if (e.key === "Escape" && picking) { setPicking(false); e.preventDefault(); return; }
    if (shortcut(e)) { e.preventDefault(); return; }
    if (mod(e) && e.key.toLowerCase() === "v") {
      pasteSeen = false;
      setTimeout(function () {
        if (pasteSeen) return;
        navigator.clipboard.readText().then(insertText, function () { toast("클립보드를 읽지 못했습니다"); });
      }, 80);
      return;
    }
    var command = editCommandFor(e);
    if (command) { e.preventDefault(); editCommand(e, command); return; }
    e.preventDefault();
    var text = e.key === "Enter" ? "\r" : e.key.length === 1 && !e.metaKey && !e.ctrlKey ? e.key : undefined;
    sendInput({ type: "input_keyboard", eventType: text ? "keyDown" : "rawKeyDown", key: e.key, code: e.code, text: text, windowsVirtualKeyCode: e.keyCode, modifiers: modifiers(e) });
  });
  ime.addEventListener("keyup", function (e) {
    if (e.isComposing || e.keyCode === 229) return;
    sendInput({ type: "input_keyboard", eventType: "keyUp", key: e.key, code: e.code, windowsVirtualKeyCode: e.keyCode, modifiers: modifiers(e) });
  });
  ime.addEventListener("compositionstart", function () { composing = true; });
  ime.addEventListener("compositionupdate", function (e) { compose.textContent = e.data; compose.style.display = e.data ? "block" : "none"; });
  ime.addEventListener("compositionend", function (e) {
    composing = false; compose.style.display = "none";
    if (e.data) sendInput({ type: "input_keyboard", eventType: "char", text: e.data });
    ime.value = "";
  });
  // 키 이벤트 없이 들어온 글자(받아쓰기·이모지 창 등)는 그대로 넣는다. 보통 키는 keydown 에서 막아 여기 오지 않는다.
  ime.addEventListener("input", function () {
    if (composing || !ime.value) return;
    sendInput({ type: "input_keyboard", eventType: "char", text: ime.value });
    ime.value = "";
  });
  ime.addEventListener("paste", function (e) {
    e.preventDefault();
    pasteSeen = true;
    insertText(e.clipboardData && e.clipboardData.getData("text/plain"));
  });
  stage.addEventListener("focus", function () { ime.focus(); });

  loadSessions();
  connect();
  ime.focus();
})();
</script>
</body>
</html>`;

/** 툴바 아이콘 자리(@@icon:이름@@)를 lucide SVG 로, @@system-presets@@ 를 디자인 시스템의 반응형 기준으로 채운다. 템플릿이 String.raw 라 치환으로 넣는다. */
export const VIEWER_HTML = VIEWER_TEMPLATE.replace(/@@icon:(\w+)@@/g, (_, name: string) => icon(name as IconName)).replace("@@system-presets@@", () => (SYSTEM ? systemPresets(SYSTEM) : ""));
