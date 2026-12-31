import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, useRpc, type PluginScreenProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { getDeployStatus, type DeployApp, type DeployStatus, type DeployTarget, type LiveVersion, type StageRun } from "../shared/deploy-status";
import { DeployChangesView, LinkRow, startedBy } from "./deploy-changes";
import { APP_WIDTH, focusRuns, isRollingOut, listedRuns, RunDetail, RunRow } from "./deploy-run";
import { useFileChanges } from "./data";
import { Cell, DetailBlock, DetailHead, GroupHead, ListDetail, ListRow, Refresh, StateText, useSelection } from "./list-detail";
import { ago, Button, Empty, font, Icon, RADIUS, RUNNING_ICON, SPACE, toneColor, WEIGHT, type Tone } from "./ui";

const MONO = Platform.select({ web: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", default: "Menlo" });
const DEPLOY_KEY = ["deploy-status"];

type Mark = { tone: Tone; icon: string; label: string };

function stageMark(stage: StageRun): Mark {
  switch (stage.status) {
    case "running":
      return { tone: "running", icon: RUNNING_ICON, label: "진행 중" };
    case "queued":
      return { tone: "running", icon: "Clock", label: "대기" };
    case "failure":
      return { tone: "danger", icon: "CircleX", label: "실패" };
    case "cancelled":
      return { tone: "muted", icon: "CircleSlash", label: "취소" };
    default:
      return { tone: "success", icon: "CircleCheck", label: "성공" };
  }
}

const busy = (stage: StageRun | null) => stage?.status === "running" || stage?.status === "queued";
const done = (stage: StageRun | null): stage is StageRun => stage?.status === "success";

/**
 * 실제 버전 판정. 개발은 마지막 개발 배포, 운영은 마지막 운영 빌드(운영 배포는 최신 빌드 이미지를 올린다)와 같은지 본다.
 * 다르면 배포가 끝난 직후(서버가 실제 버전을 자주 읽는 동안)는 교체 중, 운영 빌드가 운영 배포보다 새로우면 배포 대기다.
 */
function liveMark(live: LiveVersion, expected: StageRun | null, deploy: StageRun | null, watching: boolean): Mark {
  if (!live.sha) return { tone: "danger", icon: "CircleAlert", label: "확인 실패" };
  if (live.mixed.length > 1) return { tone: "running", icon: RUNNING_ICON, label: "교체 중" };
  if (!expected || expected.sha === live.sha) return { tone: "success", icon: "CircleCheck", label: "반영됨" };
  if (busy(expected) || busy(deploy)) return { tone: "running", icon: RUNNING_ICON, label: "새 버전 진행 중" };
  if (!done(expected)) return { tone: "warning", icon: "CircleAlert", label: "이전 버전" };
  if (watching && deploy && Date.parse(deploy.at) >= Date.parse(expected.at)) return { tone: "running", icon: RUNNING_ICON, label: "교체 중" };
  if (deploy === expected) return { tone: "warning", icon: "CircleAlert", label: "배포와 다름" };
  if (!deploy || Date.parse(deploy.at) < Date.parse(expected.at)) return { tone: "warning", icon: "CircleDashed", label: "배포 대기" };
  return { tone: "warning", icon: "CircleAlert", label: "빌드와 다름" };
}

/** 앱 한 줄의 요약 배지: 진행 중 > 실패 > 배포 대기·다름 > 최신. */
function appMark(app: DeployApp, watching: boolean): Mark {
  const stages = [app.dev.deploy, app.prod.build, app.prod.deploy];
  if (stages.some(busy)) return { tone: "running", icon: RUNNING_ICON, label: "진행 중" };
  if (stages.some((s) => s?.status === "failure")) return { tone: "danger", icon: "CircleX", label: "실패 있음" };
  const lives = [
    app.dev.live ? liveMark(app.dev.live, app.dev.deploy, app.dev.deploy, watching) : null,
    app.prod.live ? liveMark(app.prod.live, app.prod.build, app.prod.deploy, watching) : null,
  ];
  const prodWait = lives[1]?.label === "배포 대기";
  if (prodWait) return { tone: "warning", icon: "CircleDashed", label: "운영 배포 대기" };
  const odd = lives.find((m) => m && m.tone !== "success");
  if (odd) return odd;
  return { tone: "success", icon: "CircleCheck", label: "최신" };
}

/** 운영 배포 칸: 빌드와 배포 가운데 손볼 것이나 도는 것을 먼저 말한다. */
function prodMark(app: DeployApp): Mark | null {
  const { build, deploy } = app.prod;
  if (busy(build)) return { tone: "running", icon: RUNNING_ICON, label: "빌드 중" };
  if (busy(deploy)) return { tone: "running", icon: RUNNING_ICON, label: "배포 중" };
  if (build?.status === "failure") return { tone: "danger", icon: "CircleX", label: "빌드 실패" };
  return deploy ? stageMark(deploy) : build ? stageMark(build) : null;
}

/** 앱 한 줄의 네 단계: 개발 배포, 개발 사이트, 운영 배포, 운영 사이트. */
function appStages(app: DeployApp, watching: boolean): (Mark | null)[] {
  return [
    app.dev.deploy ? stageMark(app.dev.deploy) : null,
    app.dev.live ? liveMark(app.dev.live, app.dev.deploy, app.dev.deploy, watching) : null,
    prodMark(app),
    app.prod.live ? liveMark(app.prod.live, app.prod.build, app.prod.deploy, watching) : null,
  ];
}

const STAGES = ["개발 배포", "개발 사이트", "운영 배포", "운영 사이트"];

function AppRow({ theme, compact, app, watching, now, selected, onPress }: { theme: PluginTheme; compact: boolean; app: DeployApp; watching: boolean; now: number; selected: boolean; onPress(): void }) {
  const mark = appMark(app, watching);
  return (
    <ListRow theme={theme} height={56} selected={selected} label={`${app.id}, ${mark.label}`} onPress={onPress}>
      <Cell theme={theme} width={APP_WIDTH} strong text={app.id} />
      {compact ? (
        <StateText theme={theme} tone={mark.tone} icon={mark.icon} label={mark.label} />
      ) : (
        appStages(app, watching).map((stage, i) => (
          <View key={STAGES[i]} style={{ flex: 1, minWidth: 0, gap: SPACE[0.5] }}>
            <StateText theme={theme} tone={stage?.tone ?? "muted"} icon={stage?.icon} label={stage?.label ?? "없음"} />
            {/* 앱끼리 버전과 시각을 바로 견주게 한다. 상태 글자(점 14 + 간격 6)와 세로로 맞춘다. */}
            <Text numberOfLines={1} style={{ paddingLeft: 20, color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
              {[ago(app.dev.deploy?.at ?? null, now), app.dev.live?.sha, ago((app.prod.deploy ?? app.prod.build)?.at ?? null, now), app.prod.live?.sha][i] || " "}
            </Text>
          </View>
        ))
      )}
    </ListRow>
  );
}

/** 오른쪽 내용의 단계 하나: 상태, 버전, 커밋 제목, 시간. 줄을 누르면 실행이나 사이트가 열린다. */
function StageLine({ theme, name, mark, sha, title, meta, url, site }: { theme: PluginTheme; name: string; mark: Mark | null; sha: string | null; title: string | null; meta: string; url: string | null; site?: boolean }) {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${name} ${site ? "사이트" : "실행"} 열기`}
      disabled={!url}
      onPress={() => url && void openExternalUrl(url)}
      style={({ hovered, pressed }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        gap: SPACE[3],
        marginHorizontal: -SPACE[3],
        padding: SPACE[3],
        borderRadius: RADIUS.lg,
        backgroundColor: url && (hovered || pressed) ? theme.colors.surface1 : "transparent",
      })}
    >
      <Text style={{ width: 84, color: theme.colors.foregroundMuted, fontSize: font(theme).body, lineHeight: 20 }}>{name}</Text>
      <View style={{ flex: 1, minWidth: 0, gap: SPACE[1] }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], minHeight: 20 }}>
          <StateText flush theme={theme} tone={mark?.tone ?? "muted"} icon={mark?.icon} label={mark?.label ?? "없음"} />
          {sha ? <Text style={{ color: theme.colors.foreground, fontSize: font(theme).meta, fontFamily: MONO }}>{sha}</Text> : null}
        </View>
        {title ? (
          <Text numberOfLines={2} style={{ color: theme.colors.foreground, fontSize: font(theme).body, lineHeight: 20 }}>
            {title}
          </Text>
        ) : null}
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{meta}</Text>
      </View>
      {url ? <Icon name={site ? "Globe" : "ExternalLink"} size={14} color={theme.colors.foregroundMuted} /> : null}
    </Pressable>
  );
}

function RunStage({ theme, name, stage, now, latestImage = false }: { theme: PluginTheme; name: string; stage: StageRun | null; now: number; latestImage?: boolean }) {
  if (!stage) return <StageLine theme={theme} name={name} mark={null} sha={null} title={null} meta="최근 실행 없음" url={null} />;
  const manual = stage.event === "workflow_dispatch";
  const meta = [ago(stage.at, now), startedBy(stage), stage.branch !== "dev" && stage.branch !== "main" ? stage.branch : "", stage.guessed ? "대상 추정" : ""];
  return (
    <StageLine
      theme={theme}
      name={name}
      mark={stageMark(stage)}
      // 수동 운영 배포는 실행 커밋이 아니라 최신 빌드 이미지를 올리므로 sha·제목을 쓰지 않는다(사이트 줄에서 본다).
      sha={latestImage ? null : stage.sha}
      title={latestImage || manual ? null : stage.title}
      meta={meta.filter(Boolean).join(" · ")}
      url={stage.url}
    />
  );
}

function SiteStage({ theme, name, live, expected, deploy, watching, now }: { theme: PluginTheme; name: string; live: LiveVersion | null; expected: StageRun | null; deploy: StageRun | null; watching: boolean; now: number }) {
  if (!live) return <StageLine theme={theme} name={name} mark={null} sha={null} title={null} meta="아직 확인 전" url={null} />;
  const meta = live.error ?? (live.mixed.length > 1 ? `섞여 보임: ${live.mixed.map((t) => t.slice(-7)).join(", ")}` : `${ago(live.checkedAt, now)} 확인`);
  return <StageLine theme={theme} name={name} mark={liveMark(live, expected, deploy, watching)} sha={live.sha} title={live.title} meta={meta} url={live.url} site />;
}

/** 실행 주소에 든 실행 번호. */
const runIdOf = (stage: StageRun) => Number(/\/runs\/(\d+)/.exec(stage.url)?.[1]);

function AppDetail({ theme, compact, app, watching, now }: { theme: PluginTheme; compact: boolean; app: DeployApp; watching: boolean; now: number }) {
  const mark = appMark(app, watching);
  const { dev, prod } = app;
  return (
    <>
      <DetailHead theme={theme} eyebrow={<StateText flush theme={theme} tone={mark.tone} icon={mark.icon} label={mark.label} />} title={app.id} />
      <DetailBlock theme={theme} title="개발">
        <View>
          <RunStage theme={theme} name="빌드·배포" stage={dev.deploy} now={now} />
          <SiteStage theme={theme} name="사이트" live={dev.live} expected={dev.deploy} deploy={dev.deploy} watching={watching} now={now} />
        </View>
      </DetailBlock>
      {dev.deploy ? <DeployChangesView key={`dev:${dev.deploy.url}`} theme={theme} compact={compact} workflow="devDeploy" runId={runIdOf(dev.deploy)} foldedIn="개발 배포" /> : null}
      <DetailBlock theme={theme} title="운영">
        <View>
          <RunStage theme={theme} name="빌드" stage={prod.build} now={now} />
          <RunStage theme={theme} name="배포" stage={prod.deploy} now={now} latestImage />
          <SiteStage theme={theme} name="사이트" live={prod.live} expected={prod.build} deploy={prod.deploy} watching={watching} now={now} />
        </View>
      </DetailBlock>
      {/* 운영 배포 실행은 모든 앱을 함께 올리므로, 이 앱을 마지막으로 빌드한 실행에서 본다. */}
      {prod.build ? <DeployChangesView key={`prod:${prod.build.url}`} theme={theme} compact={compact} workflow="prodBuild" runId={runIdOf(prod.build)} foldedIn="운영 빌드" /> : null}
    </>
  );
}

/* ---------- 배포 대상 ---------- */

/** 배포가 끝난 뒤 이 시간 안에는 CloudFront 가 옛 버전을 줄 수 있다(서버가 자주 읽는 시간과 같다). */
const PURGE_MS = 3 * 60_000;

/** 실제 버전 칸. 사이트가 커밋을 알려 주는 대상만 배포한 커밋과 견준다. 버전 번호나 태그로 나가는 대상은 견줄 커밋이 없다. */
function targetLiveMark(target: DeployTarget, now: number): Mark | null {
  const { live, deploy } = target;
  if (!live) return null;
  if (!live.sha) return { tone: "danger", icon: "CircleAlert", label: "확인 실패" };
  if (busy(deploy)) return { tone: "running", icon: RUNNING_ICON, label: "새 버전 진행 중" };
  if (target.liveBy !== "commit" || !done(deploy) || deploy.sha === live.sha) return { tone: "success", icon: "CircleCheck", label: deploy ? "반영됨" : "최신 릴리스" };
  if (now - Date.parse(deploy.at) < PURGE_MS) return { tone: "running", icon: RUNNING_ICON, label: "반영 중" };
  return { tone: "warning", icon: "CircleAlert", label: "배포와 다름" };
}

/** main 에 있지만 아직 나가지 않은 변경. 직접 릴리스하는 대상은 모아서 내므로 손볼 것으로 치지 않는다. */
function pendingMark(target: DeployTarget): Mark | null {
  if (!target.pending) return null;
  const count = target.pending.commits.length;
  if (count === 0) return { tone: "success", icon: "CircleCheck", label: "없음" };
  return target.deploy ? { tone: "warning", icon: "CircleDashed", label: `커밋 ${count}개` } : { tone: "muted", icon: "CircleDashed", label: `커밋 ${count}개` };
}

/** 대상 한 줄의 요약: 진행 중 > 실패 > 실제 버전 이상 > 배포 대기 > 최신. */
function targetMark(target: DeployTarget, now: number): Mark {
  const { deploy } = target;
  if (busy(deploy)) return { tone: "running", icon: RUNNING_ICON, label: "진행 중" };
  if (deploy?.status === "failure") return stageMark(deploy);
  const live = targetLiveMark(target, now);
  if (live && live.tone !== "success") return live;
  const pending = pendingMark(target);
  if (pending && target.pending?.commits.length) return { ...pending, label: deploy ? "배포 대기" : "릴리스 전 변경 있음" };
  return deploy && !done(deploy) ? stageMark(deploy) : { tone: "success", icon: "CircleCheck", label: "최신" };
}

const versionOf = (live: LiveVersion | null) => live?.tag ?? live?.sha ?? null;

const TARGET_STAGES = ["배포 실행", "실제 버전", "안 나간 변경"];

function TargetRow({ theme, compact, target, now, selected, onPress }: { theme: PluginTheme; compact: boolean; target: DeployTarget; now: number; selected: boolean; onPress(): void }) {
  const mark = targetMark(target, now);
  const stages: { mark: Mark | null; none: string; meta: string | null }[] = [
    { mark: target.deploy ? stageMark(target.deploy) : null, none: target.run ? "없음" : "직접 릴리스", meta: ago(target.deploy?.at ?? null, now) },
    { mark: targetLiveMark(target, now), none: "로그인 필요", meta: versionOf(target.live) },
    { mark: pendingMark(target), none: "머지하면 자동 배포", meta: null },
  ];
  return (
    <ListRow theme={theme} height={56} selected={selected} label={`${target.project} ${target.label}, ${mark.label}`} onPress={onPress}>
      <Cell theme={theme} width={APP_WIDTH} strong text={target.label} />
      {compact ? (
        <StateText theme={theme} tone={mark.tone} icon={mark.icon} label={mark.label} />
      ) : (
        stages.map((stage, i) => (
          <View key={TARGET_STAGES[i]} style={{ flex: 1, minWidth: 0, gap: SPACE[0.5] }}>
            <StateText theme={theme} tone={stage.mark?.tone ?? "muted"} icon={stage.mark?.icon} label={stage.mark?.label ?? stage.none} />
            <Text numberOfLines={1} style={{ paddingLeft: 20, color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
              {stage.meta || " "}
            </Text>
          </View>
        ))
      )}
    </ListRow>
  );
}

function TargetDetail({ theme, compact, target, now }: { theme: PluginTheme; compact: boolean; target: DeployTarget; now: number }) {
  const mark = targetMark(target, now);
  const { deploy, live, pending } = target;
  return (
    <>
      <DetailHead theme={theme} eyebrow={<StateText flush theme={theme} tone={mark.tone} icon={mark.icon} label={mark.label} />} title={target.run ?? `${target.project} ${target.label}`} />
      <View>
        {target.run ? <RunStage theme={theme} name="배포 실행" stage={deploy} now={now} /> : null}
        <StageLine
          theme={theme}
          name="실제 버전"
          mark={live ? targetLiveMark(target, now) : { tone: "muted", icon: "CircleHelp", label: "확인 안 함" }}
          sha={versionOf(live)}
          title={live?.title ?? null}
          meta={live ? (live.error ?? [target.liveAt ? `${ago(target.liveAt, now)} 올라감` : "", `${ago(live.checkedAt, now)} 확인`].filter(Boolean).join(" · ")) : target.liveBy === null ? "로그인해야 열려 버전을 읽지 못합니다" : "아직 확인 전"}
          url={live?.url ?? target.siteUrl}
          site
        />
      </View>
      {pending?.commits.length ? (
        <DetailBlock
          theme={theme}
          title={`main 에 있고 아직 ${deploy ? "배포" : "릴리스"}하지 않은 커밋 ${pending.commits.length}`}
          right={<Button theme={theme} compact={compact} size="sm" variant="ghost" icon="GitCompare" label="바뀐 코드 전체" onPress={() => void openExternalUrl(pending.compareUrl)} />}
        >
          <View>
            {pending.commits.map((commit) => (
              <LinkRow key={commit.sha} theme={theme} title={commit.title} meta={[{ text: commit.sha, mono: true }, ...(commit.author ? [{ text: commit.author }] : [])]} action={`커밋 ${commit.sha} 열기`} url={commit.url} />
            ))}
          </View>
        </DetailBlock>
      ) : null}
      {target.run && deploy ? <DeployChangesView key={deploy.url} theme={theme} compact={compact} workflow={target.id} runId={runIdOf(deploy)} foldedIn="마지막 배포" /> : null}
    </>
  );
}

/** 표 머리: 묶음 이름과 칸 이름. 좁으면 묶음 이름만 둔다. */
function TableHead({ theme, tight, title, stages }: { theme: PluginTheme; tight: boolean; title: string; stages: readonly string[] }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[3], paddingHorizontal: SPACE[3], paddingTop: SPACE[6], paddingBottom: SPACE[2] }}>
      <Text style={{ width: APP_WIDTH, color: theme.colors.foreground, fontSize: font(theme).meta, fontWeight: WEIGHT.medium }}>{title}</Text>
      {tight
        ? null
        : stages.map((stage) => (
            <Text key={stage} style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
              {stage}
            </Text>
          ))}
    </View>
  );
}

/** 읽지 못한 것이 있을 때의 짧은 안내. 명령 원문은 「자세히」를 눌러야 보인다. */
function Errors({ theme, errors }: { theme: PluginTheme; errors: readonly string[] }) {
  const [shown, setShown] = useState(false);
  return (
    <View style={{ gap: SPACE[2], marginHorizontal: SPACE[3], marginBottom: SPACE[4], paddingLeft: SPACE[3], paddingRight: SPACE[1], paddingVertical: SPACE[1], borderRadius: RADIUS.lg, backgroundColor: theme.colors.surface1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
        <Icon name="TriangleAlert" size={14} color={theme.colors.statusWarning} />
        <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).body }}>{`${errors.length}가지를 새로 읽지 못해 앞서 읽은 상태를 보입니다`}</Text>
        <Button theme={theme} size="sm" variant="ghost" icon={shown ? "ChevronUp" : "ChevronDown"} label="자세히" onPress={() => setShown((v) => !v)} />
      </View>
      {shown
        ? errors.map((error) => (
            <Text key={error} selectable style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, fontFamily: MONO, lineHeight: font(theme).meta + 6, paddingBottom: SPACE[1] }}>
              {error}
            </Text>
          ))
        : null}
    </View>
  );
}

/** 화면과 사이드바 항목이 같은 상태를 쓴다. 서버가 바뀔 때마다 푸시(deploy)하므로 폴링하지 않는다. */
function useDeployStatus() {
  const get = useRpc(getDeployStatus);
  useFileChanges("deploy", DEPLOY_KEY);
  return useQuery({ queryKey: DEPLOY_KEY, queryFn: () => get({}) });
}

/** 「n분 전」이 흐르도록 30초마다 다시 그린다. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** 목록 아래 작은 글: 브랜치 끝 커밋과 확인 주기. */
function Meta({ theme, status, now, watching }: { theme: PluginTheme; status: DeployStatus; now: number; watching: boolean }) {
  const branch = (name: string, head: DeployStatus["branches"]["dev"]) => (head ? `${name}  ${head.sha}  ${head.title} · ${ago(head.at, now)}` : `${name}  확인 전`);
  const line = { color: theme.colors.foregroundMuted, fontSize: font(theme).meta, lineHeight: font(theme).meta + 7 };
  return (
    <View style={{ paddingHorizontal: SPACE[3], paddingTop: SPACE[6] }}>
      {status.project ? (
        <>
          <Text numberOfLines={1} selectable style={line}>
            {branch(`${status.project} dev`, status.branches.dev)}
          </Text>
          <Text numberOfLines={1} selectable style={line}>
            {branch(`${status.project} main`, status.branches.main)}
          </Text>
        </>
      ) : null}
      <Text style={line}>
        {`실행은 ${status.eventDriven ? "GitHub 이벤트로 바로" : "주기적으로"} 읽습니다(${ago(status.runsCheckedAt, now) || "확인 전"}).${status.project ? ` ${status.project} 사이트 버전은 ${watching ? "배포 직후라 20초마다" : "5분마다"} 읽습니다(${ago(status.liveCheckedAt, now) || "확인 전"}).` : ""}`}
      </Text>
    </View>
  );
}

/** 사이드바 「배포」 화면. 왼쪽은 실행과 앱별·대상별 상태, 오른쪽은 고른 것의 단계·버전. 읽기 전용. */
export function DeployStatusScreen({ theme, layout }: PluginScreenProps) {
  const compact = layout.compact;
  const get = useRpc(getDeployStatus);
  const query = useDeployStatus();
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState(false);
  const now = useNow();
  const status = query.data;
  const watching = Boolean(status?.liveWatchUntil && Date.parse(status.liveWatchUntil) > now);
  const toast = useToast();
  const refresh = () => {
    setRefreshing(true);
    void get({ refresh: true })
      .then(() => query.refetch())
      .catch((error: unknown) => toast.error(`새로고침 실패: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => setRefreshing(false));
  };
  const listed = listedRuns(status?.runs ?? [], now);
  const apps = status?.apps ?? [];
  const targets = status?.targets ?? [];
  const projects = [...new Set(targets.map((target) => target.project))];
  // 처음에는 도는 실행, 없으면 손볼 앱, 그것도 없으면 첫 앱을 골라 둔다.
  const live = listed.title === "지금 진행" ? listed.runs[0] : undefined;
  const isOdd = (mark: Mark) => mark.tone === "danger" || mark.tone === "warning";
  const oddApp = apps.find((app) => isOdd(appMark(app, watching)));
  const oddTarget = targets.find((target) => isOdd(targetMark(target, now)));
  const odd = oddApp ? `app:${oddApp.id}` : oddTarget ? `target:${oddTarget.id}` : apps[0] ? `app:${apps[0].id}` : null;
  const [picked, setPicked] = useSelection(live ? `run:${live.id}` : odd, (id) => listed.runs.some((r) => `run:${r.id}` === id) || apps.some((a) => `app:${a.id}` === id) || targets.some((t) => `target:${t.id}` === id));
  const pick = (id: string) => (setPicked(id), setOpen(true));
  const run = listed.runs.find((r) => `run:${r.id}` === picked);
  const app = apps.find((a) => `app:${a.id}` === picked);
  const target = targets.find((t) => `target:${t.id}` === picked);
  return (
    <ListDetail
      theme={theme}
      compact={compact}
      toolbar={() => (
        <>
          <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{status && (apps.length || targets.length) ? `${ago(status.runsCheckedAt, now) || "아직"} 확인` : ""}</Text>
          <Refresh theme={theme} compact={compact} busy={refreshing || query.isFetching} onPress={refresh} />
        </>
      )}
      list={(tight) =>
        query.isLoading ? (
          <Empty theme={theme} text="GitHub 실행과 실제 사이트를 읽는 중..." />
        ) : query.error ? (
          <Empty theme={theme} text={`상태를 못 읽었습니다: ${String(query.error)}`} />
        ) : status && !apps.length && !targets.length ? (
          <Empty theme={theme} text="볼 배포가 없습니다. 설정 deploy 에 앱별 배포나 배포 대상을 적으면 여기에 보입니다." />
        ) : status ? (
          <>
            {status.errors.length > 0 ? <Errors theme={theme} errors={status.errors} /> : null}
            {listed.runs.length ? <GroupHead theme={theme} first title={listed.title} /> : null}
            {listed.runs.map((r) => (
              <RunRow key={r.id} theme={theme} compact={tight} run={r} apps={apps} now={now} selected={picked === `run:${r.id}`} onPress={() => pick(`run:${r.id}`)} />
            ))}
            {status.project ? <TableHead theme={theme} tight={tight} title={status.project} stages={STAGES} /> : null}
            {apps.map((a) => (
              <AppRow key={a.id} theme={theme} compact={tight} app={a} watching={watching} now={now} selected={picked === `app:${a.id}`} onPress={() => pick(`app:${a.id}`)} />
            ))}
            {projects.map((project) => (
              <View key={project}>
                <TableHead theme={theme} tight={tight} title={project} stages={TARGET_STAGES} />
                {targets
                  .filter((t) => t.project === project)
                  .map((t) => (
                    <TargetRow key={t.id} theme={theme} compact={tight} target={t} now={now} selected={picked === `target:${t.id}`} onPress={() => pick(`target:${t.id}`)} />
                  ))}
              </View>
            ))}
            <Meta theme={theme} status={status} now={now} watching={watching} />
          </>
        ) : null
      }
      detail={run ? <RunDetail theme={theme} compact={compact} run={run} apps={apps} now={now} /> : app ? <AppDetail theme={theme} compact={compact} app={app} watching={watching} now={now} /> : target ? <TargetDetail theme={theme} compact={compact} target={target} now={now} /> : null}
      detailKey={picked}
      open={open}
      onBack={() => setOpen(false)}
    />
  );
}

/** 진행 중이면 도는 아이콘, 손볼 앱이 있으면 그 수. */
function useDeployMark(theme: PluginTheme) {
  const { data } = useDeployStatus();
  const now = useNow();
  const watching = Boolean(data?.liveWatchUntil && Date.parse(data.liveWatchUntil) > now);
  const running = focusRuns(data?.runs ?? [], now).some(
    (run) => run.status === "running" || run.status === "queued" || run.status === "waiting" || isRollingOut(run, data?.apps ?? [], now),
  );
  const attention = [...(data?.apps ?? []).map((app) => appMark(app, watching)), ...(data?.targets ?? []).map((target) => targetMark(target, now))].filter((m) => m.tone === "danger" || m.tone === "warning").length;
  if (running) return <Icon name={RUNNING_ICON} size={14} color={toneColor(theme, "running")} />;
  return attention > 0 ? <Text style={{ color: theme.colors.statusWarning, fontSize: font(theme).meta, fontWeight: "600" }}>{attention}</Text> : undefined;
}

/** 휴대폰 타일에 붙는 배포 상태. */
export function DeployMark({ theme }: { theme: PluginTheme }) {
  return useDeployMark(theme);
}

export function DeployStatusItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  const mark = useDeployMark(theme);
  return (
    <SidebarRow
      id="deploy"
      icon="Rocket"
      label="배포"
      active={currentScreen?.screenId === "deploy"}
      onPress={() => openScreen({ screenId: "deploy" })}
      trailing={mark}
    />
  );
}
