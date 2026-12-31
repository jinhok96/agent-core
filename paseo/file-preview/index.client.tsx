import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import { extensions } from "./client/extensions";
import { PreviewPanel } from "./client/preview-panel";
import { PREVIEW_EXTENSIONS } from "./shared/contracts";

export default function contribute(client: PluginClientContext) {
  const stops = extensions.map((extend) => extend(client));
  // 휴대폰 앱에는 iframe 이 없다. 거기서는 dispatch-board 가 「미리보기」 패널을 등록한다.
  if (Platform.OS === "web")
    stops.push(client.addFilePanel({ id: "preview", title: "미리보기(상대경로)", icon: "Globe", files: { extensions: PREVIEW_EXTENSIONS }, Component: PreviewPanel }));
  return () => stops.forEach((stop) => stop?.());
}
