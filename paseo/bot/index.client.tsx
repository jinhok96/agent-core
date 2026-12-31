import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarFooterIcon } from "@getpaseo/plugin/client/ui";
import { useEffect } from "react";
import { whileShown } from "./client/core/pinned-host";
import { getGhost, setLink } from "./client/link";
import { registerPill } from "./client/pill";
import { BotScreen } from "./client/screen";
import { startGhost } from "./client/web";

/** 유령이 있으면 부르고(재워 뒀으면 깨우고), 없는 앱에서는 봇 화면을 연다. */
function BotItem({ theme, navigation, currentScreen, openScreen }: PluginSidebarItemProps) {
  useEffect(() => setLink({ theme, navigation }), [theme, navigation]);
  const press = () => {
    const ghost = getGhost();
    if (ghost) ghost.toggle();
    else openScreen({ screenId: "bot" });
  };
  return <SidebarFooterIcon icon="Ghost" label="몽실이" active={currentScreen?.screenId === "bot"} onPress={press} />;
}

/** 사이드바를 다른 호스트로 고정한 동안에는 나오지 않는다. */
export default (client: PluginClientContext) => whileShown(client, contribute);

function contribute(client: PluginClientContext) {
  client.addScreen({ id: "bot", title: "몽실이", Component: BotScreen });
  client.addSidebarFooterIcon({ id: "bot", title: "몽실이", Component: BotItem });
  registerPill(client);
  return startGhost(client);
}
