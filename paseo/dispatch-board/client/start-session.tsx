import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { listArchivedSessions, listBaseOptions, startSettings, type BoardCard, type ScheduledStart, type UserProject } from "../shared/contracts";
import { shortHome } from "../shared/paths";
import { projectValue, startProjects, useUserProjects } from "./projects";
import { ScheduleRow } from "./schedule-start";
import { ago, Button, controlHeight, Empty, FieldInput, font, IconText, RADIUS, repoName, RUNNING_ICON, Segmented, SPACE, WEIGHT } from "./ui";

export type StartBase = { kind: "default" } | { kind: "pr"; number: number };

/** 카드에 적힌 PR(보안 패치 PR 카드 등)의 번호. 그 프로젝트 메인 레포의 PR 이고 끝나지 않은 카드일 때만. */
export function cardPrNumber(card: Pick<BoardCard, "prUrls" | "repo" | "column">, project: UserProject | null | undefined) {
  if (!project || card.column === "done" || card.repo !== repoName(project.main)) return null;
  const number = card.prUrls?.[0]?.match(/\/pull\/(\d+)/)?.[1];
  return number ? Number(number) : null;
}

export interface StartInput {
  cwd: string;
  /** 고른 사용자 프로젝트 id. null 은 「기타」. */
  project?: string | null;
  isolation: "worktree" | "directory";
  base?: StartBase;
  prompt: string;
}

/** 새 워크트리 기준 고르기: 기본 브랜치에서 새로, 또는 열린 PR 브랜치를 그대로. */
function BasePicker({
  theme,
  cwd,
  value,
  onChange,
}: {
  theme: PluginTheme;
  cwd: string;
  value: StartBase;
  onChange(base: StartBase): void;
}) {
  const list = useRpc(listBaseOptions);
  const query = useQuery({ queryKey: ["base-options", cwd], queryFn: () => list({ cwd }), staleTime: 60_000 });
  const options: { key: string; base: StartBase; icon: string; label: string; detail: string }[] = [
    {
      key: "default",
      base: { kind: "default" },
      icon: "GitBranchPlus",
      label: "기본 브랜치에서 새로",
      detail: query.data?.defaultBranch ?? (query.error ? "origin 기본 브랜치 · 열린 PR 목록을 불러오지 못했습니다" : "origin 기본 브랜치"),
    },
    ...(query.data?.prs ?? []).map((pr) => ({
      key: `pr-${pr.number}`,
      base: { kind: "pr", number: pr.number } as StartBase,
      icon: "GitPullRequest",
      label: `#${pr.number} ${pr.title}`,
      detail: `${pr.branch}${pr.author ? ` · ${pr.author}` : ""} · ${pr.worktreePath ? `열려 있는 워크트리(${shortHome(pr.worktreePath)})에서 이어 작업` : "이 브랜치를 새 워크트리로 받아 이어 작업"}`,
    })),
  ];
  const selectedKey = value.kind === "pr" ? `pr-${value.number}` : "default";
  return (
    <View style={{ borderRadius: RADIUS.lg, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1, overflow: "hidden", maxHeight: 260 }}>
      <ScrollView>
        {options.map((option, i) => {
          const selected = option.key === selectedKey;
          return (
            <Pressable
              key={option.key}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              onPress={() => onChange(option.base)}
              style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: SPACE[3],
                paddingHorizontal: SPACE[4],
                paddingVertical: SPACE[2],
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: theme.colors.border,
                backgroundColor: selected || hovered ? theme.colors.surface2 : "transparent",
              })}
            >
              <Icon name={selected ? "CircleCheck" : "Circle"} size={16} color={selected ? theme.colors.accent : theme.colors.foregroundMuted} />
              <View style={{ flex: 1, gap: 2 }}>
                <IconText theme={theme} icon={option.icon} text={option.label} color={theme.colors.foreground} size={font(theme).body} />
                <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
                  {option.detail}
                </Text>
              </View>
            </Pressable>
          );
        })}
        {query.isLoading ? <Empty theme={theme} text="열린 PR 을 불러오는 중..." /> : null}
      </ScrollView>
    </View>
  );
}

