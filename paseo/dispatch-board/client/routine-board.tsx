import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Markdown, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  clearAttention,
  controlSchedule,
  inspectSchedule,
  listSchedules,
  readTranscript,
  updateSchedule,
  type Schedule,
  type ScheduleRun,
} from "../shared/contracts";
import { useFileChanges } from "./data";
import { SectionsMenu, type MenuAnchor, type MenuSection } from "./card-menu";
import { Cell, CENTERED, DetailBlock, DetailHead, Facts, ListDetail, ListRow, Refresh, StateText, Toolbar, useSelection } from "./list-detail";
import { ago, Button, Empty, FieldInput, FieldLabel, font, Icon, RADIUS, RUNNING_ICON, Segmented, SPACE, toneColor, type Tone } from "./ui";
import { RunCalendar } from "./run-calendar";
import { contextMenuProps } from "./web";

type TriggerRect = { x: number; y: number; width: number; height: number; pointer?: boolean };
type Measurable = View & { measureInWindow(cb: (x: number, y: number, w: number, h: number) => void): void };

/*
 * 루틴 보드: 왼쪽은 루틴(Paseo 예약 작업) 목록, 오른쪽은 고른 루틴이 실행한 세션(보관 포함, 최근 순).
 * 실행을 누르면 살아 있는 세션은 열고, 보관된 세션은 보관을 풀지 않고 대화를 읽기 전용 창으로 본다.
 * Paseo 예약 작업은 오른쪽 단추로 지금 실행·멈춤·재개·편집·삭제를 한다(`paseo schedule`).
 */
const RUNS = 30;

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

/** `cron:0 4 * * * (Asia/Seoul)` 을 「매일 오전 4:00」·「매주 월 오전 2:00」처럼 읽는다. 모양이 다르면 원문. */
function cadenceText(cadence: string): string {
  const m = /^cron:(\d+) (\d+) \* \* (\*|\d)(?: \(.+\))?$/.exec(cadence.trim());
  if (!m) return cadence.replace(/^cron:/, "cron ");
  const minute = Number(m[1]);
  const hour = Number(m[2]);
  const time = `${hour < 12 ? "오전" : "오후"} ${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, "0")}`;
  return m[3] === "*" ? `매일 ${time}` : `매주 ${WEEKDAYS[Number(m[3]) % 7]} ${time}`;
}

function runState(run: ScheduleRun): { tone: Tone; icon: string; label: string } {
  if (run.archived) return { tone: "muted", icon: "Archive", label: "보관됨" };
  if (run.status === "running" || run.status === "initializing") return { tone: "running", icon: RUNNING_ICON, label: "실행 중" };
  if (run.status === "error") return { tone: "danger", icon: "CircleAlert", label: "에러" };
  if (run.result?.kind === "stuck") return { tone: "warning", icon: "TriangleAlert", label: "막힘" };
  if (run.requiresAttention) return { tone: "success", icon: "BellRing", label: "확인 필요" };
  if (run.status === "closed") return { tone: "muted", icon: "CircleOff", label: "종료" };
  return { tone: "muted", icon: "CirclePause", label: "대기" };
}

function when(iso: string) {
  return new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" });
}

/** 세션 대화를 읽기 전용으로 보여 준다. 보관된 세션도 보관을 풀지 않고 본다. */
export function TranscriptModal({
  theme,
  title,
  agentId,
  onOpenSession,
  onClose,
}: {
  theme: PluginTheme;
  title: string;
  agentId: string;
  onOpenSession(): void;
  onClose(): void;
}) {
  const read = useRpc(readTranscript);
  const query = useQuery({ queryKey: ["transcript", agentId], queryFn: () => read({ agentId }) });
  const messages = query.data?.messages ?? [];
  return (
    <Modal title={title} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        {query.isLoading ? (
          <Empty theme={theme} text="불러오는 중..." />
        ) : query.error ? (
          <Empty theme={theme} text={`대화를 못 읽었습니다: ${String(query.error)}`} />
        ) : messages.length === 0 ? (
          <Empty theme={theme} text="대화가 없습니다" />
        ) : (
          messages.map((m, i) =>
            m.role === "user" ? (
              <View key={i} style={{ alignSelf: "flex-end", maxWidth: "100%", padding: SPACE[3], borderRadius: 16, borderTopRightRadius: 4, backgroundColor: theme.colors.surface2 }}>
                <Text selectable numberOfLines={6} style={{ color: theme.colors.foreground, fontSize: font(theme).body, lineHeight: font(theme).body + 6 }}>
                  {m.text}
                </Text>
              </View>
            ) : (
              <View key={i}>
                <Markdown>{m.text}</Markdown>
              </View>
            ),
          )
        )}
        <View style={{ flexDirection: "row", justifyContent: "flex-end", paddingTop: SPACE[2] }}>
          <Button theme={theme} variant="outline" icon="ArrowUpRight" label="Paseo 에서 열기" onPress={onOpenSession} />
        </View>
      </Modal.Content>
    </Modal>
  );
}

