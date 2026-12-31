import type { PluginTheme } from "@getpaseo/plugin";
import { font } from "./ui";

/*
 * 질문 폼 카드가 세션의 폼 HTML 앞에 붙이는 입력 컴포넌트 세트(스타일·스크립트).
 * 프레임과는 postMessage 로만 주고받는다(키 askForm):
 *   페이지 → 카드: ready(불러옴), values(모은 값), draft(바뀔 때마다 지금 값), invalid(검사 실패, message)
 *   카드 → 페이지: collect(값 모으기), restore(쓰던 값 채우기), fill(보낸 값을 채우고 잠그기)
 * 컴포넌트 문법은 server/ask-form.ts 도구 설명에 있다.
 */

/** 어두운 테마면 날짜·색 같은 브라우저 기본 입력도 어둡게 그리게 color-scheme 을 고른다. */
export function scheme(color: string) {
  const hex = /^#([0-9a-f]{6})$/i.exec(color.trim())?.[1];
  if (!hex) return "light dark";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r! + 0.587 * g! + 0.114 * b! < 128 ? "dark" : "light";
}

function style(theme: PluginTheme) {
  const c = theme.colors;
  return `<style>
:root{color-scheme:${scheme(c.surface1)};--fg:${c.foreground};--muted:${c.foregroundMuted};--border:${c.border};--accent:${c.accent};--accent-fg:${c.accentForeground};--bg:${c.surface1};--field:${c.surface0};--danger:${c.statusDanger}}
body{margin:0;padding:4px;background:var(--bg);color:var(--fg);font:${font(theme).body}px/1.5 -apple-system,BlinkMacSystemFont,system-ui,sans-serif}
label{display:block;margin:0 0 12px}
label:has(>input[type=checkbox]),label:has(>input[type=radio]){display:flex;align-items:center;gap:6px;margin-bottom:6px}
label:has(>input[type=color]){display:flex;align-items:center;gap:8px}
fieldset{border:1px solid var(--border);border-radius:8px;margin:0 0 12px;padding:8px 12px}
legend{color:var(--muted);font-size:${font(theme).meta}px;padding:0 4px}
input,select,textarea,button{font:inherit;color:inherit}
input:not([type]),input[type=text],input[type=number],input[type=date],input[type=time],input[type=datetime-local],select,textarea{display:block;box-sizing:border-box;width:100%;margin-top:4px;padding:6px 8px;border:1px solid var(--border);border-radius:6px;background:var(--field)}
textarea{min-height:64px;resize:vertical}
input:focus-visible,select:focus-visible,textarea:focus-visible,td:focus-visible,button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
input[type=checkbox],input[type=radio],input[type=range]{accent-color:var(--accent)}
input[type=color]{width:40px;height:28px;padding:0 2px;border:1px solid var(--border);border-radius:6px;background:var(--field)}
.af-range{display:flex;align-items:center;gap:8px;margin-top:4px}.af-range input{flex:1}.af-range output{min-width:3ch;text-align:right;font-variant-numeric:tabular-nums}
button.af{border:1px solid var(--border);border-radius:6px;background:var(--field);padding:2px 8px;cursor:pointer}
button.af:disabled{opacity:.35;cursor:default}
[data-swatches]{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:4px 0 12px}
.af-swatch{width:28px;height:28px;border-radius:999px;border:1px solid var(--border);cursor:pointer;padding:0}
.af-swatch[aria-checked=true]{outline:2px solid var(--accent);outline-offset:2px}
.af-custom{display:flex;align-items:center;gap:6px;color:var(--muted);font-size:${font(theme).meta}px;margin:0}
[data-sortable]{list-style:none;padding:0;margin:4px 0 12px;counter-reset:af}
[data-sortable]>li{display:flex;align-items:center;gap:8px;padding:6px 8px;margin-bottom:4px;border:1px solid var(--border);border-radius:6px;background:var(--field);counter-increment:af}
[data-sortable]>li::before{content:counter(af);color:var(--muted);min-width:1.5ch;font-variant-numeric:tabular-nums}
[data-sortable]>li.af-drag{opacity:.6;border-color:var(--accent)}
.af-grip{cursor:grab;color:var(--muted);user-select:none;touch-action:none}
.af-item{flex:1}
table[data-table]{width:100%;border-collapse:collapse;margin:4px 0 8px}
table[data-table] th,table[data-table] td{border:1px solid var(--border);padding:4px 8px;text-align:left}
table[data-table] th{color:var(--muted);font-weight:600;font-size:${font(theme).meta}px}
table[data-table] td.af-cell{background:var(--field)}
table[data-table] .af-tool{width:1%;border:none;padding:0 0 0 4px}
.af-add{margin-bottom:12px}
.af-locked .af,.af-locked .af-grip,.af-locked .af-custom{display:none}
</style>`;
}