/** 프로젝트 하나. Segmented 의 한 칸과 같은 모양이다(라벨을 훅으로 읽어야 해서 따로 그린다). */
function ProjectOption({
  project,
  theme,
  compact,
  selected,
  onPick,
}: {
  project: UserProject;
  theme: PluginTheme;
  compact: boolean;
  selected: boolean;
  onPick(project: UserProject): void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={() => onPick(project)}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
        justifyContent: "center",
        height: controlHeight(compact, "sm"),
        paddingHorizontal: SPACE[3],
        borderRadius: RADIUS.lg,
        backgroundColor: selected || hovered ? theme.colors.surface2 : "transparent",
      })}
    >
      <Text
        style={{
          color: selected ? theme.colors.foreground : theme.colors.foregroundMuted,
          fontSize: font(theme).body,
          fontWeight: selected ? WEIGHT.medium : WEIGHT.normal,
        }}
      >
        {project.name}
      </Text>
    </Pressable>
  );
}

/**
 * 카드 내용으로 새 세션을 연다. 고를 것은 프로젝트뿐이고, 첫 메시지는 카드 제목·메모다.
 * 격리 방식·기준 브랜치는 「옵션」 안에 두고 기기에 기억한다. 모델은 작업 세션 기본값(Opus 5.5 · high · auto)이다.
 */
