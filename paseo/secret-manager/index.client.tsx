import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarFooterIcon } from "@getpaseo/plugin/client/ui";
import { whileShown } from "./client/core/pinned-host";
import { SecretsScreen } from "./client/secrets-screen";

function SecretsItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return <SidebarFooterIcon icon="KeyRound" label="시크릿" active={currentScreen?.screenId === "secrets"} onPress={() => openScreen({ screenId: "secrets" })} />;
}

/** 사이드바를 다른 호스트로 고정한 동안에는 나오지 않는다. */
export default (client: PluginClientContext) => whileShown(client, contribute);

function contribute(client: PluginClientContext) {
  client.addScreen({ id: "secrets", title: "시크릿", Component: SecretsScreen });
  client.addSidebarFooterIcon({ id: "secrets", title: "시크릿", Component: SecretsItem });
  return () => {};
}
