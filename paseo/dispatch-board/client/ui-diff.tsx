import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent, useRpc, useWorkspace, type PluginClientContext, type PluginTimelineItemProps, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { HtmlFrame, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, ScrollView, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { z } from "zod";
import { useAgents } from "./core/hosts";
import type { UserProject } from "../shared/contracts";
import { approveUiDiff, listUiDiffRuns, parseUiDiffOutput, readUiDiff, readUiDiffImage, readUiDiffReport, uiDiffCard, type UiDiffCard, type UiDiffResult, type UiDiffRun } from "../shared/ui-diff";
import { pathParts } from "../shared/paths";
import { otherName, ProjectBadge, useUserProjects } from "./projects";
import { COMMENT_SCRIPT, CommentBar, useFrameComments } from "./frame-comments";
import { scheme } from "./ask-form-kit";
import { ChatCard } from "./chat-card";
import { Button, font, Icon, RADIUS, SPACE } from "./ui";

/*
 * ui-diff 실행(셸 호출)을 채팅 카드로 바꾸고, 카드에서 「ui-diff」 탭을 연다.
 * 카드: 다름·실패·같음 개수와 리포트. 탭: 실행 목록과 리포트.
 * 리포트는 ~/.claude/scripts/ui-diff/report-html.mjs 한 페이지를 HtmlFrame(격리 프레임)에 띄운 것이다
 * (화면 목록 · 나란히/슬라이더/깜빡임/차이 · 차이 영역 상자 · 「의도한 차이」 승인 · 내용·레이아웃·에러·쓰기 차이).
 * 이미지는 플러그인 서버가 결과 폴더에서 읽어 보낸다(다른 기기에서도 보인다). 모델은 이미지를 읽지 않는다.
 */

const KIND = "ui-diff";
const PANEL = "ui-diff";
const LABEL = { diff: "다름", error: "실패", same: "같음", new: "신규" } as const;

/** 결과 폴더(`dir`)마다 탭 하나다. `dir` 이 없으면 최근 실행 목록 탭이고, `id`(처음 볼 화면)는 탭을 가르지 않는다. */
const panelParams = z.object({ dir: z.string().optional(), id: z.string().optional() });
type PanelParams = z.infer<typeof panelParams>;
let openPanel: ((workspaceId: string, params: PanelParams) => void) | null = null;

/** dir 가 빈 문자열이면 최근 실행 목록을 연다. */
function requestOpen(workspaceId: string, dir: string, id?: string) {
  openPanel?.(workspaceId, dir ? { dir, id } : {});
}

const statusColor = (theme: PluginTheme, s: UiDiffResult["status"]) =>
  s === "diff" ? theme.colors.statusDanger : s === "error" ? theme.colors.statusWarning : s === "new" ? theme.colors.accent : theme.colors.statusSuccess;

const countOf = (results: readonly UiDiffResult[]) => ({
  diff: results.filter((r) => r.status === "diff").length,
  error: results.filter((r) => r.status === "error").length,
  same: results.filter((r) => r.status === "same").length,
  new: results.filter((r) => r.status === "new").length,
});

function useResults(dir: string) {
  const read = useRpc(readUiDiff);
  return useQuery({ queryKey: ["ui-diff", dir], queryFn: () => read({ dir }), staleTime: Infinity, retry: false });
}

/** 앱 테마를 리포트의 :root 색 변수로 덮는다(report-html.mjs 의 변수 이름). */
const themeStyle = (theme: PluginTheme) => {
  const c = theme.colors;
  const vars = { bg: c.surface0, panel: c.surface1, line: c.border, fg: c.foreground, dim: c.foregroundMuted, red: c.statusDanger, green: c.statusSuccess, blue: c.accent, amber: c.statusWarning, on: c.accentForeground };
  return `<style>:root{color-scheme:${scheme(c.surface0)};${Object.entries(vars).map(([k, v]) => `--${k}:${v}`).join(";")}}</style>`;
};

/**
 * ui-diff 리포트(report-html.mjs 를 embed 로 그린 것). 채팅 카드와 탭이 함께 쓴다.
 * 리포트가 보이는 png 를 {uiDiffImage} 로 요청하면 결과 폴더에서 읽어 보내고, {uiDiffApprove} 는 실행한 세션(agentId)으로 승인한다.
 */
function Report({ dir, theme, height, agentId }: { dir: string; theme: PluginTheme; height?: number; agentId: string | null }) {
  const read = useRpc(readUiDiffReport);
  const readImage = useRpc(readUiDiffImage);
  const approve = useRpc(approveUiDiff);
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ["ui-diff-report", dir], queryFn: () => read({ dir }), staleTime: Infinity, retry: false });
  const results = useResults(dir);
  const frame = useRef<HtmlFrameHandle>(null);
  const comments = useFrameComments({ frame, key: `ui-diff-report:${dir}`, title: `ui-diff 리포트 ${dir}/report.html`, agentId });
  // 테마가 바뀌면 다시 싣는다(색은 실을 때 정해진다).
  const html = useMemo(() => (query.data ? query.data.html + themeStyle(theme) + COMMENT_SCRIPT : null), [query.data, theme]);
  // 리포트가 준비되면 승인 목록·승인 가능 여부를 보낸다. 승인 목록은 카드와 탭이 같은 쿼리를 쓴다.
  const approved = results.data?.approved;
  const ready = useRef(false);
  const sendHost = () => approved && frame.current?.postMessage({ uiDiffHost: { approved, canApprove: Boolean(agentId) } });
  useEffect(() => void (ready.current && sendHost()), [approved, agentId]);
  const onMessage = (m: unknown) => {
    if (comments.onMessage(m)) return;
    const d = m as { uiDiffReady?: boolean; uiDiffImage?: string; uiDiffApprove?: string } | null;
    if (d?.uiDiffReady) {
      ready.current = true;
      sendHost();
    } else if (d?.uiDiffImage) {
      const name = d.uiDiffImage;
      void queryClient
        .fetchQuery({ queryKey: ["ui-diff-image", dir, name], queryFn: () => readImage({ dir, file: name }), staleTime: Infinity, retry: false })
        .then((r) => frame.current?.postMessage({ uiDiffImage: name, data: `data:image/png;base64,${r.data}` }))
        .catch(() => {});
    } else if (d?.uiDiffApprove && agentId) {
      approve({ agentId, dir, id: d.uiDiffApprove }).then(
        (res) => {
          queryClient.setQueryData(["ui-diff", dir], (old: typeof results.data) => (old ? { ...old, approved: res.approved } : old));
          frame.current?.postMessage({ uiDiffApproved: res.approved });
        },
        (e: unknown) => frame.current?.postMessage({ uiDiffApproveError: (e as Error).message }),
      );
    }
  };
  const muted = theme.colors.foregroundMuted;
  if (query.error) return <Text style={{ color: muted, fontSize: font(theme).meta, padding: SPACE[3] }}>{(query.error as Error).message}</Text>;
  if (!html) return <Text style={{ color: muted, fontSize: font(theme).meta, padding: SPACE[3] }}>읽는 중…</Text>;
  // 리포트는 100vh 로 꽉 채우는 화면이라 높이를 정해 준다(탭은 남은 칸을 채운다).
  return (
    <>
      {height ? (
        <View style={{ borderRadius: RADIUS.md, overflow: "hidden" }}>
          <HtmlFrame ref={frame} html={html} autoHeight={false} height={height} onMessage={onMessage} />
        </View>
      ) : (
        <HtmlFrame ref={frame} html={html} fill onMessage={onMessage} />
      )}
      <View style={height ? undefined : { padding: SPACE[3] }}>
        <CommentBar c={comments} theme={theme} />
      </View>
    </>
  );
}