export function StartSession({
  theme,
  compact,
  prompt,
  project: cardProject,
  prOf,
  attachmentCount = 0,
  pending,
  onStart,
  scheduledAt,
  scheduleError,
  onSchedule,
  onPick,
  parentTitle,
}: {
  theme: PluginTheme;
  compact: boolean;
  /** 보낼 첫 메시지(카드 제목·메모). 누르는 순간의 편집 내용을 쓴다. */
  prompt: string;
  /** 카드에 정해 둔 프로젝트 id(chosenProject). 아직 고르지 않았으면 이 프로젝트를 먼저 고른다. */
  project: string | null;
  /** 그 프로젝트로 열 때 이어 작업할 카드의 PR 번호. 있으면 기준을 그 PR 로 먼저 고른다. */
  prOf(project: UserProject | null): number | null;
  /** 첫 메시지와 함께 보낼 카드 첨부 수. */
  attachmentCount?: number;
  pending: boolean;
  onStart(input: StartInput): void;
  /** 카드의 자동 시작 예약 시각. */
  scheduledAt: string | null;
  scheduleError: string | null;
  /** 지금 고른 설정으로 자동 시작을 예약한다. start 가 null 이면 취소. */
  onSchedule(start: ScheduledStart | null): void;
  /** 프로젝트를 고르면 알린다(카드 내용 칸이 저장할 때 카드 프로젝트로 쓴다). */
  onPick?(projectId: string | null): void;
  /** 고른 상위 세션 제목. 있으면 그 세션의 하위 세션으로 연다. */
  parentTitle?: string;
}) {
  const settings = useSettings(startSettings);
  const names = useUserProjects().data;
  const projects = startProjects(names);
  const [picked, setPicked] = useState<string | null>(null);
  const [pickedIsolation, setIsolation] = useState<"worktree" | "directory">("worktree");
  const [pickedBase, setBase] = useState<StartBase | null>(null);
  const [showOptions, setShowOptions] = useState(false);

  // 저장된 마지막 선택을 한 번 불러온다.
  const saved = settings.status === "ready" ? settings.values : null;
  useEffect(() => {
    if (!saved) return;
    setIsolation(saved.isolation);
  }, [saved?.isolation]);

  // 직접 고른 것, 카드의 프로젝트 순. 카드에 프로젝트가 없으면 아무것도 고르지 않은 채로 둔다.
  const project = projects.find((p) => p.id === picked) ?? projects.find((p) => p.id === cardProject) ?? null;
  // 「기타」 폴더는 레포가 아닐 수 있어 늘 폴더 그대로 연다. 기억해 둔 격리 방식은 바꾸지 않는다.
  const other = project !== null && projectValue(project) === null;
  const isolation = other ? "directory" : pickedIsolation;
  const pr = prOf(project);
  const base: StartBase = pickedBase ?? (pr ? { kind: "pr", number: pr } : { kind: "default" });
  const selectedPath = project?.main ?? null;
  const ready = Boolean(selectedPath && prompt.trim()) && !pending;
  const start = () => {
    if (!selectedPath || !prompt.trim() || pending) return;
    if (settings.status === "ready") {
      settings.save({ projectPath: selectedPath, isolation: pickedIsolation }, settings.revision).catch(() => {}); // 마지막 선택 기억 실패는 시작을 막지 않는다
    }
    onStart({ cwd: selectedPath, project: project && projectValue(project), isolation, base: isolation === "worktree" ? base : undefined, prompt: prompt.trim() });
  };
  const schedule = (at: string | null) => {
    if (!at) return onSchedule(null);
    if (!selectedPath || !prompt.trim()) return;
    if (settings.status === "ready") {
      settings.save({ projectPath: selectedPath, isolation: pickedIsolation }, settings.revision).catch(() => {});
    }
    onSchedule({ at, cwd: selectedPath, project: project && projectValue(project), isolation, base: isolation === "worktree" ? base : undefined });
  };
  const where = other ? "폴더 그대로" : isolation === "directory" ? "프로젝트 폴더 그대로" : base.kind === "pr" ? `PR #${base.number} 이어 작업` : "새 워크트리";

  return (
    <View style={{ gap: SPACE[3] }}>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          gap: SPACE[1],
          padding: SPACE[0.5],
          borderRadius: RADIUS.lg,
          backgroundColor: theme.colors.surface1,
          alignSelf: "flex-start",
        }}
      >
        {projects.map((p) => (
          <ProjectOption
            key={p.id}
            project={p}
            theme={theme}
            compact={compact}
            selected={p.id === project?.id}
            onPick={(next) => {
              setPicked(next.id);
              onPick?.(projectValue(next));
              setBase(null); // 프로젝트가 바뀌면 PR 목록도 바뀐다.
            }}
          />
        ))}
        {names?.projects.length === 0 ? (
          <Text style={{ paddingHorizontal: SPACE[3], paddingVertical: SPACE[1.5], color: theme.colors.foregroundMuted, fontSize: font(theme).body }}>
            「프로젝트」 화면에서 레포를 묶은 프로젝트를 만들 수 있습니다
          </Text>
        ) : null}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[3] }}>
        <Button
          theme={theme}
          compact={compact}
          variant={ready ? "default" : "secondary"}
          icon={pending ? RUNNING_ICON : "Play"}
          label={pending ? "시작하는 중..." : parentTitle ? "하위 세션으로 시작" : "새 세션 시작"}
          onPress={start}
        />
        <Button
          theme={theme}
          compact={compact}
          variant="ghost"
          icon={showOptions ? "ChevronUp" : "SlidersHorizontal"}
          label="옵션"
          onPress={() => setShowOptions((v) => !v)}
        />
      </View>
      <View style={{ gap: SPACE[1] }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
          {!project ? "프로젝트를 고르세요" : !prompt.trim() ? "카드 제목을 먼저 쓰세요" : `${project.name} · ${repoName(project.main)} · ${where} · Opus 5.5 · high · auto`}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
          {parentTitle
            ? `「${parentTitle}」의 하위 세션으로 열고, 상위 세션에 맡긴 일을 알립니다. 카드는 상위 카드 아래 줄로 합쳐집니다`
            : attachmentCount
              ? `첫 메시지는 카드 제목·메모와 첨부 ${attachmentCount}개입니다`
              : "첫 메시지는 카드 제목과 메모입니다"}
        </Text>
      </View>
      {showOptions ? (
        <View style={{ gap: SPACE[3] }}>
          {other ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{`「${project.name}」 세션은 늘 ${shortHome(project.main)} 폴더에서 엽니다`}</Text>
          ) : (
            <Segmented<"worktree" | "directory">
              theme={theme}
              compact={compact}
              value={isolation}
              options={[
                { value: "worktree", label: "새 워크트리", icon: "GitBranchPlus" },
                { value: "directory", label: "프로젝트 폴더 그대로", icon: "Folder" },
              ]}
              onChange={setIsolation}
            />
          )}
          {isolation === "worktree" && selectedPath ? (
            <BasePicker theme={theme} cwd={selectedPath} value={base} onChange={setBase} />
          ) : null}
        </View>
      ) : null}
      <ScheduleRow
        theme={theme}
        scheduledAt={scheduledAt}
        error={scheduleError}
        disabled={!selectedPath || !prompt.trim()}
        onSchedule={schedule}
      />
    </View>
  );
}

