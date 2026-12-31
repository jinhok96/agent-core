import { Platform } from "react-native";

const CHUNK = 0x8000;

/** RPC 가 바이트로 보낸 UTF-8 글. Hermes 의 TextDecoder 는 JS 로 돌아 몇 MB 에 수 초가 걸리므로 모바일에서는 엔진 내장 함수로 푼다. */
export function decodeUtf8(bytes: Uint8Array) {
  if (Platform.OS === "web") return new TextDecoder().decode(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]);
  return decodeURIComponent(escape(binary));
}
