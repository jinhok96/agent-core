import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { ProjectIcon, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { useProjects } from "./core/hosts";
import { editRepoList, listUserProjects, OTHER_PROJECT_ID, OTHER_PROJECT_LABEL, saveUserProjects, type BoardCard, type UserProject } from "../shared/contracts";
import { Kanban } from "./kanban";
import { Cell, DetailHead, ListDetail, ListRow, useAutosave, useSelection } from "./list-detail";
import { Button, controlHeight, Empty, FieldInput, FieldLabel, font, Icon, RADIUS, repoName, SPACE, translucent, WEIGHT } from "./ui";
import { usePushedQuery } from "./data";
import { shortHome } from "../shared/paths";

const PROJECTS_KEY = ["user-projects"] as const;

/** 프로젝트 정의 파일이 바뀌면 서버 푸시(projects)로 다시 읽는다. */
export function useUserProjects() {
  const list = useRpc(listUserProjects);
  return usePushedQuery("projects", PROJECTS_KEY, () => list({}));
}

interface ProjectNames {
  projects: readonly UserProject[];
  other: string;
}

/** 프로젝트 없는 세션 카드의 이름. */
export const otherName = (projects: ProjectNames | undefined) => projects?.other ?? OTHER_PROJECT_LABEL;

/** 새 세션을 열 곳으로 고를 수 있는 프로젝트. 끝에 「기타」가 붙는다. 아직 못 읽었으면 비어 있다. */
export function startProjects(names: (ProjectNames & { otherDir: string }) | undefined): UserProject[] {
  return names ? [...names.projects, { id: OTHER_PROJECT_ID, name: names.other, main: names.otherDir, subs: [] }] : [];
}

/** startProjects 에서 카드에 정해 둔 프로젝트의 id. 아직 정하지 않았으면 null. */
export const chosenProject = (card: Pick<BoardCard, "project" | "projectManual">) => card.project ?? (card.projectManual ? OTHER_PROJECT_ID : null);

/** 카드·세션 시작에 적는 프로젝트 값. 「기타」는 null 이다. */
export const projectValue = (project: UserProject) => (project.id === OTHER_PROJECT_ID ? null : project.id);

/** 카드의 프로젝트 이름. 세션 없는 메모 카드는 null, 프로젝트가 없거나 지워졌으면 「기타」. */
export function cardProjectName(card: Pick<BoardCard, "sessionId" | "project" | "projectManual">, projects: ProjectNames | undefined) {
  if (!card.sessionId && !card.projectManual && !card.project) return null;
  return projects?.projects.find((p) => p.id === card.project)?.name ?? otherName(projects);
}

/** 프로젝트 배지. 「기타」는 흐리게 그린다. */
export function ProjectBadge({ theme, name }: { theme: PluginTheme; name: string | null }) {
  const other = name === otherName(useUserProjects().data);
  if (!name) return null;
  return (
    <View
      style={{
        flexShrink: 1,
        paddingHorizontal: SPACE[1.5],
        borderRadius: RADIUS.md,
        borderWidth: 1,
        // 행·카드 바탕(선택·hover·주의 색)이 비치도록 글자색을 옅게 깐다.
        borderColor: other ? theme.colors.border : "transparent",
        backgroundColor: other ? "transparent" : translucent(theme.colors.foreground, 0.1, theme.colors.surface2),
        opacity: other ? 0.7 : 1,
      }}
    >
      <Text numberOfLines={1} style={{ color: other ? theme.colors.foregroundMuted : theme.colors.foreground, fontSize: font(theme).meta, lineHeight: font(theme).meta + 6 }}>
        {name}
      </Text>
    </View>
  );
}

/** 레포 칩. 메인 레포는 하나만(radio), 서브 레포는 여럿(checkbox). */
function RepoChip({ theme, compact, path, selected, role, onPress }: { theme: PluginTheme; compact: boolean; path: string; selected: boolean; role: "radio" | "checkbox"; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityState={role === "radio" ? { selected } : { checked: selected }}
      accessibilityLabel={path}
      onPress={onPress}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
        justifyContent: "center",
        height: controlHeight(compact, "sm"),
        paddingHorizontal: SPACE[3],
        borderRadius: RADIUS.lg,
        backgroundColor: selected || hovered ? theme.colors.surface2 : "transparent",
      })}
    >
      <Text style={{ color: selected ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: font(theme).body, fontWeight: selected ? WEIGHT.medium : WEIGHT.normal }}>
        {repoName(path)}
      </Text>
    </Pressable>
  );
}