function Chip({ theme, status, text }: { theme: PluginTheme; status: UiDiffResult["status"]; text: string }) {
  const color = statusColor(theme, status);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1] }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
      <Text style={{ color: theme.colors.foreground, fontSize: font(theme).meta }}>{text}</Text>
    </View>
  );
}

// ── 채팅 카드 ─────────────────────────────────────────────

function UiDiffCardView({ item, theme, agentId }: PluginTimelineItemProps<UiDiffCard>) {
  const card = item.data;
  const workspaceId = useAgent(agentId, (a) => a.workspaceId);
  const query = useResults(card.dir);
  const open = () => workspaceId && requestOpen(workspaceId, card.dir);
  // 리포트는 100vh 화면이라 내용 높이를 잴 수 없어, 펼치면 정한 높이로 늘린다.
  const [expanded, setExpanded] = useState(false);
  return (
    <ChatCard
      theme={theme}
      icon="GitCompare"
      title="화면 비교"
      right={
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: SPACE[2] }}>
          {query.data ? <StatusCounts theme={theme} card={countOf(query.data.results)} /> : null}
          <Button theme={theme} size="sm" variant="ghost" icon={expanded ? "ChevronUp" : "ChevronDown"} label={expanded ? "접기" : "펼치기"} onPress={() => setExpanded(!expanded)} />
          <Button theme={theme} size="sm" icon="PanelRight" label="탭으로 열기" onPress={open} />
        </View>
      }
    >
      <Report dir={card.dir} theme={theme} height={expanded ? 1400 : 640} agentId={agentId} />
    </ChatCard>
  );
}

