import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { HtmlFrame, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { type RANGE_DAYS, sessionStats } from "../shared/session-cost";
import { SESSION_COST_PAGE } from "./session-cost-page";

type Days = (typeof RANGE_DAYS)[number];

// 배경색 밝기로 차트 팔레트의 라이트·다크 단계를 고른다(dataviz 팔레트는 모드마다 따로 검증된 값).
function isDark(color: string): boolean {
  const hex = color.match(/^#([0-9a-f]{6})/i)?.[1];
  const rgb = hex ? [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) : (color.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number);
  if (rgb.length < 3) return false;
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] < 128;
}

/** 「사용 통계」 화면의 「세션 비용」 탭. 차트는 HtmlFrame 안 페이지(session-cost-page.ts)가 그리고, 집계는 서버 RPC 가 한다. */
export function SessionCostView({ theme, navigation, days }: Pick<PluginScreenProps, "theme" | "navigation"> & { days: Days }) {
  const fetchSessions = useRpc(sessionStats);
  const [ready, setReady] = useState(false);
  const frame = useRef<HtmlFrameHandle>(null);
  const query = useQuery({
    queryKey: ["usage-log", "session-cost", days],
    queryFn: () => fetchSessions({ days }),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });

  useEffect(() => {
    if (ready) frame.current?.postMessage({ type: "theme", dark: isDark(theme.colors.surface0), colors: theme.colors });
  }, [ready, theme]);

  useEffect(() => {
    if (!ready) return;
    if (query.isFetching) frame.current?.postMessage({ type: "loading" });
    else if (query.data) frame.current?.postMessage({ type: "data", ...query.data });
  }, [ready, query.data, query.isFetching]);

  const onMessage = (message: unknown) => {
    const m = message as { type?: string; agentId?: string } | null;
    if (m?.type === "ready") setReady(true);
    else if (m?.type === "open" && m.agentId) navigation?.openAgent({ agentId: m.agentId });
  };

  return (
    <View style={{ flex: 1 }}>
      {query.error ? (
        <Text style={{ color: theme.colors.statusDanger, padding: 12, fontSize: theme.fontSize?.sm ?? 13 }}>집계 실패: {(query.error as Error).message}</Text>
      ) : null}
      <HtmlFrame ref={frame} html={SESSION_COST_PAGE} fill scrollEnabled onMessage={onMessage} />
    </View>
  );
}