/** 예약 작업 편집 창: 이름·cron·시간대·프롬프트. 모델·폴더 같은 실행 설정은 바꾸지 않는다. */
function ScheduleEditModal({ theme, compact, schedule, onSaved, onClose }: { theme: PluginTheme; compact: boolean; schedule: Schedule; onSaved(): void; onClose(): void }) {
  const inspect = useRpc(inspectSchedule);
  const update = useRpc(updateSchedule);
  const query = useQuery({ queryKey: ["schedule", schedule.id], queryFn: () => inspect({ id: schedule.id }), gcTime: 0 });
  const [form, setForm] = useState<{ name: string; cron: string; timezone: string; prompt: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (query.data && !form) setForm(query.data);
  }, [query.data, form]);
  const set = (key: "name" | "cron" | "timezone" | "prompt") => (value: string) => setForm((f) => (f ? { ...f, [key]: value } : f));
  const save = () => {
    if (!form || saving) return;
    if (!form.cron.trim() || !form.timezone.trim() || !form.prompt.trim()) return setError("cron·시간대·프롬프트는 비울 수 없습니다");
    setSaving(true);
    setError(null);
    update({ id: schedule.id, name: form.name.trim(), cron: form.cron.trim(), timezone: form.timezone.trim(), prompt: form.prompt })
      .then(() => (onSaved(), onClose()))
      .catch((e: unknown) => setError(`저장하지 못했습니다: ${String(e)}`))
      .finally(() => setSaving(false));
  };
  return (
    <Modal title={`${schedule.name} 편집`} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        {query.error ? (
          <Empty theme={theme} text={`예약 작업을 못 읽었습니다: ${String(query.error)}`} />
        ) : !form ? (
          <Empty theme={theme} text="불러오는 중..." />
        ) : (
          <>
            <View style={{ gap: SPACE[1.5] }}>
              <FieldLabel theme={theme} icon="Type" text="이름" />
              <FieldInput theme={theme} compact={compact} value={form.name} onChangeText={set("name")} accessibilityLabel="이름" />
            </View>
            <View style={{ flexDirection: "row", gap: SPACE[3] }}>
              <View style={{ flex: 1, gap: SPACE[1.5] }}>
                <FieldLabel theme={theme} icon="Clock" text="주기 (cron)" />
                <FieldInput theme={theme} compact={compact} value={form.cron} onChangeText={set("cron")} placeholder="0 4 * * *" accessibilityLabel="주기 cron" />
              </View>
              <View style={{ flex: 1, gap: SPACE[1.5] }}>
                <FieldLabel theme={theme} icon="Globe" text="시간대" />
                <FieldInput theme={theme} compact={compact} value={form.timezone} onChangeText={set("timezone")} placeholder="Asia/Seoul" accessibilityLabel="시간대" />
              </View>
            </View>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
              {form.cron.trim() ? cadenceText(`cron:${form.cron.trim()}`) : "분 시 일 월 요일 순서입니다"}
            </Text>
            <View style={{ gap: SPACE[1.5] }}>
              <FieldLabel theme={theme} icon="AlignLeft" text="프롬프트" />
              <FieldInput theme={theme} compact={compact} value={form.prompt} onChangeText={set("prompt")} multiline accessibilityLabel="프롬프트" />
            </View>
          </>
        )}
        {error ? <Text style={{ color: toneColor(theme, "danger"), fontSize: font(theme).meta }}>{error}</Text> : null}
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: SPACE[2], paddingTop: SPACE[2] }}>
          <Button theme={theme} compact={compact} variant="ghost" label="취소" onPress={onClose} />
          <Button theme={theme} compact={compact} variant="default" icon={saving ? RUNNING_ICON : "Check"} label="저장" onPress={save} />
        </View>
      </Modal.Content>
    </Modal>
  );
}

