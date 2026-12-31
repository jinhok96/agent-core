// ab-settle(~/.claude/scripts/ab-settle.sh)이 화면이 조용한지 볼 때 진행 중인 fetch·XHR 수를 세는 init 스크립트.
// 페이지 동작은 바꾸지 않고 원래 fetch·XHR 를 그대로 부른다.
(() => {
  if (window.__abInflight !== undefined) return;
  window.__abInflight = 0;
  const done = () => { window.__abInflight--; };
  const f = window.fetch;
  if (f) window.fetch = function (...a) { window.__abInflight++; return f.apply(this, a).finally(done); };
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...a) { window.__abInflight++; this.addEventListener('loadend', done, { once: true }); return send.apply(this, a); };
})();
