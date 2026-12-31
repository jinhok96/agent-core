import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { HtmlFrame, Modal, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Platform, Text, View } from "react-native";
import { listRunCalendar, type CalendarEvent } from "../shared/contracts";
import { shortHome } from "../shared/paths";
import { useFileChanges } from "./data";
import { TranscriptModal } from "./routine-board";
import { RADIUS, SPACE, font } from "./ui";
import { RUN_CALENDAR_PAGE } from "./run-calendar-page";

export const MONO = Platform.select({ web: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", default: "Menlo" });
const CALENDAR_KEY = ["run-calendar"];

function isDark(hex: string): boolean {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
  if (!m) return false;
  const [r, g, b] = m.slice(1).map((v) => parseInt(v, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5;
}

function when(iso: string) {
  return new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" });
}

/** launchd 실행이 남긴 로그 줄. */
function LogModal({ theme, title, log, onClose }: { theme: PluginTheme; title: string; log: NonNullable<CalendarEvent["log"]>; onClose(): void }) {
  return (
    <Modal title={title} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, fontFamily: MONO }}>
          {shortHome(log.path)}
        </Text>
        <View style={{ padding: SPACE[2], borderRadius: RADIUS.md, backgroundColor: theme.colors.surface0 }}>
          {log.lines.map((line, i) => (
            <Text key={i} selectable style={{ color: theme.colors.foreground, fontSize: font(theme).meta, fontFamily: MONO, lineHeight: font(theme).meta + 6 }}>
              {line}
            </Text>
          ))}
        </View>
      </Modal.Content>
    </Modal>
  );
}

/**
 * 자동 작업·루틴 달력. 예약 작업·하트비트·launchd 작업의 지난 실행과 다음 실행을 한 달력에 그린다.
 * 그리기는 HtmlFrame 안 페이지(run-calendar-page.ts), 모으기는 서버 RPC(calendar.list)가 한다.
 * 실행을 누르면 세션으로 가고(보관된 세션은 대화 보기), launchd 실행은 그 실행의 로그를 띄운다.
 */
export function RunCalendar({ theme, navigation }: Pick<PluginScreenProps, "theme" | "navigation">) {
  const fetchCalendar = useRpc(listRunCalendar);
  const frame = useRef<HtmlFrameHandle>(null);
  // 페이지가 (다시) 뜰 때마다 늘려 테마·데이터를 다시 보낸다.
  const [ready, setReady] = useState(0);
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [reading, setReading] = useState<{ agentId: string; title: string } | null>(null);
  const [log, setLog] = useState<{ title: string; log: NonNullable<CalendarEvent["log"]> } | null>(null);
  // 실행이 끝나 기록이 쌓이거나(routines), 루틴 세션·로그가 바뀌면 다시 읽는다.
  useFileChanges("routines", CALENDAR_KEY);
  useFileChanges("sessions", CALENDAR_KEY);
  useFileChanges("automations", CALENDAR_KEY);
  const query = useQuery({
    queryKey: [...CALENDAR_KEY, range?.from, range?.to],
    queryFn: () => fetchCalendar(range!),
    enabled: range !== null,
    placeholderData: keepPreviousData,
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
    if (!ready || !range) return;
    if (query.error) frame.current?.postMessage({ type: "error", message: (query.error as Error).message });
    // keepPreviousData 로 앞 기간 데이터가 남아 있으면 페이지가 기간이 달라 버린다.
    else if (query.data && !query.isPlaceholderData) frame.current?.postMessage({ type: "data", from: range.from, to: range.to, data: query.data, loading });
    else frame.current?.postMessage({ type: "loading" });
  }, [ready, range, query.data, query.isPlaceholderData, query.error, loading]);

  const onMessage = (message: unknown) => {
    const m = message as { type?: string; from?: unknown; to?: unknown; id?: unknown } | null;
    if (m?.type === "ready") setReady((n) => n + 1);
    else if (m?.type === "range" && typeof m.from === "string" && typeof m.to === "string") setRange({ from: m.from, to: m.to });
    else if (m?.type === "open" && typeof m.id === "string") {
      const event = query.data?.events.find((e) => e.id === m.id);
      if (!event) return;
      const lane = query.data?.lanes.find((l) => l.id === event.lane);
      const title = `${lane?.name ?? event.lane} 실행 · ${when(event.at)}`;
      if (event.agentId) {
        if (event.archived) setReading({ agentId: event.agentId, title });
        else navigation?.openAgent({ agentId: event.agentId });
      } else if (event.log) setLog({ title, log: event.log });
    }
  };

  return (
    <>
      <HtmlFrame ref={frame} html={RUN_CALENDAR_PAGE} fill scrollEnabled onMessage={onMessage} />
      {reading ? (
        <TranscriptModal
          theme={theme}
          title={reading.title}
          agentId={reading.agentId}
          onClose={() => setReading(null)}
          onOpenSession={() => {
            navigation?.openAgent({ agentId: reading.agentId });
            setReading(null);
          }}
        />
      ) : null}
      {log ? <LogModal theme={theme} title={log.title} log={log.log} onClose={() => setLog(null)} /> : null}
    </>
  );
}
