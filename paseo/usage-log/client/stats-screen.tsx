import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { HtmlFrame, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { usageStats } from "../shared/contracts";
import { Segmented } from "./segmented";
import { SessionCostView } from "./session-cost";
import { STATS_PAGE } from "./stats-page";

/** Paseo 0.20 전 앱은 HtmlFrame 을 내보내지 않는다(undefined). */
const HAS_HTML_FRAME = (HtmlFrame as typeof HtmlFrame | undefined) !== undefined;
/** 첫 집계가 이보다 오래 걸리면 대화 기록을 처음 읽는 중이라고 알린다. */
const SLOW_MS = 3_000;

function isDark(hex: string): boolean {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
  if (!m) return false;
  const [r, g, b] = m.slice(1).map((v) => parseInt(v, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5;
}

const TABS = [
  ["app", "앱 사용"],
  ["cost", "세션 비용"],
] as const;
type Tab = (typeof TABS)[number][0];

/** 기간. 0 은 전체이고, 세션 비용은 30일까지만 센다. */
const PERIODS = [
  [7, "7일"],
  [14, "14일"],
  [30, "30일"],
  [0, "전체"],
] as const;
type Period = (typeof PERIODS)[number][0];

/** 사용 통계 화면. 첫 줄에서 앱 사용·세션 비용과 기간을 고르고, 기간은 두 탭이 같이 쓴다. */
export function StatsScreen({ theme, layout, navigation }: PluginScreenProps) {
  const [tab, setTab] = useState<Tab>("app");
  const [days, setDays] = useState<Period>(7);
  const c = theme.colors;
  if (!HAS_HTML_FRAME) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: c.surface0 }}>
        <Text style={{ color: c.foregroundMuted }}>사용 통계는 Paseo 0.20 이상에서 보입니다.</Text>
      </View>
    );
  }
  const compact = layout.compact;
  const costDays = days || 30;
  return (
    <View style={{ flex: 1, backgroundColor: c.surface0 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12, paddingHorizontal: compact ? 12 : 24, paddingVertical: 12 }}>
        <Segmented<Tab> theme={theme} compact={compact} label="보기" value={tab} options={TABS} onChange={setTab} />
        <Segmented<Period>
          theme={theme}
          compact={compact}
          label="기간"
          value={tab === "app" ? days : costDays}
          options={tab === "app" ? PERIODS : PERIODS.filter(([id]) => id !== 0)}
          onChange={setDays}
        />
      </View>
      {tab === "app" ? <AppUsageView theme={theme} days={days} /> : <SessionCostView theme={theme} navigation={navigation} days={costDays} />}
    </View>
  );
}

/** 앱 사용 탭. 차트는 HtmlFrame 안 페이지(stats-page.ts)가 그리고, 집계는 서버 RPC 가 한다. */
function AppUsageView({ theme, days }: Pick<PluginScreenProps, "theme"> & { days: number }) {
  const fetchStats = useRpc(usageStats);
  const frame = useRef<HtmlFrameHandle>(null);
  // 페이지가 (다시) 뜰 때마다 늘려 테마·데이터를 다시 보낸다.
  const [ready, setReady] = useState(0);
  const query = useQuery({
    queryKey: ["usage-log-stats", days],
    queryFn: () => fetchStats({ days }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
  const c = theme.colors;

  useEffect(() => {
    if (!ready) return;
    frame.current?.postMessage({
      type: "theme",
      dark: isDark(c.surface0),
      colors: { page: c.surface0, surface: c.surface1, fg: c.foreground, muted: c.foregroundMuted, border: c.border, accent: c.accent },
    });
  }, [ready, c.surface0, c.surface1, c.foreground, c.foregroundMuted, c.border, c.accent]);

  const loading = query.isFetching;
  useEffect(() => {
    if (!ready) return;
    if (query.error) frame.current?.postMessage({ type: "error", message: (query.error as Error).message });
    else if (query.data) frame.current?.postMessage({ type: "data", stats: query.data, loading });
    else frame.current?.postMessage({ type: "loading" });
  }, [ready, query.data, query.error, loading]);

  useEffect(() => {
    if (!ready || !loading) return;
    const timer = setTimeout(() => frame.current?.postMessage({ type: "loading", slow: true }), SLOW_MS);
    return () => clearTimeout(timer);
  }, [ready, loading]);

  const onMessage = (message: unknown) => {
    if ((message as { type?: string } | null)?.type === "ready") setReady((n) => n + 1);
  };

  return <HtmlFrame ref={frame} html={STATS_PAGE} fill scrollEnabled onMessage={onMessage} />;
}