function ChipGroup({ theme, children }: { theme: PluginTheme; children: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE[1], padding: SPACE[0.5], borderRadius: RADIUS.lg, backgroundColor: theme.colors.surface1, alignSelf: "flex-start" }}>
      {children}
    </View>
  );
}

/** 프로젝트에 고를 레포 목록: 폴더 경로로 더하고, 안 쓰는 것은 뺀다. 프로젝트가 쓰는 레포는 쓰는 곳을 보이고 빼지 못하게 한다. */
/** picked: 지금 고치는 프로젝트가 고른 레포. 아직 저장하지 않았어도 빼지 못하게 한다. */
function RepoManager({ theme, compact, picked = [] }: { theme: PluginTheme; compact: boolean; picked?: readonly (string | null)[] }) {
  const data = useUserProjects().data;
  const client = useQueryClient();
  const toast = useToast();
  const edit = useRpc(editRepoList);
  const [path, setPath] = useState("");
  const editing = useMutation({
    mutationFn: edit,
    onSuccess: (lists, input) => {
      client.setQueryData(PROJECTS_KEY, (old: typeof data) => (old ? { ...old, ...lists } : old));
      if (input.action === "add") setPath("");
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : String(error)),
  });
  const add = () => {
    if (path.trim() && !editing.isPending) editing.mutate({ path: path.trim(), action: "add" });
  };
  const userOf = (repo: string) => data?.projects.find((p) => p.main === repo || p.subs.includes(repo))?.name;
  const row = (repo: string, right: ReactNode, first: boolean) => (
    <View key={repo} style={{ flexDirection: "row", alignItems: "center", gap: SPACE[3], minHeight: 48, paddingHorizontal: SPACE[3], borderTopWidth: first ? 0 : 1, borderTopColor: theme.colors.border }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>{repoName(repo)}</Text>
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{shortHome(repo)}</Text>
      </View>
      {right}
    </View>
  );
  const box = { borderRadius: RADIUS.lg, borderWidth: 1, borderColor: theme.colors.border, overflow: "hidden" as const };
  const repos = data?.repos ?? [];
  const hidden = data?.hidden ?? [];
  return (
    <>
      <View style={{ gap: SPACE[2] }}>
        <FieldLabel theme={theme} icon="FolderPlus" text="레포 추가" />
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
          <View style={{ flex: 1 }}>
            <FieldInput theme={theme} compact={compact} value={path} onChangeText={setPath} onSubmitEditing={add} autoCapitalize="none" autoCorrect={false} placeholder="git 레포 폴더의 경로" accessibilityLabel="추가할 레포 경로" />
          </View>
          <Button theme={theme} compact={compact} variant={path.trim() ? "default" : "secondary"} icon="Plus" label="추가" onPress={add} />
        </View>
      </View>
      <View style={{ gap: SPACE[2] }}>
        <FieldLabel theme={theme} icon="FolderGit2" text="고를 수 있는 레포" />
        {repos.length ? (
          <View style={box}>
            {repos.map((repo, i) => {
              const user = userOf(repo);
              const inUse = user ? `「${user}」에서 사용 중` : picked.includes(repo) ? "이 프로젝트에서 고름" : null;
              return row(
                repo,
                inUse ? (
                  <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{inUse}</Text>
                ) : (
                  <Button theme={theme} compact={compact} size="sm" variant="ghost" icon="X" label="빼기" accessibilityLabel={`${repoName(repo)} 목록에서 빼기`} onPress={() => editing.mutate({ path: repo, action: "remove" })} />
                ),
                i === 0,
              );
            })}
          </View>
        ) : (
          <Empty theme={theme} text="고를 수 있는 레포가 없습니다. 위에 경로를 적어 추가하세요." />
        )}
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>목록에서 빼도 폴더와 세션은 그대로입니다.</Text>
      </View>
      {hidden.length ? (
        <View style={{ gap: SPACE[2] }}>
          <FieldLabel theme={theme} icon="EyeOff" text="뺀 레포" />
          <View style={box}>
            {hidden.map((repo, i) =>
              row(
                repo,
                <Button theme={theme} compact={compact} size="sm" variant="ghost" icon="Undo2" label="다시 넣기" accessibilityLabel={`${repoName(repo)} 다시 넣기`} onPress={() => editing.mutate({ path: repo, action: "add" })} />,
                i === 0,
              ),
            )}
          </View>
        </View>
      ) : null}
    </>
  );
}

/** 「기타」의 내용. 늘 있는 자리라 고치거나 지울 것이 없다. */
function OtherDetail({ theme, name, dir }: { theme: PluginTheme; name: string; dir: string }) {
  return (
    <>
      <DetailHead theme={theme} title={name} />
      <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body, lineHeight: font(theme).body + 7 }}>
        {`레포 없는 일을 여는 기본 프로젝트입니다. 따로 등록하지 않아도 늘 있고, 새 세션과 카드에서 고르면 ${shortHome(dir)} 폴더에서 엽니다.`}
      </Text>
    </>
  );
}

