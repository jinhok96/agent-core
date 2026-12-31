import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Platform, Text, View } from "react-native";
import { listAutomations, type AutomationJob } from "../shared/contracts";
import { Cell, CENTERED, DetailBlock, DetailHead, Facts, ListDetail, ListRow, Refresh, StateText, Toolbar, useSelection } from "./list-detail";
import { Empty, font, RADIUS, RUNNING_ICON, Segmented, SPACE, WEIGHT, type Tone } from "./ui";
import { RunCalendar } from "./run-calendar";
import { useFileChanges } from "./data";

const MONO = Platform.select({ web: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", default: "Menlo" });

function jobState(job: AutomationJob): { tone: Tone; icon: string; label: string; rank: number } {
  if (!job.loaded) return { tone: "muted", icon: "CirclePause", label: "꺼짐", rank: 3 };
  if (job.running) return { tone: "running", icon: RUNNING_ICON, label: "실행 중", rank: 1 };
  if (job.lastExit != null && job.lastExit !== 0) return { tone: "danger", icon: "CircleAlert", label: `실패 (${job.lastExit})`, rank: 0 };
  return { tone: "success", icon: "CircleCheck", label: "대기", rank: 2 };
}

const home = (path: string) => path.replace(/[A-Za-z]:\\Users\\[^\\]+|\/Users\/[^/]+/g, "~");

/** 오른쪽 내용: 하는 일, 일정, 최근 로그, 명령. 문제가 있을 때 먼저 볼 로그를 명령보다 위에 둔다. */
function JobDetail({ theme, job }: { theme: PluginTheme; job: AutomationJob }) {
  const state = jobState(job);
  const mono = { fontSize: font(theme).meta, fontFamily: MONO, lineHeight: font(theme).meta + 7 };
  return (
    <>
      <DetailHead theme={theme} eyebrow={<StateText flush theme={theme} tone={state.tone} icon={state.icon} label={state.tone === "danger" ? `마지막 실행 실패 (종료 코드 ${job.lastExit})` : state.label} />} title={job.name} />
      {job.description ? (
        <Text selectable style={{ color: theme.colors.foreground, fontSize: font(theme).body, lineHeight: font(theme).body + 8 }}>
          {job.description}
        </Text>
      ) : null}
      <Facts
        theme={theme}
        rows={[
          ["일정", job.schedule],
          ["등록 이름", job.label],
        ]}
      />
      {job.logPath ? (
        <DetailBlock theme={theme} title="최근 로그">
          {job.logTail.length > 0 ? (
            <View style={{ padding: SPACE[3], borderRadius: RADIUS.lg, backgroundColor: theme.colors.surface1 }}>
              {job.logTail.map((line, i) => (
                <Text key={i} selectable style={{ ...mono, color: theme.colors.foreground }}>
                  {line}
                </Text>
              ))}
            </View>
          ) : (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body }}>아직 남긴 로그가 없습니다</Text>
          )}
          <Text selectable style={{ ...mono, color: theme.colors.foregroundMuted }}>
            {home(job.logPath)}
          </Text>
        </DetailBlock>
      ) : null}
      <DetailBlock theme={theme} title="명령">
        <Text selectable style={{ ...mono, color: theme.colors.foregroundMuted }}>
          {home(job.command)}
        </Text>
      </DetailBlock>
    </>
  );
}

const AUTOMATIONS_KEY = ["automations"];

/** 사이드바 「자동 작업」 화면. 이 컴퓨터의 launchd(Windows 는 작업 스케줄러)에 등록한 작업(설정 launchdPrefix)을 보여 준다. 읽기 전용. */
export function AutomationsScreen({ theme, layout, navigation }: PluginScreenProps) {
  const compact = layout.compact;
  const list = useRpc(listAutomations);
  // 작업 정의·로그 파일이 바뀌면 서버 푸시(automations)로 다시 읽는다. launchctl 상태는 앱으로 돌아올 때도 다시 읽는다.
  useFileChanges("automations", AUTOMATIONS_KEY);
  const query = useQuery({ queryKey: AUTOMATIONS_KEY, queryFn: () => list({}) });
  // 실패한 작업, 도는 작업, 나머지, 꺼진 작업 순.
  const jobs = useMemo(() => [...(query.data?.jobs ?? [])].sort((a, b) => jobState(a).rank - jobState(b).rank), [query.data]);
  const [view, setView] = useState<"list" | "calendar">("list");
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useSelection(jobs[0]?.label ?? null, (label) => jobs.some((j) => j.label === label));
  const job = jobs.find((j) => j.label === picked);
  const tools = (
    <>
      <Segmented<"list" | "calendar">
        theme={theme}
        compact={compact}
        value={view}
        options={[
          { value: "list", label: "목록", icon: "List" },
          { value: "calendar", label: "달력", icon: "CalendarDays" },
        ]}
        onChange={(v) => (setView(v), setOpen(false))}
      />
      <View style={{ flex: 1 }} />
      {view === "list" ? <Refresh theme={theme} compact={compact} busy={query.isFetching} onPress={() => void query.refetch()} /> : null}
    </>
  );
  if (view === "calendar") {
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
        <View style={CENTERED}>
          <Toolbar compact={compact}>{tools}</Toolbar>
          <View style={{ flex: 1, paddingHorizontal: compact ? SPACE[3] : SPACE[6] }}>
            <RunCalendar theme={theme} navigation={navigation} />
          </View>
        </View>
      </View>
    );
  }
  return (
    <ListDetail
      theme={theme}
      compact={compact}
      toolbar={() => tools}
      list={(tight) =>
        query.isLoading ? (
          <Empty theme={theme} text="불러오는 중..." />
        ) : query.error ? (
          <Empty theme={theme} text={`목록을 못 읽었습니다: ${String(query.error)}`} />
        ) : jobs.length === 0 ? (
          <Empty theme={theme} text="등록한 자동 작업이 없습니다" />
        ) : (
          jobs.map((j) => {
            const state = jobState(j);
            return (
              <ListRow key={j.label} theme={theme} selected={j.label === picked} label={`${j.name}, ${state.label}`} onPress={() => (setPicked(j.label), setOpen(true))}>
                <StateText theme={theme} width={80} tone={state.tone} icon={state.icon} label={state.label} />
                <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "baseline", gap: SPACE[3] }}>
                  <Text numberOfLines={tight ? 2 : 1} style={{ ...(tight ? { flex: 1 } : { flexShrink: 0, maxWidth: "60%" }), color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: WEIGHT.medium }}>
                    {j.name}
                  </Text>
                  {j.description && !tight ? <Cell theme={theme} muted text={j.description} /> : null}
                </View>
                <Cell theme={theme} width={tight ? 76 : 170} muted text={j.schedule} />
              </ListRow>
            );
          })
        )
      }
      detail={job ? <JobDetail theme={theme} job={job} /> : null}
      detailKey={picked}
      open={open}
      onBack={() => setOpen(false)}
    />
  );
}
