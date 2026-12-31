/** 개발 서버로 보는 주소(location.hostname 에 대는 정규식 글). */
export const LOCAL_RE = String.raw`/^(localhost|127\.|0\.0\.0\.0$|\[::1\]$)|\.(localhost|ts\.net)$/`;

/**
 * 개발 서버 페이지가 뜨기 전에 심는 React 개발용 갈고리. React 는 뜰 때 이 자리에 렌더러를 넘기고, 개발용 렌더러에는 props 를 바꿔
 * 다시 그리는 함수(overrideProps)가 있다. 「바로 조절」이 컴포넌트 옵션을 바꿔 보일 때 쓴다. react-refresh 는 이미 있는 갈고리에 얹힌다.
 */
export const REACT_HOOK_JS = `(() => { if (!${LOCAL_RE}.test(location.hostname) || window.__REACT_DEVTOOLS_GLOBAL_HOOK__) return;
  const renderers = new Map(), nop = () => {};
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { renderers, supportsFiber: true, inject: (r) => { const id = renderers.size + 1; renderers.set(id, r); return id; }, onScheduleFiberRoot: nop, onCommitFiberRoot: nop, onCommitFiberUnmount: nop, onPostCommitFiberRoot: nop, setStrictMode: nop, checkDCE: nop }; })()`;
