import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { getUsageReset, scheduleCardStart, scheduleResume, startSettings, type BoardCard, type ScheduledStart } from "../shared/contracts";
import { KEEP_GOING_MAX_MS, setKeepGoingRpc } from "../shared/keep-going";
import { putBoard } from "./data";
import type { MenuItem } from "./card-menu";
import { chosenProject, projectValue, startProjects, useUserProjects } from "./projects";
import { cardPrNumber } from "./start-session";
import { Button, FieldLabel, font, IconText, RADIUS, RUNNING_ICON, SPACE, WEIGHT } from "./ui";

const DAY_NAMES = ["일", "월", "화", "수", "목", "금", "토"];
/** 서버는 03~08시에 시작하지 않고 08시 뒤 점검에서 시작한다(server/sessions.ts startDueCards). 고를 수 있는 시만 둔다. */
const HOURS = [0, 1, 2, ...Array.from({ length: 16 }, (_, i) => i + 8)];
const MINUTES = [0, 10, 20, 30, 40, 50];
/** 초기화 시각보다 이만큼 늦게 시작한다(시계 차이로 아직 한도에 걸리지 않게, 자동 이어하기와 같다). */
const RESET_GRACE_MS = 60_000;
const CUSTOM = "custom";

function isWeekend(date: Date) {
  return date.getDay() === 0 || date.getDay() === 6;
}

function sameDay(a: Date, b: Date) {
  return a.toDateString() === b.toDateString();
}

function inQuietHours(iso: string) {
  const hour = new Date(iso).getHours();
  return hour >= 3 && hour < 8;
}

/** 다음에 오는 평일 hour:00(로컬). 오늘이 평일이고 아직 그 시각 전이면 오늘. */
function nextWeekday(hour: number, now = new Date()) {
  const at = new Date(now);
  at.setHours(hour, 0, 0, 0);
  while (at.getTime() <= now.getTime() || isWeekend(at)) at.setDate(at.getDate() + 1);
  return at.toISOString();
}

/** 「오늘 09:00」·「내일 13:00」·「11/30(월) 09:00」. */
export function formatAt(iso: string, now = new Date()) {
  const at = new Date(iso);
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (sameDay(at, now)) return `오늘 ${time}`;
  if (sameDay(at, tomorrow)) return `내일 ${time}`;
  return `${at.getMonth() + 1}/${at.getDate()}(${DAY_NAMES[at.getDay()]}) ${time}`;
}

export function scheduleLabel(at: string) {
  return `${formatAt(at)} 자동 시작`;
}

/** 시각 후보: 평일 아침 9시, 평일 오후 1시, (5시간 사용량 창이 열려 있으면) 그 초기화 1분 뒤. */
function usePresets() {
  const read = useRpc(getUsageReset);
  const reset = useQuery({ queryKey: ["usage-reset"], queryFn: () => read({}), staleTime: 60_000 }).data?.resetsAt ?? null;
  const presets = [
    { key: "weekday-9", label: "평일 아침 9시", at: nextWeekday(9) },
    { key: "weekday-13", label: "평일 오후 1시", at: nextWeekday(13) },
  ];
  if (reset) presets.push({ key: "usage-reset", label: "사용량 초기화 이후", at: new Date(Date.parse(reset) + RESET_GRACE_MS).toISOString() });
  return presets;
}

/** 지금부터 그 시각까지의 길이. 자정 무렵 하루를 잘못 고른 것이 바로 보이게 한다. */
function lengthOf(at: string) {
  const minutes = Math.round((Date.parse(at) - Date.now()) / 60_000);
  const hours = Math.floor(minutes / 60);
  return [hours ? `${hours}시간` : "", minutes % 60 || !hours ? `${minutes % 60}분` : ""].filter(Boolean).join(" ");
}