/** 목록 줄의 상태. 마지막 실행에 손볼 것(에러·확인 필요)이나 도는 것이 있으면 그것을, 아니면 켜짐·멈춤을 말한다. */
function routineState(schedule: Schedule): { tone: Tone; icon: string; label: string; rank: number } {
  const last = schedule.runs[0];
  const state = last ? runState(last) : null;
  if (state?.tone === "danger" || state?.tone === "warning") return { ...state, rank: 0 };
  if (state?.icon === "BellRing") return { ...state, rank: 1 };
  if (state?.tone === "running") return { ...state, rank: 2 };
  if (schedule.status === "active") return { tone: "success", icon: "CircleCheck", label: "켜짐", rank: 3 };
  return { tone: "muted", icon: "CirclePause", label: schedule.status === "paused" ? "멈춤" : schedule.status === "completed" ? "끝남" : schedule.status, rank: 4 };
}

const nextText = (schedule: Schedule) => (schedule.nextRunAt ? when(schedule.nextRunAt) : "없음");

/** 실행 한 줄. 줄을 누르면 세션이나 대화, 끝의 ⋯(또는 우클릭)은 메뉴. */
function RunRow({ theme, run, compact, onPress, onMenu }: { theme: PluginTheme; run: ScheduleRun; compact: boolean; onPress(): void; onMenu(rect: TriggerRect): void }) {
  const state = runState(run);
  const menuRef = useRef<View>(null);
  return (
    <View {...contextMenuProps((p) => onMenu({ ...p, width: 0, height: 0, pointer: true }))} style={{ flexDirection: "row", alignItems: "center" }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <ListRow
          theme={theme}
          selected={false}
          label={`${when(run.createdAt)} 실행, ${state.label}${run.result?.line ? `, ${run.result.line}` : ""}. ${run.archived ? "누르면 대화 보기" : "누르면 세션으로 이동"}`}
          onPress={onPress}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>
              {when(run.createdAt)}
            </Text>
            {run.result?.line ? (
              <Text numberOfLines={compact ? 3 : 2} style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, lineHeight: font(theme).meta + 6 }}>
                {run.result.line}
              </Text>
            ) : null}
          </View>
          <Cell theme={theme} width={64} muted text={ago(run.createdAt)} />
          <StateText theme={theme} width={82} tone={state.tone} icon={state.icon} label={state.label} />
        </ListRow>
      </View>
      <Pressable
        ref={menuRef}
        accessibilityRole="button"
        accessibilityLabel={`${when(run.createdAt)} 실행 메뉴`}
        onPress={() => {
          const view = menuRef.current as Measurable | null;
          if (view?.measureInWindow) view.measureInWindow((x, y, width, height) => onMenu({ x, y, width, height }));
        }}
        style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
          width: compact ? 44 : 36,
          height: compact ? 44 : 36,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: RADIUS.lg,
          backgroundColor: hovered ? theme.colors.surface2 : "transparent",
        })}
      >
        <Icon name="Ellipsis" size={16} color={theme.colors.foregroundMuted} />
      </Pressable>
    </View>
  );
}

const ROUTINES_KEY = ["routines"];

