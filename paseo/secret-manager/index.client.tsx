import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarFooterIcon } from "@getpaseo/plugin/client/ui";
import { SecretsScreen } from "./client/secrets-screen";

function SecretsItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return <SidebarFooterIcon icon="KeyRound" label="시크릿" active={currentScreen?.screenId === "secrets"} onPress={() => openScreen({ screenId: "secrets" })} />;
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "secrets", title: "시크릿", Component: SecretsScreen });
  client.addSidebarFooterIcon({ id: "secrets", title: "시크릿", Component: SecretsItem });
  return () => {};
}
