import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Platform, Text, View } from "react-native";
import { APP_WORKFLOWS, type DeployApp, type DeployStatus, type PipelineRun, type RunPhase } from "../shared/deploy-status";
import { DeployChangesView, startedBy } from "./deploy-changes";
import { Cell, DetailBlock, DetailHead, Facts, ListRow, StateText } from "./list-detail";
import { ago, Button, font, Icon, RADIUS, RUNNING_ICON, SPACE, toneColor, WEIGHT, type Tone } from "./ui";

/*
 * 「지금 진행」: 방금 누르거나 머지해 돌기 시작한 빌드·배포가 어느 단계에 있는지 보여 준다.
 * GitHub 실행 단계(대기열 → 준비 → 주요 step)에 이어, 배포 실행은 ECS 가 새 태스크로 바꿔 실제 사이트가 새 버전을 줄 때까지를 한 단계로 붙인다.
 */

const MONO = Platform.select({ web: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", default: "Menlo" });

/** 앱별로 나누지 않고 대상 하나를 통째로 올리는 실행. */
const isWhole = (run: PipelineRun) => !(APP_WORKFLOWS as readonly string[]).includes(run.workflow);

/** 목록 첫 칸(실행 이름·앱 이름) 너비. 실행 줄과 앱 줄이 세로로 맞는다. */
export const APP_WIDTH = 132;

/** 끝난 실행을 「지금 진행」에 남겨 두는 시간. */
const RECENT_MS = 60 * 60_000;
/** 서비스 갱신 뒤 이 시간 안에 실제 버전이 바뀌지 않으면 반영 안 됨으로 본다(서버가 실제 버전을 자주 읽는 시간과 같다). */
const ROLLOUT_MS = 20 * 60_000;

const isDone = (run: PipelineRun) => run.status === "success" || run.status === "failure" || run.status === "cancelled";

/** 도는 중이거나 끝난 지 1시간 안인 실행. 도는 것 먼저, 그다음 최근 순. */
export function focusRuns(runs: DeployStatus["runs"], now: number) {
  return runs
    .filter((run) => !isDone(run) || (run.completedAt && now - Date.parse(run.completedAt) < RECENT_MS))
    .sort((a, b) => Number(isDone(a)) - Number(isDone(b)) || Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function duration(totalSeconds: number) {
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 60) return `${s}초`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}분 ${s % 60}초` : `${m}분`;
  return `${Math.floor(m / 60)}시간 ${m % 60}분`;
}

const since = (iso: string | null, now: number) => (iso ? (now - Date.parse(iso)) / 1000 : 0);

type AppView = { id: string; tone: Tone; icon: string; label: string; sha: string | null };

/** 실행 안에서 이 앱이 어디까지 왔는지. 배포 실행은 서비스 갱신 뒤 실제 사이트 버전까지 본다. */
function appView(run: PipelineRun, app: PipelineRun["apps"][number], deployApp: DeployApp | undefined, now: number): AppView {
  const working = run.workflow === "prodDeploy" ? "서비스 갱신 중" : run.workflow === "prodBuild" ? "빌드·푸시 중" : "빌드·배포 중";
  if (app.state === "failure") return { id: app.id, tone: "danger", icon: "CircleX", label: "실패", sha: null };
  if (app.state === "running") return { id: app.id, tone: "running", icon: RUNNING_ICON, label: working, sha: null };
  if (app.state === "pending") {
    if (isDone(run)) return { id: app.id, tone: "muted", icon: "CircleSlash", label: "안 함", sha: null };
    return { id: app.id, tone: "muted", icon: "Circle", label: run.appsLive ? "차례 대기" : "대상", sha: null };
  }
  if (run.workflow === "prodBuild") {
    const live = deployApp?.prod.live?.sha;
    return live && live !== run.sha
      ? { id: app.id, tone: "warning", icon: "CircleDashed", label: "이미지 준비 · 운영 배포 대기", sha: null }
      : { id: app.id, tone: "success", icon: "CircleCheck", label: "이미지 준비", sha: null };
  }
  const live = run.workflow === "devDeploy" ? deployApp?.dev.live : deployApp?.prod.live;
  // 운영 배포는 그 시점의 최신 운영 빌드 이미지를 올린다. 그 뒤에 새 빌드가 나왔으면 기대 버전을 모른다.
  const build = deployApp?.prod.build;
  const expected = run.workflow === "devDeploy" ? run.sha : build && Date.parse(build.at) <= Date.parse(run.createdAt) ? build.sha : null;
  if (!live?.sha) return { id: app.id, tone: "muted", icon: "CircleHelp", label: "실제 버전 확인 전", sha: null };
  if (live.mixed.length > 1) return { id: app.id, tone: "running", icon: RUNNING_ICON, label: "ECS 교체 중", sha: live.sha };
  if (!expected || live.sha === expected) return { id: app.id, tone: "success", icon: "CircleCheck", label: "반영됨", sha: live.sha };
  if (!run.completedAt || now - Date.parse(run.completedAt) < ROLLOUT_MS) {
    return { id: app.id, tone: "running", icon: RUNNING_ICON, label: "ECS 교체 대기", sha: live.sha };
  }
  return { id: app.id, tone: "warning", icon: "CircleAlert", label: "반영 안 됨", sha: live.sha };
}

/** 배포 실행 뒤에 붙는 「ECS 교체·실제 반영」 단계. */
function rolloutPhase(run: PipelineRun, views: AppView[]): { phase: RunPhase; note: string } | null {
  if (run.workflow !== "devDeploy" && run.workflow !== "prodDeploy") return null;
  const updated = run.apps.filter((app) => app.state === "success");
  const live = views.filter((view) => updated.some((app) => app.id === view.id));
  const reflected = live.filter((view) => view.label === "반영됨").length;
  let status: RunPhase["status"] = "pending";
  if (run.status === "failure" && updated.length === 0) status = "skipped";
  else if (updated.length > 0) {
    if (reflected === updated.length && isDone(run)) status = "success";
    else if (live.some((view) => view.tone === "warning")) status = "failure";
    else status = "running";
  }
  return {
    phase: { label: "ECS 교체·실제 반영", status, startedAt: run.completedAt, completedAt: null, typicalSeconds: null },
    note: updated.length > 0 ? `${reflected}/${updated.length} 앱 반영` : "",
  };
}

/** 실행은 끝났지만 ECS 교체·실제 반영 단계가 아직 도는 중인지. 카드와 사이드바가 같은 판정을 쓴다. */
export function isRollingOut(run: PipelineRun, apps: DeployApp[], now: number) {
  const byId = new Map(apps.map((app) => [app.id, app]));
  const views = run.apps.map((app) => appView(run, app, byId.get(app.id), now));
  return rolloutPhase(run, views)?.phase.status === "running";
}

type PhaseNote = { phase: RunPhase; note?: string };

const PHASE_MARK: Record<RunPhase["status"], { tone: Tone; icon: string }> = {
  pending: { tone: "muted", icon: "Circle" },
  running: { tone: "running", icon: RUNNING_ICON },
  success: { tone: "success", icon: "CircleCheck" },
  failure: { tone: "danger", icon: "CircleX" },
  skipped: { tone: "muted", icon: "CircleMinus" },
};

function phaseTime(phase: RunPhase, now: number, note?: string) {
  if (note) return note;
  const typical = phase.typicalSeconds ? `보통 ${duration(phase.typicalSeconds)}` : "";
  if (phase.status === "running") {
    const elapsed = phase.startedAt ? `${duration(since(phase.startedAt, now))} 경과` : "";
    return [elapsed, typical].filter(Boolean).join(" · ");
  }
  if (phase.status === "pending") return typical;
  if (phase.status === "skipped") return "건너뜀";
  if (phase.startedAt && phase.completedAt) return duration((Date.parse(phase.completedAt) - Date.parse(phase.startedAt)) / 1000);
  return "";
}

/** 세로 단계 목록. 지금 단계는 굵게, 경과·보통 걸리는 시간을 함께 쓴다. */
function Stepper({ theme, phases, now }: { theme: PluginTheme; phases: PhaseNote[]; now: number }) {
  return (
    <View>
      {phases.map(({ phase, note }, index) => {
        const mark = PHASE_MARK[phase.status];
        const color = toneColor(theme, mark.tone);
        const current = phase.status === "running" || phase.status === "failure";
        const quiet = phase.status === "pending" || phase.status === "skipped";
        return (
          <View key={phase.label} style={{ flexDirection: "row", gap: SPACE[3] }}>
            <View style={{ width: 18, alignItems: "center" }}>
              <View style={{ height: 24, justifyContent: "center" }}>
                <Icon name={mark.icon} size={16} color={color} />
              </View>
              {index < phases.length - 1 ? <View style={{ flex: 1, minHeight: 8, width: 1, backgroundColor: theme.colors.border }} /> : null}
            </View>
            <View style={{ flex: 1, flexDirection: "row", alignItems: "flex-start", gap: SPACE[3], paddingBottom: SPACE[2] }}>
              <Text style={{ flex: 1, color: quiet ? theme.colors.foregroundMuted : theme.colors.foreground, fontSize: font(theme).body, lineHeight: 24, fontWeight: current ? WEIGHT.medium : WEIGHT.normal }}>
                {phase.label}
              </Text>
              <Text style={{ color: current ? color : theme.colors.foregroundMuted, fontSize: font(theme).meta, lineHeight: 24 }}>{phaseTime(phase, now, note)}</Text>
            </View>
          </View>
        );
      })}
    </View>
  );
}

const RUN_MARK: Record<PipelineRun["status"], { tone: Tone; icon: string; label: string }> = {
  waiting: { tone: "warning", icon: "Hand", label: "승인 대기" },
  queued: { tone: "running", icon: "Clock", label: "대기열" },
  running: { tone: "running", icon: RUNNING_ICON, label: "진행 중" },
  success: { tone: "success", icon: "CircleCheck", label: "성공" },
  failure: { tone: "danger", icon: "CircleX", label: "실패" },
  cancelled: { tone: "muted", icon: "CircleSlash", label: "취소" },
};

/** 실행 시계와 ECS 교체 대기가 흐르도록 1초마다 다시 그린다. */
function useTick(on: boolean, base: number) {
  const [now, setNow] = useState(base);
  useEffect(() => {
    setNow(Date.now());
    if (!on) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [on, base]);
  return now;
}

/** 실행 하나를 그릴 때 쓰는 값: 앱별 진행, 단계(ECS 교체 포함), 상태, 시간. */
function useRunView(run: PipelineRun, apps: DeployApp[], base: number) {
  const rolling = run.workflow === "devDeploy" || run.workflow === "prodDeploy";
  const now = useTick(!isDone(run) || (rolling && Boolean(run.completedAt) && base - Date.parse(run.completedAt ?? "") < ROLLOUT_MS), base);
  const byId = new Map(apps.map((app) => [app.id, app]));
  const views = run.apps.map((app) => appView(run, app, byId.get(app.id), now));
  const rollout = rolloutPhase(run, views);
  const phases: PhaseNote[] = [...run.phases.map((phase) => ({ phase })), ...(rollout ? [rollout] : [])];
  const mark = rollout?.phase.status === "running" && run.status === "success" ? { tone: "running" as Tone, icon: RUNNING_ICON, label: "ECS 교체 중" } : RUN_MARK[run.status];
  return { now, views, phases, mark };
}

/** 단계마다 한 칸인 짧은 막대. 끝난 칸은 흐리게, 도는 칸은 파랑, 실패는 빨강. */
function PhaseBar({ theme, phases }: { theme: PluginTheme; phases: PhaseNote[] }) {
  return (
    <View style={{ flexDirection: "row", gap: 3 }}>
      {phases.map(({ phase }) => (
        <View
          key={phase.label}
          style={{
            width: 16,
            height: 4,
            borderRadius: RADIUS.full,
            backgroundColor:
              phase.status === "running" || phase.status === "failure" ? toneColor(theme, PHASE_MARK[phase.status].tone) : phase.status === "success" ? theme.colors.foregroundMuted : theme.colors.border,
          }}
        />
      ))}
    </View>
  );
}

/** 목록의 실행 한 줄: 상태, 무엇을, 지금 단계, 시간. */
export function RunRow({ theme, compact, run, apps, now: base, selected, onPress }: { theme: PluginTheme; compact: boolean; run: PipelineRun; apps: DeployApp[]; now: number; selected: boolean; onPress(): void }) {
  const { now, phases, mark } = useRunView(run, apps, base);
  const at = phases.find(({ phase }) => phase.status === "running" || phase.status === "failure")?.phase;
  return (
    <ListRow theme={theme} height={52} selected={selected} label={`${run.label}, ${mark.label}`} onPress={onPress}>
      <Cell theme={theme} width={APP_WIDTH} strong text={run.label} />
      <StateText theme={theme} width={96} tone={mark.tone} icon={mark.icon} label={mark.label} />
      {compact ? null : (
        <>
          {at ? <PhaseBar theme={theme} phases={phases} /> : null}
          <Cell theme={theme} muted text={at?.label ?? (run.event === "workflow_dispatch" ? `수동 실행${run.actor ? ` · ${run.actor}` : ""}` : run.title)} />
        </>
      )}
      {compact ? <View style={{ flex: 1 }} /> : null}
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{isDone(run) ? ago(run.completedAt ?? run.createdAt, now) : `${duration(since(run.createdAt, now))}째`}</Text>
    </ListRow>
  );
}

/** 오른쪽 내용: 누가 시작했는지, 실행의 단계와 대상 앱, 담긴 PR·커밋. */
export function RunDetail({ theme, compact, run, apps, now: base }: { theme: PluginTheme; compact: boolean; run: PipelineRun; apps: DeployApp[]; now: number }) {
  const { now, views, phases, mark } = useRunView(run, apps, base);
  const clock = isDone(run)
    ? `${ago(run.completedAt, now)} 끝남 · ${duration((Date.parse(run.completedAt ?? run.createdAt) - Date.parse(run.createdAt)) / 1000)} 걸림`
    : `${duration(since(run.createdAt, now))}째`;
  return (
    <>
      <DetailHead
        theme={theme}
        eyebrow={
          <>
            <StateText flush theme={theme} tone={mark.tone} icon={mark.icon} label={mark.label} />
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{clock}</Text>
          </>
        }
        title={run.label}
        right={<Button theme={theme} compact={compact} variant="secondary" icon="ExternalLink" label="GitHub 실행" onPress={() => void openExternalUrl(run.url)} />}
      />
      <Facts
        theme={theme}
        rows={[
          ["시작한 사람", startedBy(run)],
          ["브랜치", run.branch],
          // 운영 배포는 실행 커밋이 아니라 최신 운영 빌드 이미지를 올리므로 커밋을 쓰지 않는다(담긴 커밋에서 본다).
          ...(run.workflow === "prodDeploy"
            ? []
            : [
                [
                  "커밋",
                  <Text key="sha" selectable style={{ color: theme.colors.foreground, fontSize: font(theme).body, lineHeight: font(theme).body + 7 }}>
                    <Text style={{ fontFamily: MONO, color: theme.colors.foregroundMuted }}>{run.sha}</Text>
                    {run.event === "workflow_dispatch" ? "" : `  ${run.title}`}
                  </Text>,
                ] as const,
              ]),
        ]}
      />
      <Stepper theme={theme} phases={phases} now={now} />
      {views.length > 0 ? (
        <DetailBlock theme={theme} title={run.appsGuessed ? "대상 앱 (바뀐 파일로 추정)" : "대상 앱"}>
          {views.map((view) => (
            <View key={view.id} style={{ flexDirection: "row", alignItems: "center", gap: SPACE[3], minHeight: 28 }}>
              <Cell theme={theme} width={96} text={view.id} />
              <StateText theme={theme} tone={view.tone} icon={view.icon} label={view.label} />
              {view.sha ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, fontFamily: MONO }}>{view.sha}</Text> : null}
            </View>
          ))}
          {!isDone(run) && !run.appsLive ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>앱별 진행은 GitHub 가 로그를 주면 보입니다</Text> : null}
        </DetailBlock>
      ) : run.status === "success" && !isWhole(run) ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body }}>바뀐 앱이 없어 아무것도 하지 않았습니다</Text>
      ) : null}
      <DeployChangesView key={run.id} theme={theme} compact={compact} workflow={run.workflow} runId={run.id} />
    </>
  );
}

/** 목록에 둘 실행: 돌고 있거나 1시간 안에 끝난 것, 없으면 종류마다 마지막 실행. */
export function listedRuns(runs: DeployStatus["runs"], now: number): { title: string; runs: PipelineRun[] } {
  const focus = focusRuns(runs, now);
  if (focus.length) return { title: focus.some((run) => !isDone(run)) ? "지금 진행" : "방금 끝남", runs: focus };
  const last = new Map<string, PipelineRun>();
  for (const run of runs) if (!last.has(run.workflow)) last.set(run.workflow, run);
  return { title: "마지막 실행", runs: [...last.values()] };
}