/** 정한 시각까지 계속의 후보: 세 시간 뒤(정각), 오늘 오후 6시, 다음에 오는 아침 8시. 한 시간도 안 남은 것은 뺀다. */
function keepPresets(now = new Date()) {
  const at = (days: number, hour: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).toISOString();
  return [
    { key: "keep-3h", label: "세 시간쯤", at: at(0, now.getHours() + 3 + (now.getMinutes() >= 30 ? 1 : 0)) },
    { key: "keep-18", label: "오늘 오후 6시", at: at(0, 18) },
    now.getHours() < 7 ? { key: "keep-8", label: "오늘 아침 8시", at: at(0, 8) } : { key: "keep-8", label: "내일 아침 8시", at: at(1, 8) },
  ].filter((p) => Date.parse(p.at) - now.getTime() >= 3_600_000);
}

/** 예약한 시각이 어느 후보인지. 후보와 다르면 「직접 고르기」, 예약이 없으면 null. */
function matchPreset(presets: readonly { key: string; at: string }[], at: string | null) {
  if (!at) return null;
  return presets.find((p) => p.at === at)?.key ?? CUSTOM;
}

/** 예약·취소하고 보드를 갱신한다. notify 면 결과를 토스트로 알린다(내용 칸은 예약 줄 문구로 보여 주므로 끈다). 실패는 늘 알린다. */
export function useSchedule(notify = true) {
  const schedule = useRpc(scheduleCardStart);
  const client = useQueryClient();
  const toast = useToast();
  return (cardId: string, start: ScheduledStart | null) =>
    schedule({ cardId, start })
      .then((board) => {
        putBoard(client, board);
        if (notify) toast.show(start ? `${formatAt(start.at)} 에 자동으로 시작합니다` : "자동 시작 예약을 취소했습니다");
      })
      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)));
}

/**
 * 카드 ⋯ 메뉴의 「자동 시작」 묶음(세션 없는 카드만). 후보를 누르면 바로 예약하고, 예약된 후보에는 체크를 붙인다.
 * 새 예약의 프로젝트는 카드의 프로젝트, 없으면 이 기기에서 마지막에 고른 프로젝트다. 격리 방식은 마지막 선택, 기준은 기본 브랜치.
 * 이미 예약했으면 그 예약의 설정은 두고 시각만 바꾼다. 그 밖의 날짜·시간이나 옵션은 내용 칸의 「새 세션」 탭에서 고른다.
 */
export function useScheduleItems(card: BoardCard, close: () => void, openEditor: () => void): MenuItem[] {
  const settings = useSettings(startSettings);
  const projects = startProjects(useUserProjects().data);
  const save = useSchedule();
  const presets = usePresets();
  if (card.sessionId) return [];
  const pick = (start: ScheduledStart | null) => {
    close();
    void save(card.id, start);
  };
  const scheduled = card.scheduledStart ?? null;
  const matched = matchPreset(presets, scheduled?.at ?? null);
  const saved = settings.status === "ready" ? settings.values : null;
  const project = projects.find((p) => p.id === chosenProject(card)) ?? projects.find((p) => p.main === saved?.projectPath) ?? null;
  const pr = cardPrNumber(card, project);
  const base = scheduled ?? (project ? { cwd: project.main, isolation: saved?.isolation ?? "worktree", project: projectValue(project), ...(pr ? { isolation: "worktree" as const, base: { kind: "pr" as const, number: pr } } : null) } : null);
  const items: MenuItem[] = [];
  if (base && card.title.trim()) {
    for (const p of presets) {
      items.push({
        key: `schedule-${p.key}`,
        icon: p.key === matched ? "Check" : "AlarmClock",
        label: `${p.label} · ${formatAt(p.at)}`,
        onPress: p.key === matched ? close : () => pick({ ...base, at: p.at }),
      });
    }
  }
  items.push(
    matched === CUSTOM && scheduled
      ? { key: "schedule-edit", icon: "Check", label: `직접 고른 시각 · ${formatAt(scheduled.at)}`, onPress: openEditor }
      : { key: "schedule-edit", icon: "CalendarDays", label: "날짜·시간 직접 고르기", onPress: openEditor },
  );
  if (scheduled) items.push({ key: "schedule-cancel", icon: "AlarmClockOff", label: "예약 취소", onPress: () => pick(null) });
  return items;
}