/* 페이지 안에서 도는 스크립트. 문법은 브라우저 기본(ES2020) 그대로 쓴다. */
const SCRIPT = `<script>
(function () {
  var post = function (m) { window.parent.postMessage(m, "*"); };
  var named = function () { return Array.prototype.slice.call(document.body.querySelectorAll("[name]")); };
  var mk = function (tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  var btn = function (text, label, onClick) { var b = mk("button", "af", text); b.type = "button"; b.setAttribute("aria-label", label); b.addEventListener("click", onClick); return b; };

  function swatches(box) {
    var colors = (box.dataset.colors || "").split(",").map(function (s) { return s.trim(); }).filter(Boolean);
    var custom = mk("input"); custom.type = "color";
    var wrap = mk("label", "af-custom", "직접 "); wrap.appendChild(custom);
    var buttons = colors.map(function (color) {
      var b = mk("button", "af-swatch"); b.type = "button"; b.style.background = color; b.dataset.color = color;
      b.setAttribute("role", "radio"); b.setAttribute("aria-label", color); b.title = color;
      b.addEventListener("click", function () { set(color); });
      box.appendChild(b); return b;
    });
    box.appendChild(wrap);
    custom.addEventListener("input", function () { set(custom.value); });
    function set(color) {
      box.dataset.value = color || "";
      buttons.forEach(function (b) { b.setAttribute("aria-checked", String(b.dataset.color.toLowerCase() === (color || "").toLowerCase())); });
      if (/^#[0-9a-f]{6}$/i.test(color || "")) custom.value = color;
    }
    box.afSet = set;
    set(box.dataset.value || "");
  }

  function sortable(list) {
    var refresh = function () {
      var items = list.children;
      for (var i = 0; i < items.length; i++) {
        items[i].querySelector(".af-up").disabled = i === 0;
        items[i].querySelector(".af-down").disabled = i === items.length - 1;
      }
    };
    Array.prototype.slice.call(list.children).forEach(function (li) {
      if (li.dataset.value == null) li.dataset.value = li.textContent.trim();
      var body = mk("span", "af-item"); while (li.firstChild) body.appendChild(li.firstChild);
      var grip = mk("span", "af-grip", "⠿");
      li.appendChild(grip); li.appendChild(body);
      li.appendChild(btn("↑", "위로", function () { if (li.previousElementSibling) list.insertBefore(li, li.previousElementSibling); refresh(); }));
      li.appendChild(btn("↓", "아래로", function () { if (li.nextElementSibling) list.insertBefore(li.nextElementSibling, li); refresh(); }));
      li.querySelectorAll("button")[0].classList.add("af-up");
      li.querySelectorAll("button")[1].classList.add("af-down");
      grip.addEventListener("pointerdown", function (e) {
        if (document.body.classList.contains("af-locked")) return;
        e.preventDefault(); li.classList.add("af-drag");
        var move = function (ev) {
          var over = document.elementFromPoint(ev.clientX, ev.clientY);
          var target = over && over.closest("li");
          if (!target || target === li || target.parentNode !== list) return;
          var r = target.getBoundingClientRect();
          list.insertBefore(li, ev.clientY < r.top + r.height / 2 ? target : target.nextElementSibling);
        };
        var up = function () { li.classList.remove("af-drag"); document.removeEventListener("pointermove", move); document.removeEventListener("pointerup", up); document.removeEventListener("pointercancel", up); refresh(); };
        document.addEventListener("pointermove", move); document.addEventListener("pointerup", up); document.addEventListener("pointercancel", up);
      });
    });
    list.afRefresh = refresh;
    refresh();
  }

  function table(t) {
    var cols = Array.prototype.slice.call(t.querySelectorAll("thead th")).map(function (th) { return th.dataset.col || th.textContent.trim(); });
    var body = t.tBodies[0] || t.appendChild(document.createElement("tbody"));
    var head = t.tHead && t.tHead.rows[0];
    if (head) head.appendChild(mk("th", "af-tool"));
    var decorate = function (tr) {
      while (tr.cells.length < cols.length) tr.insertCell();
      for (var i = 0; i < cols.length; i++) { tr.cells[i].contentEditable = "plaintext-only"; tr.cells[i].classList.add("af-cell"); }
      var tool = tr.insertCell(); tool.className = "af-tool";
      tool.appendChild(btn("✕", "행 삭제", function () { tr.remove(); }));
    };
    var add = function (values) {
      var tr = body.insertRow();
      cols.forEach(function (col) { tr.insertCell().textContent = values && values[col] != null ? String(values[col]) : ""; });
      decorate(tr); return tr;
    };
    Array.prototype.slice.call(body.rows).forEach(decorate);
    var addBtn = btn("+ 행 추가", "행 추가", function () { var tr = add(); tr.cells[0].focus(); });
    addBtn.classList.add("af-add");
    t.insertAdjacentElement("afterend", addBtn);
    t.afCols = cols; t.afAdd = add;
  }

  function range(input) {
    var wrap = mk("span", "af-range"); var out = mk("output", null, input.value);
    input.parentNode.insertBefore(wrap, input); wrap.appendChild(input); wrap.appendChild(out);
    input.addEventListener("input", function () { out.textContent = input.value; });
    input.afOut = out;
  }

  function read() {
    var values = {};
    var bad = null;
    named().forEach(function (el) {
      var n = el.getAttribute("name");
      if (el.matches("[data-sortable]")) { values[n] = Array.prototype.map.call(el.children, function (li) { return li.dataset.value; }); return; }
      if (el.matches("[data-swatches]")) { values[n] = el.dataset.value || null; return; }
      if (el.matches("[data-table]")) {
        values[n] = Array.prototype.map.call(el.tBodies[0] ? el.tBodies[0].rows : [], function (tr) {
          var row = {}; el.afCols.forEach(function (col, i) { row[col] = tr.cells[i].textContent.trim(); }); return row;
        });
        return;
      }
      if (!el.matches("input,select,textarea") || el.disabled || /^(button|submit|reset|image|hidden)$/.test(el.type)) return;
      if (!bad && !el.checkValidity()) bad = el;
      if (el.type === "checkbox") {
        var group = document.body.querySelectorAll('input[type=checkbox][name="' + CSS.escape(n) + '"]');
        if (group.length > 1) { values[n] = values[n] || []; if (el.checked) values[n].push(el.value); }
        else values[n] = el.checked;
      } else if (el.type === "radio") { if (!(n in values)) values[n] = null; if (el.checked) values[n] = el.value; }
      else if (el.type === "number" || el.type === "range") values[n] = el.value === "" ? null : Number(el.value);
      else if (el.tagName === "SELECT" && el.multiple) values[n] = Array.prototype.map.call(el.selectedOptions, function (o) { return o.value; });
      else values[n] = el.value;
    });
    return { values: values, bad: bad };
  }

  function collect() {
    var now = read(), bad = now.bad;
    if (bad) { bad.reportValidity(); bad.focus(); post({ askForm: "invalid", message: (bad.validationMessage || "입력을 확인하세요.") }); return; }
    post({ askForm: "values", values: now.values });
  }

  function fill(values) {
    named().forEach(function (el) {
      var n = el.getAttribute("name");
      if (!(n in values)) return;
      var v = values[n];
      if (el.matches("[data-sortable]") && Array.isArray(v)) {
        v.forEach(function (value) { var li = Array.prototype.find.call(el.children, function (c) { return c.dataset.value === value; }); if (li) el.appendChild(li); });
        if (el.afRefresh) el.afRefresh();
      } else if (el.matches("[data-swatches]")) { if (el.afSet) el.afSet(v || ""); }
      else if (el.matches("[data-table]") && Array.isArray(v) && el.afAdd) {
        Array.prototype.slice.call(el.tBodies[0].rows).forEach(function (tr) { tr.remove(); });
        v.forEach(function (row) { el.afAdd(row); });
      } else if (el.type === "checkbox") el.checked = Array.isArray(v) ? v.indexOf(el.value) >= 0 : !!v;
      else if (el.type === "radio") el.checked = el.value === v;
      else if (el.tagName === "SELECT" && el.multiple && Array.isArray(v)) Array.prototype.forEach.call(el.options, function (o) { o.selected = v.indexOf(o.value) >= 0; });
      else if (el.matches("input,select,textarea")) { el.value = v == null ? "" : String(v); if (el.afOut) el.afOut.textContent = el.value; }
    });
  }

  function lock() {
    document.body.classList.add("af-locked");
    document.body.inert = true;
    Array.prototype.forEach.call(document.body.querySelectorAll("[contenteditable]"), function (c) { c.contentEditable = "false"; });
  }

  window.addEventListener("message", function (e) {
    var m = e.data;
    if (!m || typeof m !== "object") return;
    if (m.askForm === "collect") collect();
    else if (m.askForm === "restore") fill(m.values || {});
    else if (m.askForm === "fill") { fill(m.values || {}); lock(); }
  });

  document.addEventListener("DOMContentLoaded", function () {
    Array.prototype.forEach.call(document.body.querySelectorAll("[data-swatches]"), swatches);
    Array.prototype.forEach.call(document.body.querySelectorAll("[data-sortable]"), sortable);
    Array.prototype.forEach.call(document.body.querySelectorAll("table[data-table]"), table);
    Array.prototype.forEach.call(document.body.querySelectorAll("input[type=range]"), range);
    // 입력·누르기·끌기가 값을 바꾼 뒤에 읽는다.
    ["input", "change", "click", "pointerup", "keyup"].forEach(function (type) {
      document.addEventListener(type, function (e) { if (e.isTrusted) setTimeout(function () { post({ askForm: "draft", values: read().values }); }, 0); });
    });
    post({ askForm: "ready" });
  });
})();
</script>`;

/** 세션의 폼 조각 앞에 컴포넌트 세트를 붙인 문서. 세션 <style> 이 뒤에 와서 기본 스타일을 덮을 수 있다. */
export function formDocument(html: string, theme: PluginTheme) {
  return style(theme) + SCRIPT + html;
}