/** 보관된 세션 목록. 고르면 카드에 연결하고, 「열기」는 그 세션을 열어 Paseo 의 보관 해제 버튼으로 이어 가게 한다. */
export function ArchivedPicker({
  theme,
  compact,
  selectedId,
  onPick,
  onOpen,
}: {
  theme: PluginTheme;
  compact: boolean;
  selectedId: string | null;
  onPick(id: string): void;
  onOpen(id: string): void;
}) {
  const list = useRpc(listArchivedSessions);
  const query = useQuery({ queryKey: ["archived-sessions"], queryFn: () => list({}) });
  const [search, setSearch] = useState("");
  const sessions = query.data?.sessions ?? [];
  if (query.isLoading) return <Empty theme={theme} text="불러오는 중..." />;
  if (query.error) return <Empty theme={theme} text={`보관된 세션을 불러오지 못했습니다 (${String(query.error)})`} />;
  if (sessions.length === 0) return <Empty theme={theme} text="보관된 세션이 없습니다" />;
  const needle = search.trim().toLowerCase();
  const shown = needle
    ? sessions.filter((s) => [s.title, s.project ?? "", repoName(s.cwd)].some((text) => text.toLowerCase().includes(needle)))
    : sessions;
  return (
    <View style={{ gap: SPACE[2] }}>
      <FieldInput
        theme={theme}
        compact={compact}
        value={search}
        onChangeText={setSearch}
        placeholder={`보관된 세션 ${sessions.length}개에서 제목·프로젝트로 찾기`}
        accessibilityLabel="보관된 세션 찾기"
      />
      {shown.length === 0 ? (
        <Empty theme={theme} text="찾는 세션이 없습니다" />
      ) : (
        // 목록이 길어도 내용 칸이 길어지지 않게 높이를 묶고 안에서 스크롤한다(BasePicker 와 같은 방식).
        <View style={{ borderRadius: RADIUS.lg, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1, overflow: "hidden", maxHeight: 320 }}>
          <ScrollView>
            {shown.map((session, i) => (
              <ArchivedRow
                key={session.id}
                theme={theme}
                compact={compact}
                first={i === 0}
                session={session}
                selected={session.id === selectedId}
                onPick={onPick}
                onOpen={onOpen}
              />
            ))}
          </ScrollView>
        </View>
      )}
    </View>
  );
}

function ArchivedRow({
  theme,
  compact,
  first,
  session,
  selected,
  onPick,
  onOpen,
}: {
  theme: PluginTheme;
  compact: boolean;
  first: boolean;
  session: { id: string; title: string; cwd: string; project: string | null; archivedAt: string };
  selected: boolean;
  onPick(id: string): void;
  onOpen(id: string): void;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    // hover 는 줄 전체에서 감지해 오른쪽 버튼 자리까지 함께 칠한다.
    <View
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.border,
        backgroundColor: selected || hovered ? theme.colors.surface2 : "transparent",
      }}
    >
      <Pressable
        accessibilityRole="radio"
        accessibilityState={{ selected }}
        accessibilityLabel={`${session.title} 연결`}
        onPress={() => onPick(session.id)}
        style={{ flex: 1, gap: SPACE[1], paddingHorizontal: SPACE[4], paddingVertical: SPACE[3] }}
      >
        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>
          {session.title}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[3] }}>
          <IconText theme={theme} icon="Folder" text={session.project ?? repoName(session.cwd)} />
          <IconText theme={theme} icon="Archive" text={`${ago(session.archivedAt)} 보관`} />
        </View>
      </Pressable>
      <View style={{ paddingRight: SPACE[3] }}>
        <Button theme={theme} compact={compact} variant="outline" icon="ArrowUpRight" label="열기" onPress={() => onOpen(session.id)} />
      </View>
    </View>
  );
}