/** 후보 하나. 고르면 진한 테두리와 체크가 붙는다(강조색은 「새 세션 시작」·스위치에만 둔다). */
function Choice({ theme, label, selected, onPress }: { theme: PluginTheme; label: string; selected: boolean; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      aria-checked={selected}
      onPress={onPress}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE[1.5],
        height: 32,
        paddingHorizontal: SPACE[3],
        borderRadius: RADIUS.full,
        borderWidth: 1,
        borderColor: selected ? theme.colors.foreground : theme.colors.border,
        backgroundColor: selected || hovered ? theme.colors.surface2 : "transparent",
      })}
    >
      {selected ? <Icon name="Check" size={14} color={theme.colors.foreground} /> : null}
      <Text style={{ color: theme.colors.foreground, fontSize: font(theme).meta, fontWeight: selected ? WEIGHT.medium : WEIGHT.normal }}>{label}</Text>
    </Pressable>
  );
}

const CELL = 30;
/** 달력 요일 줄·시분 목록 제목 줄 높이. 목록이 날짜 격자와 위아래 끝을 맞춘다. */
const HEAD = 18;

/** 달력 날짜 칸. */
function DayCell({ theme, day, selected, disabled, today, onPress }: { theme: PluginTheme; day: Date; selected: boolean; disabled: boolean; today: boolean; onPress(): void }) {
  const color = disabled ? theme.colors.border : theme.colors.foreground;
  return (
    <View style={{ width: "14.2857%", padding: 1 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="날짜 고르기"
        accessibilityState={{ selected, disabled }}
        disabled={disabled}
        onPress={onPress}
        style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
          height: CELL - 2,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: RADIUS.md,
          borderWidth: 1,
          // 고른 칸은 후보와 같은 진한 테두리로 표시한다(강조색은 스위치에만).
          borderColor: selected ? theme.colors.foreground : "transparent",
          backgroundColor: selected || (hovered && !disabled) ? theme.colors.surface2 : "transparent",
        })}
      >
        {/* 오늘은 테두리 대신 굵은 글씨와 밑줄로 표시해 고른 날(테두리)과 헷갈리지 않게 한다. */}
        <Text style={{ color, fontSize: font(theme).meta, fontWeight: selected || today ? WEIGHT.medium : WEIGHT.normal, textDecorationLine: today ? "underline" : "none" }}>
          {day.getDate()}
        </Text>
      </Pressable>
    </View>
  );
}