// ── 탭 ────────────────────────────────────────────────────

/** 여러 버튼을 한 덩어리로 묶은 선택 막대. */
function Segmented<T extends string>({ theme, value, options, onChange, stretch }: { theme: PluginTheme; value: T; options: readonly (readonly [T, string])[]; onChange(v: T): void; stretch?: boolean }) {
  return (
    <View style={{ flexDirection: "row", alignSelf: stretch ? "stretch" : "auto", padding: 2, gap: 2, borderRadius: RADIUS.md, backgroundColor: theme.colors.surface2 }}>
      {options.map(([v, label]) => (
        <Pressable
          key={v}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ selected: v === value }}
          onPress={() => onChange(v)}
          style={{ flexGrow: stretch ? 1 : 0, alignItems: "center", paddingHorizontal: stretch ? SPACE[2] : SPACE[3], paddingVertical: SPACE[1], borderRadius: RADIUS.md - 2, backgroundColor: v === value ? theme.colors.surface0 : "transparent" }}
        >
          <Text numberOfLines={1} style={{ color: v === value ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
            {label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** 오늘이면 시각만, 아니면 「11/26 15:04」. */
const when = (at: string) => {
  const d = new Date(at);
  const time = d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
  return d.toDateString() === new Date().toDateString() ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
};

type Run = UiDiffRun;

/** 레포 경로가 메인이거나 서브인 사용자 프로젝트(메인 레포가 같은 것을 먼저, server/projects.ts match 와 같은 순서). */
const userProjectOf = (projects: readonly UserProject[] | undefined, path: string | null | undefined) =>
  path ? (projects?.find((p) => p.main === path) ?? projects?.find((p) => p.subs.includes(path)) ?? null) : null;
type Filter = "session" | "project" | "all";

/** 0 이 아닌 상태만 「● 2」 처럼 짧게. */
function StatusCounts({ theme, card }: { theme: PluginTheme; card: Record<UiDiffResult["status"], number> }) {
  const items = (["error", "diff", "new", "same"] as const).filter((s) => card[s]);
  return (
    <View style={{ flexDirection: "row", gap: SPACE[3] }}>
      {items.map((s) => (
        <Chip key={s} theme={theme} status={s} text={`${LABEL[s]} ${card[s]}`} />
      ))}
    </View>
  );
}

function RunItem({ run, project, selected, theme, onPress }: { run: Run; project: string | null; selected: boolean; theme: PluginTheme; onPress(): void }) {
  const live = useAgent(run.agent ?? "", (a) => a.title);
  const muted = theme.colors.foregroundMuted;
  // 세션 제목(앱에 없으면 서버가 붙인 저장 제목). 세션을 모르는 기록은 폴더 이름.
  const title = live || run.title || pathParts(run.dir).slice(-2).join("/");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="비교 실행 고르기"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={{ gap: SPACE[1.5], paddingHorizontal: SPACE[3], paddingVertical: SPACE[2], borderRadius: RADIUS.md, borderWidth: 1, borderColor: selected ? theme.colors.accent : "transparent", backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface1 }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
        <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).meta, fontWeight: "600" }}>
          {title}
        </Text>
        <Text style={{ color: muted, fontSize: font(theme).meta }}>{when(run.at)}</Text>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
        <View style={{ flex: 1 }}>
          <StatusCounts theme={theme} card={run} />
        </View>
        <ProjectBadge theme={theme} name={project} />
      </View>
    </Pressable>
  );
}

/** 목록을 한 번에 더 그리는 개수. */
const PAGE = 50;

function RunList({ runs, projectOf, counts, filter, setFilter, selected, onPick, theme, compact, loading }: { runs: readonly Run[]; projectOf(run: Run): string | null; counts: Record<Filter, number>; filter: Filter; setFilter(f: Filter): void; selected?: string; onPick(dir: string): void; theme: PluginTheme; compact: boolean; loading: boolean }) {
  const muted = theme.colors.foregroundMuted;
  const empty = { session: "이 세션에서 돌린 화면 비교가 없습니다.", project: "이 프로젝트에서 돌린 화면 비교가 없습니다.", all: "아직 화면 비교 기록이 없습니다." }[filter];
  // 기록이 많아도 처음엔 한 쪽만 그리고, 끝 가까이 내리면 다음 쪽을 더 그린다. 필터를 바꾸면 처음 쪽으로 돌아간다.
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [filter]);
  const onScroll = ({ nativeEvent: { layoutMeasurement, contentOffset, contentSize } }: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (limit < runs.length && layoutMeasurement.height + contentOffset.y >= contentSize.height - 400) setLimit(limit + PAGE);
  };
  return (
    <ScrollView style={{ flex: 1 }} onScroll={onScroll} scrollEventThrottle={100} contentContainerStyle={{ padding: compact ? SPACE[3] : SPACE[4], gap: SPACE[2] }}>
      <Segmented<Filter>
        theme={theme}
        value={filter}
        options={[["session", `이 세션 ${counts.session}`], ["project", `이 프로젝트 ${counts.project}`], ["all", `전체 ${counts.all}`]]}
        onChange={setFilter}
        stretch
      />
      {!loading && !runs.length ? <Text style={{ color: muted, fontSize: font(theme).meta, paddingVertical: SPACE[2] }}>{empty}</Text> : null}
      {runs.slice(0, limit).map((run) => (
        <RunItem key={run.dir} run={run} project={projectOf(run)} selected={run.dir === selected} theme={theme} onPress={() => onPick(run.dir)} />
      ))}
    </ScrollView>
  );
}

/** 목록 칸 너비. 탭을 다시 열어도 유지한다. */
let listWidth = 300;
// 필터 세 칸(「이 프로젝트 99」)이 한 줄에 들어가는 너비.
const LIST_MIN = 260;
const LIST_MAX = 640;

/** 목록 칸과 상세 칸 사이를 끌어 목록 너비를 바꾼다. */
function ResizeHandle({ theme, width, onChange }: { theme: PluginTheme; width: number; onChange(w: number): void }) {
  const start = useRef(width);
  const latest = useRef(width);
  latest.current = width;
  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => void (start.current = latest.current),
      onPanResponderMove: (_e, g) => onChange(Math.max(LIST_MIN, Math.min(LIST_MAX, start.current + g.dx))),
    }),
  ).current;
  // cursor 는 RN Web 에서만 쓰인다(RN 타입에는 col-resize 가 없다).
  const webStyle = { cursor: "col-resize" } as object;
  return (
    <View {...responder.panHandlers} accessibilityLabel="목록 너비 조절" style={[{ width: 6, marginLeft: -3, marginRight: -3, zIndex: 1, alignItems: "center" }, webStyle]}>
      <View style={{ width: 1, flex: 1, backgroundColor: theme.colors.border }} />
    </View>
  );
}

