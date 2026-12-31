import type { PluginClientContext, PluginFilePanelProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { PREVIEW_EXTENSIONS } from "../../../shared/contracts";
import { summary } from "../../../shared/ext/acme/contracts";

function SummaryPanel({ file, theme }: PluginFilePanelProps) {
  const fetchSummary = useRpc(summary);
  const [text, setText] = useState("요약하는 중");
  useEffect(() => {
    let alive = true;
    fetchSummary({ path: file.path }).then(
      (result) => alive && setText(result.summary),
      (error: unknown) => alive && setText(`요약하지 못했습니다: ${String(error)}`),
    );
    return () => {
      alive = false;
    };
  }, [file.path, fetchSummary]);
  return (
    <View style={{ flex: 1, padding: 16, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14 }}>{text}</Text>
    </View>
  );
}

/** 화면 확장 예시: 본체가 여는 파일에 「요약」 패널을 하나 더 붙인다. */
export default (client: PluginClientContext) =>
  client.addFilePanel({ id: "acme-summary", title: "요약", icon: "Text", files: { extensions: PREVIEW_EXTENSIONS }, Component: SummaryPanel });