/** 한 달 달력. 지난 날은 고를 수 없다. */
function Calendar({ theme, selected, onPick }: { theme: PluginTheme; selected: Date; onPick(day: Date): void }) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const [month, setMonth] = useState(new Date(selected.getFullYear(), selected.getMonth(), 1));
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells: (Date | null)[] = [
    ...Array.from({ length: month.getDay() }, () => null),
    ...Array.from({ length: days }, (_, i) => new Date(month.getFullYear(), month.getMonth(), i + 1)),
  ];
  // 달마다 높이가 바뀌지 않고 옆 시·분 목록과 아래 끝이 맞게 늘 6줄로 채운다.
  while (cells.length < 6 * 7) cells.push(null);
  const canGoBack = month > new Date(today.getFullYear(), today.getMonth(), 1);
  const arrow = (icon: string, label: string, enabled: boolean, delta: number) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={!enabled}
      onPress={() => setMonth(new Date(month.getFullYear(), month.getMonth() + delta, 1))}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
        padding: SPACE[1],
        borderRadius: RADIUS.md,
        opacity: enabled ? 1 : 0.3,
        backgroundColor: hovered && enabled ? theme.colors.surface2 : "transparent",
      })}
    >
      <Icon name={icon} size={16} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
  return (
    <View style={{ width: 7 * CELL + 14, gap: SPACE[1] }}>
      <View style={{ flexDirection: "row", alignItems: "center", height: 28 }}>
        {arrow("ChevronLeft", "이전 달", canGoBack, -1)}
        <Text style={{ flex: 1, textAlign: "center", color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: WEIGHT.medium }}>
          {month.getFullYear()}년 {month.getMonth() + 1}월
        </Text>
        {arrow("ChevronRight", "다음 달", true, 1)}
      </View>
      <View style={{ flexDirection: "row", height: HEAD }}>
        {DAY_NAMES.map((name) => (
          <Text key={name} style={{ width: "14.2857%", lineHeight: HEAD, textAlign: "center", color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
            {name}
          </Text>
        ))}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
        {cells.map((day, i) =>
          day ? (
            <DayCell
              key={i}
              theme={theme}
              day={day}
              selected={sameDay(day, selected)}
              disabled={day < today}
              today={sameDay(day, today)}
              onPress={() => onPick(day)}
            />
          ) : (
            <View key={i} style={{ width: "14.2857%" }} />
          ),
        )}
      </View>
    </View>
  );
}

/** 시 또는 분 세로 목록. 고른 값이 보이게 처음에 그 자리로 스크롤한다. */
function TimeColumn({ theme, title, values, selected, onPick }: { theme: PluginTheme; title: string; values: readonly number[]; selected: number; onPick(value: number): void }) {
  const ref = useRef<{ scrollTo(options: { y: number; animated?: boolean }): void } | null>(null);
  useEffect(() => {
    const index = values.indexOf(selected);
    if (index > 2) ref.current?.scrollTo({ y: (index - 2) * CELL, animated: false });
  }, []);
  return (
    <View style={{ width: 48, gap: SPACE[1] }}>
      {/* 달력 달 이름 줄(28) 자리를 비우고, 제목은 요일 줄과 같은 줄에 둔다. */}
      <View style={{ height: 28 }} />
      <Text style={{ height: HEAD, lineHeight: HEAD, textAlign: "center", color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{title}</Text>
      <View style={{ height: 6 * CELL, borderRadius: RADIUS.md, borderWidth: 1, borderColor: theme.colors.border, overflow: "hidden" }}>
        <ScrollView ref={ref as never}>
          {values.map((value) => {
            const on = value === selected;
            return (
              <Pressable
                key={value}
                accessibilityRole="radio"
                accessibilityState={{ selected: on }}
                aria-checked={on}
                accessibilityLabel={`${value}${title}`}
                onPress={() => onPick(value)}
                style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
                  height: CELL - 2,
                  margin: 1,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: RADIUS.md,
                  borderWidth: 1,
                  borderColor: on ? theme.colors.foreground : "transparent",
                  backgroundColor: on || hovered ? theme.colors.surface2 : "transparent",
                })}
              >
                <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: on ? WEIGHT.medium : WEIGHT.normal }}>
                  {String(value).padStart(2, "0")}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
    </View>
  );
}

/** 날짜(달력)와 시·분(세로 목록). 03~07시는 서버가 시작하지 않으므로 목록에 없다. */
function DateTimePicker({ theme, value, onChange }: { theme: PluginTheme; value: Date; onChange(at: Date): void }) {
  const set = (day: Date, hour: number, minute: number) => onChange(new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute));
  return (
    <View style={{ alignSelf: "flex-start", gap: SPACE[2], padding: SPACE[3], borderRadius: RADIUS.lg, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
      {/* 작성창 팝오버(가로 약 400)에도 한 줄로 들어가게 폭을 줄인다: 달력 224 + 12 + 목록 48·8·48. */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE[3] }}>
        <Calendar theme={theme} selected={value} onPick={(day) => set(day, value.getHours(), value.getMinutes())} />
        <View style={{ flexDirection: "row", gap: SPACE[2] }}>
          <TimeColumn theme={theme} title="시" values={HOURS} selected={value.getHours()} onPick={(h) => set(value, h, value.getMinutes())} />
          <TimeColumn theme={theme} title="분" values={MINUTES} selected={value.getMinutes()} onPick={(m) => set(value, value.getHours(), m)} />
        </View>
      </View>
    </View>
  );
}

/** 켜고 끄는 줄. 이름과 스위치 어디를 눌러도 바뀐다. 플러그인 UI 에 모달용 스위치가 없어 직접 그린다. */
function SwitchRow({ theme, icon, value, disabled, label, onChange }: { theme: PluginTheme; icon: string; value: boolean; disabled: boolean; label: string; onChange(value: boolean): void }) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      aria-checked={value}
      disabled={disabled}
      onPress={() => onChange(!value)}
      style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 32 }}
    >
      <FieldLabel theme={theme} icon={icon} text={label} />
      <View
        style={{
          width: 36,
          height: 20,
          padding: 2,
          borderRadius: RADIUS.full,
          justifyContent: "center",
          backgroundColor: value ? theme.colors.accent : theme.colors.surface2,
          opacity: disabled ? 0.4 : 1,
        }}
      >
        <View
          style={{
            width: 16,
            height: 16,
            borderRadius: RADIUS.full,
            alignSelf: value ? "flex-end" : "flex-start",
            backgroundColor: value ? theme.colors.accentForeground : theme.colors.foregroundMuted,
          }}
        />
      </View>
    </Pressable>
  );
}

