import type { PluginClientContext } from "@getpaseo/plugin/client";
import { listenSendShortcut } from "./client/web";

export default function contribute(client: PluginClientContext) {
  // 입력칸에 포커스가 없어도 ⌘/Ctrl+Enter 로 지금 보고 있는 세션의 입력칸 내용을 보낸다.
  return listenSendShortcut(() => {
    const composer = client.composers({ focused: true })[0];
    if (!composer) return false;
    return composer.focus().then(
      () => true,
      () => false,
    );
  });
}
