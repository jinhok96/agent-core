import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { SETTINGS } from "./server/core/config";
import { extensions } from "./server/extensions";
import { startPreviewServer, type PreviewServer } from "./server/preview-server";
import { previewUrl } from "./shared/contracts";

/** 이 데몬을 다른 기기의 앱에서도 쓸 때, 이 컴퓨터의 127.0.0.1 로 이어지는 주소(VPN 등). */
const settings = z.object({ remoteHost: z.string().optional() }).parse(SETTINGS);

/*
 * Paseo 는 채팅의 파일 이름(`a.html`)을 워크스페이스 폴더 기준으로만 열어, 다른 폴더의 파일은 이름만 쓰면 열리지 않는다.
 * 세션이 파일을 가리킬 때 전체 경로를 쓰게 한다.
 */
const PROMPT = [
  "사용자에게 열어 보라고 하거나 결과물로 알려 주는 파일은 이름만 쓰지 않고 절대 경로(홈 아래면 ~/… 도 됨)를 인라인 코드로 쓴다.",
  "Paseo 는 채팅의 파일 경로를 눌러 바로 열고 이름만 있으면 워크스페이스 폴더 기준으로만 찾기 때문이다.",
  "HTML 은 Paseo 파일 탭(「미리보기(상대경로)」)에서 열리므로 Chrome 으로 열라고 하지 않는다.",
].join(" ");

export default function contribute(server: PluginServerContext) {
  // 미리보기 서버는 처음 쓸 때 띄운다.
  let preview: Promise<PreviewServer> | null = null;
  server.handle(previewUrl, async ({ path }) => {
    // 기동이 한 번 실패해도 다음 요청에 다시 띄운다(실패한 약속을 붙들고 있지 않게).
    preview ??= startPreviewServer().catch((error: unknown) => {
      preview = null;
      throw error;
    });
    return { ...(await (await preview).urlFor(path)), remoteHost: settings.remoteHost };
  });
  server.addHook("agent.open.before", async ({ request }) => {
    if (request.background || request.purpose !== "interactive") return undefined;
    return { ...request, appendSystemPrompt: [...(request.appendSystemPrompt ?? []), PROMPT] };
  });
  const stops = extensions.map((extend) => extend(server));
  return () => {
    for (const stop of stops) stop?.();
    void preview?.then((p) => p.close(), () => {});
  };
}