/** 시각 고르기 상태: 후보 하나 또는 직접 고른 날짜·시간. currentAt 이 바뀌면(다른 곳에서 예약·취소) 그 예약에 맞춘다. */
function useTimeChoice(currentAt: string | null, keep = false) {
  const resumePresets = usePresets();
  // 열어 둔 동안 후보 시각이 바뀌지 않게 한 번만 정한다.
  const [fixed] = useState(keepPresets);
  const presets = keep ? fixed : resumePresets;
  const matched = matchPreset(presets, currentAt);
  const [choice, setChoice] = useState<string>(matched ?? presets[0].key);
  const [custom, setCustom] = useState(() => new Date(matched === CUSTOM && currentAt ? currentAt : keep ? presets[0].at : nextWeekday(9)));
  // 사용량 초기화 시각을 늦게 읽어 후보가 바뀌어도 지금 예약에 맞춘다.
  useEffect(() => {
    if (matched) setChoice(matched);
  }, [currentAt, matched]);
  const atOf = (key: string, date = custom) => (key === CUSTOM ? date.toISOString() : (presets.find((p) => p.key === key)?.at ?? null));
  const chosen = atOf(choice);
  const past = chosen !== null && Date.parse(chosen) <= Date.now();
  return { presets, choice, setChoice, custom, setCustom, atOf, chosen, past };
}
type TimeChoice = ReturnType<typeof useTimeChoice>;

/** 「…에 {verb}」 문구. 03~08시면 08시에 한다고 덧붙인다. */
function whenText(at: string, verb: string) {
  return `${formatAt(at)} 에 ${verb}${inQuietHours(at) ? "(03~08시는 08시에)" : ""}`;
}

/** 후보 줄과 (직접 고르기면) 달력·시·분. 고를 때마다 그 시각을 onChange 로 알린다. */
function TimeChoiceFields({ theme, state, onChange }: { theme: PluginTheme; state: TimeChoice; onChange?(at: string | null): void }) {
  return (
    <>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE[2] }}>
        {state.presets.map((p) => (
          <Choice
            key={p.key}
            theme={theme}
            label={p.label}
            selected={state.choice === p.key}
            onPress={() => {
              state.setChoice(p.key);
              onChange?.(p.at);
            }}
          />
        ))}
        <Choice
          theme={theme}
          label="직접 고르기"
          selected={state.choice === CUSTOM}
          onPress={() => {
            state.setChoice(CUSTOM);
            onChange?.(state.atOf(CUSTOM));
          }}
        />
      </View>
      {state.choice === CUSTOM ? (
        <DateTimePicker
          theme={theme}
          value={state.custom}
          onChange={(date) => {
            state.setCustom(date);
            onChange?.(state.atOf(CUSTOM, date));
          }}
        />
      ) : null}
    </>
  );
}

/**
 * 내용 칸 「새 세션」 탭의 자동 시작 예약 섹션. 토글이 곧 예약 여부다.
 * 켜면 고른 후보(처음엔 평일 아침 9시)로 바로 예약하고, 후보나 직접 고른 날짜·시간을 바꾸면 바로 다시 예약한다. 끄면 취소하고 나머지를 숨긴다.
 */