/** 오른쪽 내용: 프로젝트 고치기. 이미 있는 프로젝트는 고치는 대로 저장하고, 새 프로젝트는 「만들기」를 눌러야 생긴다. */
function Editor({
  theme,
  compact,
  initial,
  repos,
  onSave,
  onDelete,
}: {
  theme: PluginTheme;
  compact: boolean;
  initial: UserProject | null;
  repos: readonly string[];
  onSave(project: UserProject): void;
  onDelete?(): void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [main, setMain] = useState<string | null>(initial?.main ?? null);
  const [subs, setSubs] = useState<readonly string[]>(initial?.subs ?? []);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [managing, setManaging] = useState(false);
  const ready = Boolean(name.trim() && main);
  const save = (patch: { main?: string; subs?: readonly string[] } = {}) => {
    const next = { name: name.trim(), main, subs, ...patch };
    // 이름을 비우는 동안은 저장하지 않는다(앞 이름이 남는다).
    if (!next.name || !next.main) return;
    onSave({ id: initial?.id ?? `prj-${Date.now().toString(36)}`, name: next.name, main: next.main, subs: [...next.subs] });
  };
  const typing = useAutosave(save);
  const pickRepos = (nextMain: string | null, nextSubs: readonly string[]) => {
    setMain(nextMain);
    setSubs(nextSubs);
    if (!initial || !nextMain) return;
    typing.cancel();
    save({ main: nextMain, subs: nextSubs });
  };
  return (
    <>
      {initial ? null : <DetailHead theme={theme} title="새 프로젝트" />}
      <View style={{ gap: SPACE[2] }}>
        <FieldLabel theme={theme} icon="Type" text="이름" />
        <FieldInput
          theme={theme}
          compact={compact}
          value={name}
          onChangeText={(text) => {
            setName(text);
            if (initial) typing.touch();
          }}
          onBlur={typing.flush}
          autoFocus={!initial}
          placeholder="예: 쇼핑몰"
          accessibilityLabel="프로젝트 이름"
        />
      </View>
      <View style={{ gap: SPACE[2] }}>
        <FieldLabel theme={theme} icon="FolderGit2" text="메인 레포 (주로 작업하고 커밋할 레포)" />
        <ChipGroup theme={theme}>
          {repos.map((path) => (
            <RepoChip key={path} theme={theme} compact={compact} path={path} role="radio" selected={path === main} onPress={() => pickRepos(path, subs.filter((s) => s !== path))} />
          ))}
        </ChipGroup>
      </View>
      <View style={{ gap: SPACE[2] }}>
        <FieldLabel theme={theme} icon="FolderTree" text="서브 레포 (참조하고 필요하면 커밋·PR 도 할 레포)" />
        <ChipGroup theme={theme}>
          {repos
            .filter((path) => path !== main)
            .map((path) => (
              <RepoChip
                key={path}
                theme={theme}
                compact={compact}
                path={path}
                role="checkbox"
                selected={subs.includes(path)}
                onPress={() => pickRepos(main, subs.includes(path) ? subs.filter((s) => s !== path) : [...subs, path])}
              />
            ))}
        </ChipGroup>
        <View style={{ alignSelf: "flex-start" }}>
          <Button theme={theme} compact={compact} size="sm" variant="ghost" icon={managing ? "ChevronUp" : "FolderPlus"} label="찾는 레포가 없으면 추가" onPress={() => setManaging((v) => !v)} />
        </View>
      </View>
      {managing ? <RepoManager theme={theme} compact={compact} picked={[main, ...subs]} /> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE[2] }}>
        {onDelete ? (
          confirmDelete ? (
            <>
              <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>이 프로젝트를 지울까요?</Text>
              <Button
                theme={theme}
                compact={compact}
                variant="outline"
                danger
                icon="Trash2"
                label="지우기"
                onPress={() => {
                  typing.cancel();
                  onDelete();
                }}
              />
              <Button theme={theme} compact={compact} variant="ghost" label="취소" onPress={() => setConfirmDelete(false)} />
            </>
          ) : (
            <Button theme={theme} compact={compact} variant="outline" icon="Trash2" label="프로젝트 삭제" onPress={() => setConfirmDelete(true)} />
          )
        ) : (
          <>
            <Button theme={theme} compact={compact} variant={ready ? "default" : "secondary"} icon="Check" label="만들기" onPress={() => save()} />
            {ready ? null : <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>이름과 메인 레포를 정하면 만들 수 있습니다</Text>}
          </>
        )}
      </View>
    </>
  );
}

