/* 플러그인 화면 코드는 DOM 라이브러리 없이 타입 검사하므로 쓰는 전역만 느슨하게 선언한다. */
declare const window: { localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void } };
declare const Storage: { prototype: { setItem(this: unknown, key: string, value: string): void } };

/**
 * Paseo 가 로컬 저장소의 key 에 쓸 때마다 그 값을 넘긴다(웹·데스크톱 전용). 같은 창의 쓰기는 storage 이벤트가 오지 않아
 * setItem 을 감싼다. 푸는 함수는 그 사이 다른 코드가 다시 감쌌으면 건드리지 않는다.
 */
const storageListeners = new Map<string, Set<(raw: string) => void>>();
let storagePatch: { original: (typeof Storage.prototype)["setItem"]; patched: (typeof Storage.prototype)["setItem"] } | null = null;

export function onLocalStorageWrite(key: string, listener: (raw: string) => void): () => void {
  const proto = Storage.prototype;
  if (!storagePatch) {
    const original = proto.setItem;
    const patched = function (this: unknown, key: string, value: string) {
      original.call(this, key, value);
      const listeners = storageListeners.get(key);
      if (!listeners || this !== window.localStorage) return;
      // 리스너 예외가 Paseo 의 저장 호출로 올라가지 않게 하나씩 막는다.
      for (const l of [...listeners]) {
        try {
          l(value);
        } catch (error) {
          console.error("[agent-core] 로컬 저장 감시 실패", key, error);
        }
      }
    };
    proto.setItem = patched;
    storagePatch = { original, patched };
  }
  const listeners = storageListeners.get(key) ?? new Set();
  listeners.add(listener);
  storageListeners.set(key, listeners);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) storageListeners.delete(key);
    if (storageListeners.size || !storagePatch) return;
    if (proto.setItem === storagePatch.patched) proto.setItem = storagePatch.original;
    storagePatch = null;
  };
}
