/**
 * 빠른 문자열 해시(FNV-1a 32비트 두 벌 + 길이). 휴대폰 앱(Hermes)에는 crypto.subtle 이 없어, 저장할 때
 * 「그사이 서버 파일이 바뀌었는지」 를 원문 대신 이 값으로 비교한다. 서버와 앱이 같은 함수를 쓴다.
 */
export function quickHash(text: string | null) {
  if (text === null) return "";
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 13);
  }
  return `${text.length.toString(36)}-${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
}
