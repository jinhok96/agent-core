/**
 * 페이지 안에서 요소의 선택자를 만드는 함수들. 「바로 조절」의 순서로 옮겨 둔 요소가 있으면 옮기기 전(코드에 있는 그대로)의 자리로 센다.
 * step 은 한 단계(태그와 몇 번째인지), pathTo 는 id·data-testid 를 만나면 멈추는 짧은 선택자다.
 */
export const PATH_JS = `
  const upOf = (n) => window.__abTune?.up?.(n) ?? n.parentElement, kidsOf = (p) => window.__abTune?.kids?.(p) ?? Array.from(p.children);
  const step = (n) => { const p = upOf(n), same = p ? kidsOf(p).filter((c) => c.tagName === n.tagName) : [];
    return n.tagName.toLowerCase() + (same.length > 1 ? ":nth-of-type(" + (same.indexOf(n) + 1) + ")" : ""); };
  const pathTo = (el) => { const path = [];
    for (let n = el; n && n.nodeType === 1 && path.length < 6; n = upOf(n)) {
      if (n.id) { path.unshift(n.tagName.toLowerCase() + "#" + CSS.escape(n.id)); break; }
      const tid = n.getAttribute("data-testid");
      if (tid) { path.unshift(n.tagName.toLowerCase() + '[data-testid="' + CSS.escape(tid) + '"]'); break; }
      path.unshift(step(n)); }
    return path.join(" > "); };`;
