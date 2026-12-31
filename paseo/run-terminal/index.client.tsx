import type { PluginClientContext } from "@getpaseo/plugin/client";
import { RunBlock } from "./client/run-block";
import { createRunStore } from "./client/store";
import { resultSource } from "./shared/contracts";
import { SHELL_LANGUAGES } from "./shared/command";

export default function contribute(client: PluginClientContext) {
  if (!client.addCodeBlockRenderer) return () => {};
  const store = createRunStore(client);
  client.addAttachmentSource(resultSource);
  const remove = client.addCodeBlockRenderer({
    id: "run",
    languages: SHELL_LANGUAGES,
    render(input) {
      // 다 쓰이지 않은 명령은 실행하지 못하게 원래 코드 블록으로 둔다. 파일 미리보기 등 세션 밖도 그대로 둔다.
      if (input.context !== "agent" || input.phase === "streaming" || !input.closed || !input.code.trim()) return null;
      return <RunBlock code={input.code} agentId={input.agentId} theme={input.theme} store={store} />;
    },
  });
  return () => {
    remove();
    store.stop();
  };
}
