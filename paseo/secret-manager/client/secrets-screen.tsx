import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { copyText, Icon, Loading, Modal, ScrollView, SettingsCard, SettingsRow, SettingsSelect, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { listSecrets, removeSecret, revealSecret, saveSecret, SECRET_NAME, type SecretInfo } from "../shared/contracts";
import { Button, controlHeight, FieldInput, FieldLabel, font, IconButton, SPACE, WEIGHT } from "./ui";

const QUERY_KEY = ["secret-manager", "list"];
const GLOBAL = "global";

function baseName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** 홈 폴더를 ~ 로 줄인다. */
function shortPath(path: string) {
  return path.replace(/^(?:\/Users\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)/, "~");
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** 아이콘 버튼 히트 영역이 글리프(16)보다 큰 만큼 바깥으로 넘겨, 마지막 글리프 잉크를 카드 오른쪽 rail 에 맞춘다(design.md §8). */
function glyphOverhang(compact: boolean) {
  return -(controlHeight(compact, "sm") - 16) / 2;
}

function SecretRow({ theme, compact, secret, onEdit }: { theme: PluginTheme; compact: boolean; secret: SecretInfo; onEdit(): void }) {
  const reveal = useRpc(revealSecret);
  const toast = useToast();
  const [value, setValue] = useState<string | null>(null);
  const fetchValue = async () => (await reveal({ id: secret.id })).value;
  // 값을 펼쳐도 설명은 남겨 둔다.
  // 좁은 화면에서 긴 이름이 단어 중간이 아니라 _ 뒤에서 줄바꿈되게 폭 없는 공백을 넣는다.
  const hint = value === null ? secret.description || undefined : secret.description ? `${secret.description}\n${value}` : value;
  const copy = async () => {
    try {
      await copyText(value ?? (await fetchValue()));
      toast.show(`${secret.name} 값을 복사했습니다`, { variant: "success" });
    } catch (error) {
      toast.error(`복사하지 못했습니다: ${errorText(error)}`);
    }
  };
  // 이 화면에서 가장 자주 하는 일이 값 복사라, 줄 어디를 눌러도 복사한다.
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${secret.name} 값 복사`}
      onPress={copy}
      style={({ hovered, pressed }: { pressed: boolean; hovered?: boolean }) => ({ backgroundColor: hovered || pressed ? theme.colors.surface2 : "transparent" })}
    >
      {({ hovered }: { pressed: boolean; hovered?: boolean }) => (
        <SettingsRow label={secret.name.replace(/_/g, "_\u200b")} hint={hint}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1], marginRight: glyphOverhang(compact) }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1.5], marginRight: SPACE[2] }}>
              {hovered && !compact ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>누르면 복사</Text> : null}
              <Icon name="Copy" size={16} color={theme.colors.foregroundMuted} />
            </View>
            <IconButton
              theme={theme}
              compact={compact}
              icon={value === null ? "Eye" : "EyeOff"}
              label={value === null ? `${secret.name} 값 보기` : `${secret.name} 값 가리기`}
              onPress={async () => {
                if (value !== null) return setValue(null);
                try {
                  setValue(await fetchValue());
                } catch (error) {
                  toast.error(`값을 읽지 못했습니다: ${errorText(error)}`);
                }
              }}
            />
            <IconButton theme={theme} compact={compact} icon="Pencil" label={`${secret.name} 편집`} onPress={onEdit} />
          </View>
        </SettingsRow>
      )}
    </Pressable>
  );
}

/** 카드 끝의 muted 추가 행(Paseo `<SettingsAddRow>` 모양). 행 사이 구분선은 SettingsCard 가 그린다. */
function AddRow({ theme, onPress }: { theme: PluginTheme; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="시크릿 추가"
      onPress={onPress}
      style={({ hovered, pressed }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE[2],
        paddingHorizontal: SPACE[4],
        // 스위치 행 높이 이상(design.md §7).
        paddingVertical: SPACE[4],
        backgroundColor: hovered || pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      <Icon name="Plus" size={16} color={theme.colors.foregroundMuted} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body }}>시크릿 추가</Text>
    </Pressable>
  );
}

/**
 * 섹션 머리. SDK SettingsSection 제목은 12px 고정이라, 사용자 요청(2026-11-30 「너무 작아」)으로 본문 크기 14px 로 직접 그린다.
 * 이름은 구조 라벨이라 medium, 프로젝트 경로는 muted 메타로 오른쪽에 둔다.
 */
/** 카드 안 행 내용의 rail: 카드 padding 16 + 테두리 1. 머리와 아래 문단을 이 선에 맞춘다(design.md §8). */
const CARD_RAIL = SPACE[4] + 1;

function SectionHeader({ theme, title, meta }: { theme: PluginTheme; title: string; meta?: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "baseline", gap: SPACE[2], marginBottom: SPACE[3], marginHorizontal: CARD_RAIL }}>
      <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: WEIGHT.medium }}>{title}</Text>
      {meta ? (
        <Text numberOfLines={1} style={{ flex: 1, textAlign: "right", color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
          {meta}
        </Text>
      ) : null}
    </View>
  );
}

interface Draft {
  id?: string;
  name: string;
  scope: string | null;
  description: string;
}

function Editor({ theme, compact, draft, projects, onClose }: { theme: PluginTheme; compact: boolean; draft: Draft; projects: string[]; onClose(): void }) {
  const save = useRpc(saveSecret);
  const remove = useRpc(removeSecret);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState(draft);
  const [value, setValue] = useState("");
  const [showValue, setShowValue] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const editing = Boolean(draft.id);
  const nameValid = SECRET_NAME.test(form.name);
  const changed = form.name !== draft.name || form.scope !== draft.scope || form.description !== draft.description || value.length > 0;
  const ready = nameValid && changed && (editing || value.length > 0);
  const done = async () => {
    await queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    onClose();
  };
  const saving = useMutation({
    mutationFn: () => save({ ...form, value: value || undefined }),
    onSuccess: done,
    onError: (error) => toast.error(`저장하지 못했습니다: ${errorText(error)}`),
  });
  const removing = useMutation({
    mutationFn: () => remove({ id: draft.id as string }),
    onSuccess: done,
    onError: (error) => toast.error(`지우지 못했습니다: ${errorText(error)}`),
  });
  const scopeOptions = [{ value: GLOBAL, label: "전역" }, ...projects.map((p) => ({ value: p, label: baseName(p) }))];
  const toggleSize = controlHeight(compact, "sm");
  return (
    <Modal title={editing ? "시크릿 편집" : "시크릿 추가"} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <View style={{ gap: SPACE[1.5] }}>
          <FieldLabel theme={theme} text="이름" hint="명령에서 $이름 으로 참조하는 환경변수 이름" />
          <FieldInput
            theme={theme}
            compact={compact}
            value={form.name}
            placeholder="STAGING_ADMIN_PASSWORD"
            autoCapitalize="characters"
            autoCorrect={false}
            accessibilityLabel="이름"
            onChangeText={(name) => setForm({ ...form, name: name.trim() })}
          />
          {form.name && !nameValid ? (
            <Text style={{ color: theme.colors.statusDanger, fontSize: font(theme).meta }}>영문·숫자·_ 만 쓰고 숫자로 시작할 수 없습니다</Text>
          ) : null}
        </View>
        <SettingsCard>
          <SettingsSelect
            label="범위"
            hint="프로젝트 값이 같은 이름의 전역 값을 덮습니다"
            value={form.scope ?? GLOBAL}
            options={scopeOptions}
            onValueChange={(scope) => setForm({ ...form, scope: scope === GLOBAL ? null : scope })}
          />
        </SettingsCard>
        <View style={{ gap: SPACE[1.5] }}>
          <FieldLabel theme={theme} text="설명" hint="에이전트가 보고 고르는 단서입니다. 값은 쓰지 마세요." />
          <FieldInput
            theme={theme}
            compact={compact}
            value={form.description}
            placeholder="스테이징 관리자 계정 비밀번호"
            accessibilityLabel="설명"
            onChangeText={(description) => setForm({ ...form, description })}
          />
        </View>
        <View style={{ gap: SPACE[1.5] }}>
          <FieldLabel theme={theme} text="값" hint={editing ? "비워 두면 기존 값을 유지합니다" : "여러 줄 값은 보이게 한 뒤 입력합니다"} />
          <View>
            <FieldInput
              theme={theme}
              compact={compact}
              value={value}
              secureTextEntry={!showValue}
              multiline={showValue}
              insetRight={toggleSize}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="값"
              onChangeText={setValue}
            />
            {/* 입력칸 안 오른쪽 끝에 겹쳐 둔다. 한 줄일 때는 세로 가운데, 여러 줄일 때는 위에 붙인다. */}
            <View style={{ position: "absolute", right: SPACE[1], top: showValue ? SPACE[1] : (controlHeight(compact) - toggleSize) / 2 }}>
              <IconButton theme={theme} compact={compact} icon={showValue ? "EyeOff" : "Eye"} label={showValue ? "값 가리기" : "값 보이기"} onPress={() => setShowValue(!showValue)} />
            </View>
          </View>
        </View>
        {confirmDelete ? (
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: SPACE[2], paddingTop: SPACE[2] }}>
            <Text style={{ flexGrow: 1, color: theme.colors.foreground, fontSize: font(theme).body }}>이 시크릿을 지울까요?</Text>
            <View style={{ flexDirection: "row", gap: SPACE[2], marginLeft: "auto" }}>
              <Button theme={theme} compact={compact} variant="ghost" label="취소" onPress={() => setConfirmDelete(false)} />
              <Button
                theme={theme}
                compact={compact}
                variant="destructive"
                icon="Trash2"
                label={removing.isPending ? "지우는 중..." : "지우기"}
                disabled={removing.isPending}
                onPress={() => removing.mutate()}
              />
            </View>
          </View>
        ) : (
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: SPACE[2], paddingTop: SPACE[2] }}>
            {editing ? <Button theme={theme} compact={compact} variant="outline" icon="Trash2" label="시크릿 삭제" onPress={() => setConfirmDelete(true)} /> : null}
            <View style={{ flexDirection: "row", gap: SPACE[2], marginLeft: "auto" }}>
              <Button theme={theme} compact={compact} variant="ghost" label="취소" onPress={onClose} />
              <Button
                theme={theme}
                compact={compact}
                variant="default"
                icon="Check"
                label={saving.isPending ? "저장 중..." : "저장"}
                disabled={!ready || saving.isPending}
                onPress={() => saving.mutate()}
              />
            </View>
          </View>
        )}
      </Modal.Content>
    </Modal>
  );
}

const about = (vaultDir: string, windows: boolean) =>
  `값은 ${shortPath(vaultDir)} 에 암호화해 두고, 키는 ${windows ? "이 Windows 사용자만 풀 수 있게 암호화해 같은 폴더의 vault.key" : "macOS Keychain"} 에 둡니다. 에이전트는 이름과 설명만 보고 secrets_run 으로 값을 환경변수에 넣어 명령을 실행하며, 출력에 섞인 값은 가려집니다.`;

/** 시크릿 관리: 전역·프로젝트별 카드에 시크릿을 나열하고, 값 보기·복사·편집을 한다. */
export function SecretsScreen({ theme, layout }: PluginScreenProps) {
  const list = useRpc(listSecrets);
  const query = useQuery({ queryKey: QUERY_KEY, queryFn: () => list({}) });
  const [draft, setDraft] = useState<Draft | null>(null);
  const compact = layout.compact;
  const secrets = query.data?.secrets ?? [];
  const projects = query.data?.projects ?? [];
  const groups = [null, ...projects]
    .map((scope) => ({ scope, items: secrets.filter((s) => s.scope === scope).sort((a, b) => a.name.localeCompare(b.name)) }))
    .filter((g) => g.scope === null || g.items.length > 0);

  if (!query.data) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: SPACE[6], backgroundColor: theme.colors.surface0 }}>
        {query.error ? (
          <Text style={{ color: theme.colors.statusDanger, fontSize: font(theme).body }}>시크릿을 읽지 못했습니다: {errorText(query.error)}</Text>
        ) : (
          <Loading />
        )}
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <ScrollView contentContainerStyle={{ padding: compact ? SPACE[3] : SPACE[6] }}>
        <View style={{ width: "100%", maxWidth: 720, alignSelf: "center" }}>
          {groups.map((group) => (
            <View key={group.scope ?? GLOBAL} style={{ marginBottom: SPACE[6] }}>
              <SectionHeader theme={theme} title={group.scope ? baseName(group.scope) : "전역"} meta={group.scope ? shortPath(group.scope) : undefined} />
              <SettingsCard>
                {group.items.map((secret) => (
                  <SecretRow
                    // 편집으로 값이 바뀌면 펼쳐 둔 옛 값이 남지 않게 행을 새로 그린다.
                    key={`${secret.id}:${secret.updatedAt}`}
                    theme={theme}
                    compact={compact}
                    secret={secret}
                    onEdit={() => setDraft({ id: secret.id, name: secret.name, scope: secret.scope, description: secret.description })}
                  />
                ))}
                <AddRow theme={theme} onPress={() => setDraft({ name: "", scope: group.scope, description: "" })} />
              </SettingsCard>
            </View>
          ))}
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, marginTop: SPACE[6], marginHorizontal: CARD_RAIL }}>{query.data ? about(query.data.vaultDir, query.data.windows) : null}</Text>
        </View>
      </ScrollView>
      {draft ? <Editor theme={theme} compact={compact} draft={draft} projects={projects} onClose={() => setDraft(null)} /> : null}
    </View>
  );
}