export function ScheduleRow({
  theme,
  scheduledAt,
  error,
  disabled,
  onSchedule,
}: {
  theme: PluginTheme;
  scheduledAt: string | null;
  /** 지난 예약 시작이 실패한 이유. */
  error: string | null;
  /** 프로젝트·제목이 없어 예약할 수 없을 때. */
  disabled: boolean;
  /** at 이 null 이면 예약 취소. */
  onSchedule(at: string | null): void;
}) {
  const state = useTimeChoice(scheduledAt);
  const [on, setOn] = useState(Boolean(scheduledAt));
  // 메뉴에서 예약·취소하면 토글도 맞춘다.
  useEffect(() => setOn(Boolean(scheduledAt)), [scheduledAt]);
  const { chosen, past } = state;
  // 지난 시각은 저장하지 않는다(서버가 1분 안에 바로 시작해 버린다).
  const apply = (at: string | null) => {
    if (at && Date.parse(at) > Date.now() && at !== scheduledAt) onSchedule(at);
  };
  const status = disabled
    ? "프로젝트와 카드 제목이 있어야 예약할 수 있습니다"
    : !on
      ? "정한 시각에 위 설정으로 새 세션을 엽니다"
      : past || !chosen
        ? "지난 시각입니다. 다른 시각을 고르세요"
        : whenText(chosen, "자동으로 시작합니다");
  return (
    <View style={{ gap: SPACE[3], marginTop: SPACE[3] }}>
      <View style={{ gap: SPACE[1.5] }}>
        <SwitchRow
          theme={theme}
          icon="AlarmClock"
          label="자동 시작 예약"
          value={on}
          disabled={disabled && !on}
          onChange={(next) => {
            setOn(next);
            if (next) apply(chosen);
            // 켠 직후 예약 응답 전에 끄면 scheduledAt 이 아직 비어 있으므로 늘 취소를 보낸다.
            else onSchedule(null);
          }}
        />
        <Text style={{ color: on && (past || !chosen) ? theme.colors.statusDanger : theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{status}</Text>
        {error ? <IconText theme={theme} icon="TriangleAlert" text={`지난 예약 시작 실패: ${error}`} color={theme.colors.statusDanger} /> : null}
      </View>
      {on ? <TimeChoiceFields theme={theme} state={state} onChange={apply} /> : null}
    </View>
  );
}

const RESUME_TEXT = {
  title: "작업 예약",
  when: " 에 작업을 이어 갑니다",
  off: "작업 예약을 취소했습니다",
  cancel: "예약 취소",
  tail: " · 지금 응답은 끝까지 진행",
  about: "지금 하던 응답은 끝까지 진행하고, 그다음 작업은 정한 시각에 이어 갑니다.",
};
const KEEP_TEXT = {
  title: "정한 시각까지 계속",
  when: "까지 멈추지 않고 일합니다",
  off: "정한 시각까지 계속을 껐습니다",
  cancel: "끄기",
  tail: " · 물을 것은 남겨 두고 다른 일을 합니다",
  about: "하던 일이 끝나도 다음 할 일을 찾아 이어 갑니다. 물을 것이 생기면 5분 기다렸다가 남겨 두고 다른 일을 합니다.",
};

/**
 * 세션 작업 예약 내용. 카드·세션 ⋯ 메뉴는 모달(ResumeModal)로, 작성창 ⋯ 메뉴는 팝오버 안에 그대로(inline) 띄운다.
 * 저장하면 지금 하던 응답은 그대로 끝나고, 정한 시각에 서버가 이어 하기 메시지를 보낸다(server/scheduled-resume.ts).
 */
export function ResumePanel({
  theme,
  compact,
  agentId,
  currentAt,
  keep = false,
  inline = false,
  titled = false,
  onDone,
}: {
  theme: PluginTheme;
  compact: boolean;
  agentId: string;
  /** 이미 걸린 작업 예약(keep 이면 정한 시각까지 계속) 시각. */
  currentAt: string | null;
  /** 그 시각에 이어 하는 것이 아니라 그 시각까지 쉬지 않고 이어 간다(server/keep-going.ts). */
  keep?: boolean;
  /**
   * 작성창 팝오버 안. Paseo 팝오버는 높이가 제한돼(약 440) 아래 버튼이 밀려나므로,
   * 제목 줄에 닫기·저장을 두고 설명 문구는 결과 문구 끝에 짧게 붙인다.
   */
  inline?: boolean;
  /** 여는 시트에 이미 제목이 있어 여기서는 적지 않는다. */
  titled?: boolean;
  onDone(): void;
}) {
  const state = useTimeChoice(currentAt, keep);
  const scheduleAt = useRpc(scheduleResume);
  const keepUntil = useRpc(setKeepGoingRpc);
  const text = keep ? KEEP_TEXT : RESUME_TEXT;
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const { chosen } = state;
  const far = keep && chosen !== null && Date.parse(chosen) - Date.now() > KEEP_GOING_MAX_MS;
  const past = state.past || far;
  const ready = Boolean(chosen) && !past && !saving;
  const save = (at: string | null) => {
    if (saving) return;
    setSaving(true);
    (keep ? keepUntil({ agentId, until: at }) : scheduleAt({ agentId, at }))
      .then(() => {
        toast.show(at ? `${formatAt(at)}${text.when}` : text.off);
        onDone();
      })
      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)))
      .finally(() => setSaving(false));
  };
  const statusColor = past || !chosen ? theme.colors.statusDanger : theme.colors.foreground;
  const statusText = far ? "사흘 안의 시각만 고를 수 있습니다" : past || !chosen ? "지난 시각입니다. 다른 시각을 고르세요" : keep ? `${formatAt(chosen)}${text.when} (${lengthOf(chosen)})` : whenText(chosen, "작업을 이어 갑니다");
  const cancelButton = currentAt ? (
    <Button theme={theme} compact={compact} size={inline ? "sm" : "md"} variant="ghost" icon={keep ? "X" : "AlarmClockOff"} label={text.cancel} onPress={() => save(null)} />
  ) : null;
  const saveButton = (
    <Button
      theme={theme}
      compact={compact}
      size={inline ? "sm" : "md"}
      variant={ready ? "default" : "secondary"}
      icon={saving ? RUNNING_ICON : "Check"}
      label="저장"
      onPress={() => ready && chosen && save(chosen)}
    />
  );
  if (inline) {
    return (
      <View style={{ gap: SPACE[3] }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
          <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: WEIGHT.medium }}>{titled ? "" : text.title}</Text>
          <Button theme={theme} compact={compact} size="sm" variant="ghost" label="닫기" onPress={onDone} />
          {saveButton}
        </View>
        <TimeChoiceFields theme={theme} state={state} />
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
          <Text style={{ flex: 1, color: statusColor, fontSize: font(theme).meta }}>
            {statusText}
            {past || !chosen ? "" : text.tail}
          </Text>
          {cancelButton}
        </View>
      </View>
    );
  }
  return (
    <View style={{ gap: SPACE[4] }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body }}>{text.about}</Text>
      <View style={{ gap: SPACE[3] }}>
        <TimeChoiceFields theme={theme} state={state} />
        <Text style={{ color: statusColor, fontSize: font(theme).body }}>{statusText}</Text>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
        {cancelButton}
        <View style={{ flex: 1 }} />
        <Button theme={theme} compact={compact} variant="ghost" label="닫기" onPress={onDone} />
        {saveButton}
      </View>
    </View>
  );
}

/** 카드·세션 ⋯ 메뉴에서 연 작업 예약 창. */
export function ResumeModal(props: { theme: PluginTheme; compact: boolean; agentId: string; currentAt: string | null; keep?: boolean; onDone(): void }) {
  return (
    <Modal title={(props.keep ? KEEP_TEXT : RESUME_TEXT).title} open onOpenChange={(open) => !open && props.onDone()}>
      <Modal.Content>
        <ResumePanel {...props} />
      </Modal.Content>
    </Modal>
  );
}
