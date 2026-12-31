import { Platform } from "react-native";

/*
 * 채팅 이미지의 blob URL 을 바로 폐기하지 않고 미룬다(웹·데스크톱 전용).
 * Paseo 0.21.x 는 채팅 이미지 캐시(capacity 200)가 항목을 내보낼 때 blob URL 을 폐기하는데,
 * 화면에 남은 썸네일·다시 마운트된 메시지·확대 화면(라이트박스)이 그 URL 을 계속 쓴다.
 * 그러면 썸네일이 깨지거나 확대하면 「이미지를 불러올 수 없습니다」가 뜬다
 * (packages/app/src/assistant-image/acquisition-cache.ts, components/markdown/images.ts).
 * 이미지 blob 의 폐기 요청은 최근 KEEP 개까지 미루고, 넘치면 화면의 img 가 쓰지 않는 오래된 것부터 실제로 폐기한다.
 * 플러그인을 리로드해도 그 전에 만든 이미지 URL 을 계속 지키도록 목록은 globalThis 에 둔다
 * (모듈 안에 두면 리로드 뒤 기존 이미지가 목록에 없어 곧바로 폐기되고 깨졌다).
 */
const KEEP = 120;
const STATE_KEY = "__paseoImageBlobKeep";

type KeepState = {
  images: Set<string>;
  deferred: Set<string>;
  /** 처음 감싸기 전의 진짜 URL 함수. 리로드 순서가 어떻든 옛 모듈의 감싼 함수를 원본으로 잡지 않게 한 번만 받는다. */
  create: typeof URL.createObjectURL;
  revoke: typeof URL.revokeObjectURL;
};

declare const document: { querySelector(selector: string): unknown };
declare const CSS: { escape(value: string): string };

export function startImageBlobKeep(): () => void {
  if (Platform.OS !== "web" || typeof URL === "undefined") return () => {};
  const g = globalThis as { [STATE_KEY]?: KeepState };
  // deferred: 폐기를 미룬 URL. 넣은 순서가 오래된 순서다.
  // 예전 모양의 상태(원본 함수가 빠진 것)가 남아 있어도 빈 칸만 채운다. 원본을 못 구하면 감싸지 않는다(모든 blob 생성이 깨지지 않게).
  const state = (g[STATE_KEY] ??= {} as KeepState);
  state.images ??= new Set();
  state.deferred ??= new Set();
  if (typeof state.create !== "function") state.create = URL.createObjectURL;
  if (typeof state.revoke !== "function") state.revoke = URL.revokeObjectURL;
  const { images, deferred, create: originalCreate, revoke: originalRevoke } = state;
  if (typeof originalCreate !== "function" || typeof originalRevoke !== "function") return () => {};

  const inUse = (url: string) => document.querySelector(`img[src="${CSS.escape(url)}"]`) !== null;

  const create = function (obj: Blob) {
    const url = originalCreate.call(URL, obj);
    if (obj instanceof Blob && obj.type.startsWith("image/")) images.add(url);
    return url;
  };
  const revoke = function (url: string) {
    if (!images.has(url)) return originalRevoke.call(URL, url);
    deferred.delete(url);
    deferred.add(url);
    for (const old of deferred) {
      if (deferred.size <= KEEP) break;
      if (inUse(old)) continue;
      deferred.delete(old);
      images.delete(old);
      originalRevoke.call(URL, old);
    }
  };

  URL.createObjectURL = create;
  URL.revokeObjectURL = revoke;

  return () => {
    // 리로드로 새 모듈이 먼저 감쌌으면 그쪽을 남긴다.
    if (URL.createObjectURL === create) URL.createObjectURL = originalCreate;
    if (URL.revokeObjectURL === revoke) URL.revokeObjectURL = originalRevoke;
  };
}