export function RoutineBoard({ theme, layout, navigation }: PluginScreenProps) {
  const list = useRpc(listSchedules);
  // 루틴 세션이 바뀌거나(sessions) 예약 작업 정의가 바뀌면(routines) 서버 푸시로 다시 읽는다.
  useFileChanges("sessions", ROUTINES_KEY);
  useFileChanges("routines", ROUTINES_KEY);
  const query = useQuery({ queryKey: ROUTINES_KEY, queryFn: () => list({ runs: RUNS }) });
  const compact = layout.compact;
  // 손볼 루틴, 도는 루틴, 켜진 루틴(다음 실행이 가까운 것부터), 멈춘 루틴 순.
  const routines = useMemo(
    () => [...(query.data?.schedules ?? [])].sort((a, b) => routineState(a).rank - routineState(b).rank || (a.nextRunAt ?? "9").localeCompare(b.nextRunAt ?? "9")),
    [query.data],
  );
  const [view, setView] = useState<"board" | "calendar">("board");
  const [showing, setShowing] = useState(false);
  const [picked, setPicked] = useSelection(routines[0]?.id ?? null, (id) => routines.some((r) => r.id === id));
  const routine = routines.find((r) => r.id === picked);
  const [reading, setReading] = useState<{ agentId: string; title: string } | null>(null);
  const read = (schedule: Schedule, run: ScheduleRun) => setReading({ agentId: run.id, title: `${schedule.name} 실행 · ${when(run.createdAt)}` });
  const open = (schedule: Schedule, run: ScheduleRun) => {
    if (run.archived) read(schedule, run);
    else navigation?.openAgent({ agentId: run.id });
  };

  // 실행 줄 ⋯·우클릭 메뉴. 화면 루트 기준 좌표로 팝오버를 띄운다(작업 보드 카드 메뉴와 같은 방식).
  const rootRef = useRef<View>(null);
  const [menu, setMenu] = useState<{ schedule: Schedule; run: ScheduleRun; anchor: MenuAnchor | null } | null>(null);
  /** 「삭제」를 한 번 누른 루틴 id. 그 자리에서 한 번 더 확인한다. */
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const openMenu = (schedule: Schedule, run: ScheduleRun, rect: TriggerRect) => {
    const root = rootRef.current as Measurable | null;
    if (!root) return setMenu({ schedule, run, anchor: null });
    root.measureInWindow((x, y, width, height) =>
      setMenu({ schedule, run, anchor: { x: rect.x + rect.width - x, y: rect.y + rect.height - y, top: rect.y - y, left: rect.pointer ? rect.x - x : undefined, width, height } }),
    );
  };
  const clear = useRpc(clearAttention);
  const control = useRpc(controlSchedule);
  const [editing, setEditing] = useState<Schedule | null>(null);
  const toast = useToast();
  const runControl = (schedule: Schedule, action: "pause" | "resume" | "run-once" | "delete", done: string) => {
    setConfirmDelete(null);
    control({ id: schedule.id, action })
      .then(() => (toast.show(`${schedule.name}: ${done}`), query.refetch()))
      .catch((e: unknown) => toast.error(`${schedule.name}: 실패했습니다 (${String(e)})`));
  };
  const menuSections = (schedule: Schedule, run: ScheduleRun): MenuSection[] => {
    const close = () => setMenu(null);
    const items = [
      { key: "open", icon: "MessageSquare", label: "세션으로 이동", onPress: () => (close(), navigation?.openAgent({ agentId: run.id })) },
      { key: "read-transcript", icon: "ScrollText", label: "대화 보기", onPress: () => (close(), read(schedule, run)) },
    ];
    if (run.requiresAttention && !run.archived) {
      items.push({
        key: "mark-read",
        icon: "CheckCheck",
        label: "읽음으로 표시",
        onPress: () => {
          close();
          void clear({ agentId: run.id })
            .then(() => query.refetch())
            .catch((e: unknown) => toast.error(`${schedule.name}: 읽음 표시에 실패했습니다 (${String(e)})`));
        },
      });
    }
    return [{ title: "세션", items }];
  };
  const tools = (
    <>
      <Segmented<"board" | "calendar">
        theme={theme}
        compact={compact}
        value={view}
        options={[
          { value: "board", label: "목록", icon: "List" },
          { value: "calendar", label: "달력", icon: "CalendarDays" },
        ]}
        onChange={(v) => (setView(v), setShowing(false))}
      />
      <View style={{ flex: 1 }} />
      {view === "board" ? <Refresh theme={theme} compact={compact} busy={query.isFetching} onPress={() => void query.refetch()} /> : null}
    </>
  );

  const detail = (schedule: Schedule) => {
    const state = routineState(schedule);
    const paused = schedule.status === "paused";
    const act = (icon: string, label: string, onPress: () => void, variant: "secondary" | "outline" | "ghost" = "outline", danger = false) => (
      <Button key={label} theme={theme} compact={compact} variant={variant} danger={danger} icon={icon} label={label} onPress={onPress} />
    );
    return (
      <>
        <DetailHead theme={theme} eyebrow={<StateText flush theme={theme} tone={state.tone} icon={state.icon} label={state.label} />} title={schedule.name} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE[2] }}>
          {confirmDelete === schedule.id ? (
            <>
              <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>이 예약 작업을 지울까요?</Text>
              {act("Trash2", "지우기", () => runControl(schedule, "delete", "삭제했습니다"), "outline", true)}
              {act("X", "취소", () => setConfirmDelete(null), "ghost")}
            </>
          ) : (
            <>
              {act("Play", "지금 실행", () => runControl(schedule, "run-once", "실행을 시작했습니다"), "secondary")}
              {paused
                ? act("CirclePlay", "재개", () => runControl(schedule, "resume", "재개했습니다"))
                : act("CirclePause", "멈춤", () => runControl(schedule, "pause", "멈췄습니다"))}
              {act("Pencil", "편집", () => setEditing(schedule))}
              {act("Trash2", "삭제", () => setConfirmDelete(schedule.id), "ghost")}
            </>
          )}
        </View>
        <Facts
          theme={theme}
          rows={[
            ["주기", cadenceText(schedule.cadence)],
            ["다음 실행", nextText(schedule)],
          ]}
        />
        <DetailBlock theme={theme} title={`실행 기록 ${schedule.runs.length}`}>
          {schedule.runs.length ? (
            // 줄 안쪽 여백만큼 당겨 글자를 위 내용과 맞춘다.
            <View style={{ marginHorizontal: -SPACE[3] }}>
              {schedule.runs.map((run) => (
                <RunRow key={run.id} theme={theme} run={run} compact={compact} onPress={() => open(schedule, run)} onMenu={(rect) => openMenu(schedule, run, rect)} />
              ))}
            </View>
          ) : (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body }}>아직 실행한 세션이 없습니다</Text>
          )}
        </DetailBlock>
      </>
    );
  };

  return (
    <View ref={rootRef} style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      {view === "calendar" ? (
        <View style={CENTERED}>
          <Toolbar compact={compact}>{tools}</Toolbar>
          <View style={{ flex: 1, paddingHorizontal: compact ? SPACE[3] : SPACE[6] }}>
            <RunCalendar theme={theme} navigation={navigation} />
          </View>
        </View>
      ) : (
        <ListDetail
          theme={theme}
          compact={compact}
          toolbar={() => tools}
          list={(tight) =>
            query.isLoading ? (
              <Empty theme={theme} text="불러오는 중..." />
            ) : query.error ? (
              <Empty theme={theme} text={`루틴을 못 읽었습니다: ${String(query.error)}`} />
            ) : routines.length === 0 ? (
              <Empty theme={theme} text="등록한 루틴이 없습니다" />
            ) : (
              routines.map((r) => {
                const state = routineState(r);
                const last = r.runs[0];
                return (
                  <ListRow key={r.id} theme={theme} selected={r.id === picked} label={`${r.name}, ${state.label}`} onPress={() => (setPicked(r.id), setShowing(true))}>
                    <StateText theme={theme} width={82} tone={state.tone} icon={state.icon} label={state.label} />
                    <Cell theme={theme} strong lines={tight ? 2 : 1} text={r.name} />
                    {tight ? null : <Cell theme={theme} width={150} muted text={cadenceText(r.cadence)} />}
                    <Cell theme={theme} width={tight ? 64 : 110} muted text={last ? `${tight ? "" : "마지막 "}${ago(last.createdAt)}` : "실행 없음"} />
                  </ListRow>
                );
              })
            )
          }
          detail={routine ? detail(routine) : null}
          detailKey={picked}
          open={showing}
          onBack={() => setShowing(false)}
        />
      )}
      {menu ? (
        <SectionsMenu
          theme={theme}
          compact={compact}
          anchor={menu.anchor}
          title={`${menu.schedule.name} · ${when(menu.run.createdAt)}`}
          sections={menuSections(menu.schedule, menu.run)}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {editing ? (
        <ScheduleEditModal theme={theme} compact={layout.compact} schedule={editing} onSaved={() => void query.refetch()} onClose={() => setEditing(null)} />
      ) : null}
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
    </View>
  );
}