const COLUMNS = [{ id: "projects", title: "프로젝트", icon: "FolderKanban" }];
const NEW = "new";
const REPOS = "repos";

/** 프로젝트 관리: 내가 쓸 프로젝트를 만들고, 레포를 고르고, 끌어서 순서를 바꾼다. */
export function ProjectsScreen({ theme, layout }: PluginScreenProps) {
  const compact = layout.compact;
  const query = useUserProjects();
  // 고를 레포 목록은 파일이 아니라 폴더·워크스페이스에서 나와 푸시가 오지 않으므로 화면을 열 때마다 읽는다.
  useEffect(() => void query.refetch(), []);
  const client = useQueryClient();
  const toast = useToast();
  const save = useRpc(saveUserProjects);
  const projects = query.data?.projects ?? [];
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useSelection(projects[0]?.id ?? null, (id) => id === NEW || id === REPOS || id === OTHER_PROJECT_ID || projects.some((p) => p.id === id));
  const editing = projects.find((p) => p.id === picked);
  // 메인 레포가 Paseo 프로젝트로 등록돼 있으면 그 아이콘을 이름 앞에 그린다.
  const paseoProjects = useProjects({ groupBy: (p) => p.rootPath });
  const paseoProjectOf = (main: string) => paseoProjects.find((g) => g.key === main)?.items[0];
  // 내용 칸이 내려가며 저장할 때도(다른 줄을 고름) 가장 최근 목록에 얹는다.
  const latest = useRef(projects);
  latest.current = projects;
  const saving = useMutation({
    mutationKey: ["user-projects-save"],
    mutationFn: (next: UserProject[]) => save({ projects: next }),
    onMutate: async (next) => {
      // 파일 변경 푸시로 나간 옛 목록 refetch 가 낙관적 값을 덮지 않게 한다.
      await client.cancelQueries({ queryKey: ["user-projects"] });
      client.setQueryData(["user-projects"], (old: typeof query.data) => (old ? { ...old, projects: next } : old));
    },
    // 저장이 겹치면 앞 저장의 응답이 뒤 변경을 되돌리지 않게, 마지막 저장의 응답만 쓴다.
    onSuccess: (saved) => {
      if (client.isMutating({ mutationKey: ["user-projects-save"] }) <= 1) client.setQueryData(["user-projects"], (old: typeof query.data) => (old ? { ...old, projects: saved.projects } : old));
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : String(error));
      void query.refetch();
    },
    onSettled: () => void client.invalidateQueries({ queryKey: ["board"] }),
  });
  const onMove = useCallback(
    (project: UserProject, _column: string, index: number) => {
      const rest = projects.filter((p) => p.id !== project.id);
      rest.splice(index, 0, project);
      saving.mutate(rest);
    },
    [projects, saving],
  );
  const getId = useCallback((p: UserProject) => p.id, []);
  const getColumn = useCallback(() => "projects", []);

  const other = otherName(query.data);
  const show = (id: string) => (setPicked(id), setOpen(true));

  return (
    <ListDetail
      theme={theme}
      compact={compact}
      fill
      toolbar={() => (
        <>
          <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
            새 세션과 세션 배지에 나오는 프로젝트입니다. 끌어서 순서를 바꿉니다.
          </Text>
          <Button theme={theme} compact={compact} variant="outline" icon="FolderGit2" label="레포 관리" onPress={() => show(REPOS)} />
          <Button theme={theme} compact={compact} variant="default" icon="Plus" label="새 프로젝트" onPress={() => show(NEW)} />
        </>
      )}
      list={(tight) =>
        query.data ? (
            <Kanban
              theme={theme}
              plain
              padding={compact ? 0 : SPACE[3]}
              columns={COLUMNS}
              items={projects}
              getId={getId}
              getColumn={getColumn}
              onMove={onMove}
              renderCard={(project, dragging) => {
                const known = paseoProjectOf(project.main);
                return (
                  <ListRow theme={theme} height={52} selected={dragging || project.id === picked} label={`${project.name} 편집`} onPress={() => show(project.id)}>
                    <Icon name="GripVertical" size={14} color={theme.colors.foregroundMuted} />
                    <View style={{ width: 20, alignItems: "center" }}>
                      {known ? <ProjectIcon project={known} size={18} displayName={project.name} /> : <Icon name="Folder" size={16} color={theme.colors.foregroundMuted} />}
                    </View>
                    <Cell theme={theme} width={tight ? 110 : 170} strong text={project.name} />
                    <Cell theme={theme} muted text={[project.main, ...project.subs].map(repoName).join(", ")} />
                  </ListRow>
                );
              }}
              // 「기타」는 등록하지 않아도 늘 마지막에 있다. 순서를 바꾸지 않으므로 끄는 손잡이 자리를 비운다.
              renderFooter={() => (
                <ListRow theme={theme} height={52} selected={picked === OTHER_PROJECT_ID} label={`${other} 보기`} onPress={() => show(OTHER_PROJECT_ID)}>
                  <View style={{ width: 14 }} />
                  <View style={{ width: 20, alignItems: "center" }}>
                    <Icon name="Folder" size={16} color={theme.colors.foregroundMuted} />
                  </View>
                  <Cell theme={theme} width={tight ? 110 : 170} strong text={other} />
                  <Cell theme={theme} muted text="레포 없는 일 · 기본 프로젝트" />
                </ListRow>
              )}
            />
        ) : (
          <Empty theme={theme} text={query.error ? `프로젝트를 못 읽었습니다: ${String(query.error)}` : "불러오는 중..."} />
        )
      }
      detail={
        editing || picked === NEW ? (
          <Editor
            key={picked}
            theme={theme}
            compact={compact}
            initial={editing ?? null}
            repos={query.data?.repos ?? []}
            onDelete={
              editing
                ? () => {
                    saving.mutate(projects.filter((p) => p.id !== editing.id));
                    setOpen(false);
                  }
                : undefined
            }
            onSave={(project) => {
              const known = latest.current.some((p) => p.id === project.id);
              saving.mutate(known ? latest.current.map((p) => (p.id === project.id ? project : p)) : [...latest.current, project]);
              if (!known) setPicked(project.id);
            }}
          />
        ) : picked === REPOS ? (
          <>
            <DetailHead theme={theme} title="레포 관리" />
            <RepoManager theme={theme} compact={compact} />
          </>
        ) : picked === OTHER_PROJECT_ID && query.data ? (
          <OtherDetail theme={theme} name={other} dir={query.data.otherDir} />
        ) : null
      }
      detailKey={picked}
      open={open}
      onBack={() => setOpen(false)}
    />
  );
}
