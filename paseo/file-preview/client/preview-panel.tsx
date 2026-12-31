import type { PluginFilePanelProps } from "@getpaseo/plugin/client";
import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { Icon, Loading } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { previewUrl } from "../shared/contracts";
import { mountFrame, reachableUrl, reportUse, type MountedFrame } from "./web";

/*
 * HTML·SVG 파일 탭. 플러그인 서버(127.0.0.1)가 그 파일을 서빙한 주소를 iframe 으로 넣어 상대경로 이미지·CSS·JS 가 살아나게 한다.
 * 다른 기기에서는 그 주소가 자기 자신을 가리키므로 설정한 데몬 컴퓨터 주소로 바꾼다(reachableUrl).
 * 파일이 바뀌면 다시 읽는다.
 */
export function PreviewPanel({ file, theme }: PluginFilePanelProps) {
  const fetchUrl = useRpc(previewUrl);
  const host = useRef<View>(null);
  const frame = useRef<MountedFrame | null>(null);
  const [preview, setPreview] = useState<{ url: string; root: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    reportUse("file-preview", "preview");
    setPreview(null);
    setError(null);
    fetchUrl({ path: file.path })
      .then(async (result) => ({ ...result, url: await reachableUrl(result.url, result.remoteHost) }))
      .then(
        (result) => alive && setPreview(result),
        (e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)),
      );
    return () => {
      alive = false;
    };
  }, [file.path, fetchUrl]);

  useEffect(() => {
    if (!preview) return;
    const mounted = mountFrame(host.current, preview.url);
    frame.current = mounted;
    const stop = file.watch((event) => {
      if (event.type === "changed") mounted?.reload();
    });
    return () => {
      stop();
      mounted?.destroy();
      frame.current = null;
    };
  }, [preview, file]);

  const { colors } = theme;
  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: colors.border }}>
        <Text numberOfLines={1} style={{ flex: 1, fontSize: theme.fontSize?.sm ?? 12, color: colors.foregroundMuted }}>
          {preview ? `상대경로 기준: ${preview.root}` : " "}
        </Text>
        <ToolbarButton icon="RotateCw" label="새로고침" color={colors.foregroundMuted} onPress={() => frame.current?.reload()} />
        <ToolbarButton icon="ExternalLink" label="브라우저에서 열기" color={colors.foregroundMuted} onPress={() => preview && void openExternalUrl(preview.url)} />
      </View>
      <View ref={host} style={{ flex: 1, minHeight: 0 }} />
      {!preview && (
        <View style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center", padding: 16 }}>
          {error ? <Text style={{ color: colors.statusDanger }}>미리보기를 띄우지 못했습니다: {error}</Text> : <Loading />}
        </View>
      )}
    </View>
  );
}

function ToolbarButton({ icon, label, color, onPress }: { icon: string; label: string; color: string; onPress(): void }) {
  return (
    <Pressable accessibilityLabel={label} onPress={onPress} style={{ padding: 4, borderRadius: 4 }}>
      <Icon name={icon} size={14} color={color} />
    </Pressable>
  );
}