/** 0 이 아닌 실패·차이·신규 수(「실패 1건 · 차이 3건」), 모두 0 이면 「차이 없음」. */
function runSummary(run: Run) {
  const parts = [run.error && `실패 ${run.error}건`, run.diff && `차이 ${run.diff}건`, run.new && `신규 ${run.new}건`].filter(Boolean);
  return parts.length ? parts.join(" · ") : "차이 없음";
}

export function UiDiffPanel({ theme, layout, workspaceId, tab, params, revision }: PluginWorkspacePanelProps<PanelParams>) {
  const req = params.dir ? { dir: params.dir, id: params.id } : null;
  // 「이 세션」 은 이 워크스페이스의 세션들과 그 하위 세션들이 돌린 것, 「이 프로젝트」 는 같은 원본 레포에서 돌린 것이다.
  const root = useWorkspace(workspaceId, (w) => w.projectRootPath);
  const names = useUserProjects().data;
  const userProjects = names?.projects;
  const here = userProjectOf(userProjects, root);
  // 사용자 프로젝트(프로젝트 관리 화면)에 없는 레포는 「기타」, 레포를 모르는 예전 기록은 배지 없음.
  const projectOf = (r: Run) => (r.project ? (userProjectOf(userProjects, r.project)?.name ?? otherName(names)) : null);
  const agentIds = useAgents({ where: (a) => a.workspaceId === workspaceId }).map((a) => a.id);
  const listRuns = useRpc(listUiDiffRuns);
  const query = useQuery({ queryKey: ["ui-diff-runs", revision], queryFn: () => listRuns({}), staleTime: 0, retry: false });
  const [filter, setFilter] = useState<Filter>("session");
  // 카드에서 연 결과가 우선이고, 목록에서 고르면 그것을 본다.
  const [sel, setSel] = useState<{ dir: string; id?: string } | null>(req);
  // 같은 폴더로 다시 열면 revision 이 올라, 탭 안에서 다른 실행을 골랐더라도 연 결과로 돌아간다.
  useEffect(() => setSel(req), [revision]);
  const [width, setWidth] = useState(listWidth);
  // 좁은 화면은 목록을 접어 두고 상세를 넓게 본다. 상세 머리의 버튼으로 편다.
  const [showList, setShowList] = useState(!layout.compact || !sel);
  const runs = query.data?.runs ?? [];
  const match: Record<Filter, (r: Run) => boolean> = {
    session: (r) => [r.agent, ...r.ancestors].some((id) => id && agentIds.includes(id)),
    project: (r) => (here ? userProjectOf(userProjects, r.project)?.id === here.id : Boolean(root && r.project === root)),
    all: () => true,
  };
  const shown = runs.filter(match[filter]);
  const counts = { session: runs.filter(match.session).length, project: runs.filter(match.project).length, all: runs.length };
  // 고른 것이 없으면 목록 첫 실행을 보인다.
  const current = sel ?? (shown[0] ? { dir: shown[0].dir } : null);
  const run = runs.find((r) => r.dir === current?.dir);
  const title = run ? [run.title, when(run.at)].filter(Boolean).join(" · ") : undefined;
  // 같은 폴더로 다시 돌린 실행이면, 그 전에 읽어 둔 결과·리포트·이미지 캐시(staleTime 무한)를 새로 읽게 한다.
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!run) return;
    const readAt = queryClient.getQueryState(["ui-diff-report", run.dir])?.dataUpdatedAt;
    if (!readAt || readAt >= Date.parse(run.at)) return;
    for (const key of ["ui-diff", "ui-diff-report", "ui-diff-image"]) void queryClient.invalidateQueries({ queryKey: [key, run.dir] });
  }, [run?.dir, run?.at]);
  // 탭 제목에 보고 있는 실행의 결과를 붙인다(「화면 비교 · 차이 3건」). 실행이 없으면 기본 제목으로 돌린다.
  const { setTitle } = tab;
  const tabTitle = run ? `화면 비교 · ${runSummary(run)}` : null;
  useEffect(() => setTitle(tabTitle), [setTitle, tabTitle]);
  const pick = (dir: string) => {
    setSel({ dir });
    if (layout.compact) setShowList(false);
  };
  const toggle = (
    <Pressable accessibilityRole="button" accessibilityLabel={showList ? "목록 접기" : "목록 펴기"} onPress={() => setShowList(!showList)} style={{ padding: SPACE[1] }}>
      <Icon name={showList ? "PanelLeftClose" : "PanelLeftOpen"} size={16} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
  return (
    <View style={{ flex: 1, flexDirection: "row", backgroundColor: theme.colors.surface0 }}>
      {showList || !current ? (
        <>
          <View style={{ width: layout.compact && !current ? "100%" : width }}>
            <RunList runs={shown} projectOf={projectOf} counts={counts} filter={filter} setFilter={setFilter} selected={current?.dir} onPick={pick} theme={theme} compact={layout.compact} loading={!query.data} />
          </View>
          {current ? <ResizeHandle theme={theme} width={width} onChange={(w) => setWidth((listWidth = w))} /> : null}
        </>
      ) : null}
      {current ? (
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], padding: layout.compact ? SPACE[3] : SPACE[4] }}>
            {toggle}
            <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: "600" }}>
              {title ?? pathParts(current.dir).slice(-2).join("/")}
            </Text>
            <ProjectBadge theme={theme} name={run ? projectOf(run) : null} />
          </View>
          <Report key={current.dir} dir={current.dir} theme={theme} agentId={run?.agent ?? null} />
        </View>
      ) : null}
    </View>
  );
}

