import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useEffect } from "react";
import { Platform } from "react-native";
import { SidebarFooterIcon } from "@getpaseo/plugin/client/ui";
import { whileShown } from "./client/core/pinned-host";
import { StatsScreen } from "./client/stats-screen";
import { startNativeCapture } from "./client/native";
import { startUsageCapture } from "./client/web";
import { appendEvents } from "./shared/contracts";

function StatsItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return <SidebarFooterIcon icon="ChartColumn" label="사용 통계" active={currentScreen?.screenId === "stats"} onPress={() => openScreen({ screenId: "stats" })} />;
}

/** 휴대폰 앱에서 대화를 연 때를 남긴다. 그리는 것은 없다. */
function ChatVisit() {
  useEffect(() => (globalThis as { __paseoUsage?: { visit(path: string): () => void } }).__paseoUsage?.visit("/h/-/workspace"), []);
  return null;
}

/** 사이드바를 다른 호스트로 고정한 동안에는 나오지 않는다. */
export default (client: PluginClientContext) => whileShown(client, contribute);

function contribute(client: PluginClientContext) {
  client.addScreen({ id: "stats", title: "사용 통계", Component: StatsScreen });
  client.addSidebarFooterIcon({ id: "stats", title: "사용 통계", Component: StatsItem });
  const send: Parameters<typeof startUsageCapture>[0] = (events) => client.rpc(appendEvents, { events });
  if (Platform.OS === "web") return startUsageCapture(send);
  client.addComposerPillItem({ id: "visit", title: "사용 기록", Component: ChatVisit });
  return startNativeCapture(send);
}
