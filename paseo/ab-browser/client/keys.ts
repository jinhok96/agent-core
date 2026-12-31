declare const navigator: { userAgent: string } | undefined;
const MAC = typeof navigator === "undefined" || /Mac/.test(navigator.userAgent);
/** 맥의 단축키 글을 이 기기의 것으로 바꾼다(Windows 는 ⌘ 대신 Ctrl). */
export const keys = (text: string) => (MAC ? text : text.replace(/⌥⌘|⌘⇧/g, "Ctrl+Shift+").replace(/⌘/g, "Ctrl+"));