export function registerUiDiff(client: PluginClientContext) {
  openPanel = (workspaceId, params) => void client.workspaceLayout(workspaceId).open({ panelId: PANEL, params });
  const removePanel = client.addWorkspacePanel({
    id: PANEL,
    title: "화면 비교",
    icon: "GitCompare",
    params: panelParams,
    identity: (p) => p.dir ?? "",
    Component: UiDiffPanel,
  });
  const removeTransformer = client.addTimelineTransformer({
    id: KIND,
    query: { itemType: "tool_call" },
    transform: ({ item }) => {
      if (item.status !== "completed") return undefined;
      const output = item.detail.type === "shell" ? item.detail.output : item.detail.type === "unknown" ? item.detail.output : undefined;
      const data = typeof output === "string" ? parseUiDiffOutput(output) : undefined;
      return data ? { items: [{ type: "plugin", kind: KIND, version: 1, data }] } : undefined;
    },
  });
  const removeRenderer = client.addTimelineRenderer({ kind: KIND, version: 1, schema: uiDiffCard, Component: UiDiffCardView });
  // 세션에 보내지 않고 이 워크스페이스에 「화면 비교」 탭을 열어 최근 실행 목록을 보인다.
  const removeSlash = client.addSlashCommand({
    // 「/ui-diff」 는 세션에 비교를 시키는 Claude 스킬(~/.claude/skills/ui-diff)이 쓴다. 플러그인 명령이 먼저라 이름을 나눈다.
    name: "ui-diff-view",
    description: "최근 화면 비교(ui-diff) 결과 열기 (에이전트에게 보내지 않음)",
    argumentHint: "",
    context: "workspace",
    onSubmit: ({ workspace }) => requestOpen(workspace.id, ""),
  });
  const removeCommand = client.addCommandCenterItem({
    id: "open-ui-diff",
    title: "화면 비교 열기",
    icon: "GitCompare",
    keywords: ["ui-diff", "diff", "screenshot", "화면", "비교", "스크린샷"],
    context: "workspace",
    onSelect: ({ workspace }) => requestOpen(workspace.id, ""),
  });
  return () => {
    void removeSlash();
    void removeCommand();
    openPanel = null;
    void removePanel();
    void removeTransformer();
    void removeRenderer();
  };
}
