import { open, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { PaseoApi } from "./paseo-api";
import type { CalendarEvent, CalendarLane } from "../shared/contracts";
import { WINDOWS } from "./core/system";
import { loadedJobs, readJobPlists, schedule as launchdCadence, type CalendarInterval } from "./automations";
import { watchFile, watchPath } from "./file-changes";
import { listAllAgents } from "./list-all";
import { schedulesDir } from "./schedules";

/*
 * 자동 작업·루틴 달력 데이터. from~to 사이의 지난 실행과 다음 실행을 작업(줄)별로 모은다.
 * - Paseo 예약 작업·하트비트: ~/.paseo/schedules/*.json 을 읽기만 한다(`schedule ls` 는 하트비트와 실행 기록을 주지 않는다).
 * - launchd(Windows 는 작업 스케줄러): 기록이 따로 없어 로그 파일의 「YYYY-MM-DD HH:MM:SS」 줄을 실행 단위로 묶는다. 할 말이 없으면 로그를 남기지 않는
 *   작업도 있어 로그가 없는 실행은 보이지 않는다. 상주 작업(KeepAlive)은 실행 단위가 없어 뺀다.
 */
const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** 한 줄에 그릴 다음 실행 상한(분 단위 cron 이 달력을 덮지 않게). */
const MAX_FUTURE = 200;
/** 로그는 끝에서 이만큼만 읽는다. */
const LOG_BYTES = 512 * 1024;
const LOG_LINES_PER_RUN = 40;
const FAIL_LINE = /실패|error|fail|fatal|denied|exception/i;
/** 루틴 게이트(~/.claude/scripts/routine-gate)가 배터리·덮개 상태로 미룬 실행은 「보류:」로 답하고 성공으로 끝난다. */
const HELD = /^\s*보류\s*[:：]/;

interface StoredSchedule {
  id: string;
  name: string | null;
  cadence: { type: "every"; everyMs: number } | { type: "cron"; expression: string; timezone?: string };
  target: { type: "agent"; agentId: string } | { type: "new-agent" };
  status: "active" | "paused" | "completed";
  nextRunAt: string | null;
  expiresAt: string | null;
  maxRuns: number | null;
  runs: { id: string; startedAt: string; endedAt: string | null; status: "running" | "succeeded" | "failed"; agentId: string | null; output: string | null; error: string | null }[];
}

/** cron 한 칸을 허용 값 집합으로. `*` 는 null(아무 값). */
function cronField(spec: string, min: number, max: number): Set<number> | null {
  if (spec === "*") return null;
  const out = new Set<number>();
  for (const part of spec.split(",")) {
    const [range, stepText] = part.split("/");
    const step = stepText ? Number(stepText) : 1;
    if (!(step >= 1)) continue; // */0 같은 잘못된 간격은 무한 루프가 되므로 건너뛴다
    const [lo, hi] = range === "*" ? [min, max] : range.includes("-") ? range.split("-").map(Number) : [Number(range), stepText ? max : Number(range)];
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/** 5칸 cron 이 from~to 사이(이 맥의 시간대)에 도는 시각. */
function expandCron(expression: string, from: Date, to: Date, limit = MAX_FUTURE): Date[] {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return [];
  const minutes = cronField(parts[0], 0, 59);
  const hours = cronField(parts[1], 0, 23);
  const dom = cronField(parts[2], 1, 31);
  const months = cronField(parts[3], 1, 12);
  const dowRaw = cronField(parts[4], 0, 7);
  const dow = dowRaw && new Set([...dowRaw].map((d) => d % 7));
  const out: Date[] = [];
  const day = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  for (; day < to && out.length < limit; day.setDate(day.getDate() + 1)) {
    if (months && !months.has(day.getMonth() + 1)) continue;
    const domHit = !dom || dom.has(day.getDate());
    const dowHit = !dow || dow.has(day.getDay());
    // 일·요일을 둘 다 정하면 어느 하나만 맞아도 돈다(cron 규칙).
    if (dom && dow ? !(domHit || dowHit) : !(domHit && dowHit)) continue;
    for (let h = 0; h < 24; h++) {
      if (hours && !hours.has(h)) continue;
      for (let m = 0; m < 60; m++) {
        if (minutes && !minutes.has(m)) continue;
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
        if (at >= from && at < to) out.push(at);
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}

function inRange(iso: string, from: Date, to: Date) {
  const t = Date.parse(iso);
  return t >= from.getTime() && t < to.getTime();
}

function oneLine(text: string | null | undefined, max = 200) {
  const line = text?.replace(/\s+/g, " ").trim();
  if (!line) return null;
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

async function readSchedules(): Promise<StoredSchedule[]> {
  watchPath("routines", schedulesDir()); // 실행이 끝나 기록이 쌓이면 달력이 바로 다시 읽는다.
  const files = (await readdir(schedulesDir()).catch(() => [] as string[])).filter((f) => f.endsWith(".json"));
  const rows = await Promise.all(
    files.map((f) =>
      readFile(join(schedulesDir(), f), "utf8")
        .then((text) => JSON.parse(text) as StoredSchedule)
        .catch(() => null),
    ),
  );
  return rows.filter((r): r is StoredSchedule => r !== null);
}

function cronText(expression: string) {
  const m = /^(\d+) (\d+) \* \* (\*|[\d,-]+)$/.exec(expression.trim());
  if (!m) return `cron ${expression}`;
  const time = `${m[2].padStart(2, "0")}:${m[1].padStart(2, "0")}`;
  if (m[3] === "*") return `매일 ${time}`;
  if (m[3] === "1-5") return `평일 ${time}`;
  const names = ["일", "월", "화", "수", "목", "금", "토"];
  return `매주 ${m[3].split(",").map((d) => names[Number(d) % 7] ?? d).join("·")} ${time}`;
}

function scheduleLanes(schedules: StoredSchedule[], agents: Map<string, { title: string | null; archived: boolean }>, from: Date, to: Date, now: Date) {
  const lanes: CalendarLane[] = [];
  const events: CalendarEvent[] = [];
  for (const s of schedules) {
    const heartbeat = s.target.type === "agent";
    const targetTitle = s.target.type === "agent" ? (agents.get(s.target.agentId)?.title ?? s.target.agentId.slice(0, 8)) : null;
    const laneEvents: CalendarEvent[] = [];
    for (const run of s.runs) {
      if (!inRange(run.startedAt, from, to)) continue;
      const agent = run.agentId ? agents.get(run.agentId) : undefined;
      laneEvents.push({
        id: `${s.id}:${run.id}`,
        lane: s.id,
        at: run.startedAt,
        end: run.endedAt,
        state: run.status === "failed" ? "failed" : run.status === "running" ? "running" : HELD.test(run.output ?? "") ? "held" : "ok",
        detail: oneLine(run.status === "failed" ? run.error : run.output),
        agentId: run.agentId,
        archived: agent?.archived ?? false,
        log: null,
      });
    }
    let intervalMs: number | null = null;
    if (s.status === "active") {
      const start = new Date(Math.max(from.getTime(), now.getTime()));
      const end = new Date(Math.min(to.getTime(), s.expiresAt ? Date.parse(s.expiresAt) : Infinity));
      const left = s.maxRuns ? Math.max(0, s.maxRuns - s.runs.length) : MAX_FUTURE;
      let times: Date[] = [];
      if (s.cadence.type === "cron" && (s.cadence.timezone ?? LOCAL_TZ) === LOCAL_TZ) times = expandCron(s.cadence.expression, start, end, left);
      else if (s.nextRunAt && inRange(s.nextRunAt, start, end)) times = [new Date(s.nextRunAt)];
      if (s.cadence.type === "every") intervalMs = s.cadence.everyMs;
      for (const at of times) {
        laneEvents.push({ id: `${s.id}:next:${at.getTime()}`, lane: s.id, at: at.toISOString(), end: null, state: "next", detail: null, agentId: null, archived: false, log: null });
      }
    }
    if (laneEvents.length === 0 && s.status !== "active") continue;
    lanes.push({
      id: s.id,
      name: s.name ?? (heartbeat ? `하트비트 · ${targetTitle}` : s.id),
      source: heartbeat ? "heartbeat" : "schedule",
      cadence: s.cadence.type === "cron" ? cronText(s.cadence.expression) : `${Math.round(s.cadence.everyMs / 60_000)}분마다`,
      note: s.status === "paused" ? "멈춤" : s.status === "completed" ? "끝남" : null,
      intervalMs,
    });
    events.push(...laneEvents);
  }
  return { lanes, events };
}

async function tailLines(path: string): Promise<string[]> {
  const size = (await stat(path)).size;
  const start = Math.max(0, size - LOG_BYTES);
  const file = await open(path, "r");
  try {
    const buffer = Buffer.alloc(size - start);
    await file.read(buffer, 0, buffer.length, start);
    const lines = buffer.toString("utf8").split("\n");
    if (start > 0) lines.shift(); // 잘린 첫 줄
    return lines.filter((l) => l.trim() !== "");
  } finally {
    await file.close();
  }
}

const STAMP = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\b/;

/** 로그 줄을 실행 단위로 묶는다. 앞 줄과 gapMs 넘게 벌어진 시각 줄에서 새 실행을 연다. 시각 없는 줄은 앞 실행에 붙는다. */
function logRuns(lines: string[], gapMs: number) {
  const runs: { at: Date; last: Date; lines: string[] }[] = [];
  for (const line of lines) {
    const m = STAMP.exec(line);
    const current = runs[runs.length - 1];
    if (!m) {
      if (current && current.lines.length < LOG_LINES_PER_RUN) current.lines.push(line);
      continue;
    }
    const at = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
    if (current && at.getTime() - current.last.getTime() <= gapMs) {
      current.last = at;
      if (current.lines.length < LOG_LINES_PER_RUN) current.lines.push(line);
    } else runs.push({ at, last: at, lines: [line] });
  }
  return runs;
}

async function launchdLanes(from: Date, to: Date, now: Date) {
  const [plists, loaded] = await Promise.all([readJobPlists(), loadedJobs()]);
  const lanes: CalendarLane[] = [];
  const events: CalendarEvent[] = [];
  for (const { plist, label, name } of plists.sort((a, b) => a.name.localeCompare(b.name))) {
    const calendar = plist.StartCalendarInterval ? ([] as CalendarInterval[]).concat(plist.StartCalendarInterval) : [];
    if (!plist.StartInterval && calendar.length === 0) continue;
    const state = loaded.get(label);
    const logPath = plist.StandardOutPath ?? null;
    const intervalMs = plist.StartInterval ? plist.StartInterval * 1000 : null;
    lanes.push({ id: label, name, source: WINDOWS ? "task-scheduler" : "launchd", cadence: launchdCadence(plist), note: state ? null : "꺼짐", intervalMs });

    let runs: ReturnType<typeof logRuns> = [];
    if (logPath) {
      watchFile("automations", logPath);
      runs = logRuns(await tailLines(logPath).catch(() => []), Math.min((intervalMs ?? 600_000) / 2, 300_000));
    }
    runs.forEach((run, i) => {
      if (!inRange(run.at.toISOString(), from, to)) return;
      // 마지막 실행은 launchctl 의 종료 코드로도 실패를 가린다.
      const failed = run.lines.some((l) => FAIL_LINE.test(l)) || (i === runs.length - 1 && state?.lastExit != null && state.lastExit !== 0);
      events.push({
        id: `${label}:${run.at.getTime()}`,
        lane: label,
        at: run.at.toISOString(),
        end: run.last.getTime() > run.at.getTime() ? run.last.toISOString() : null,
        state: failed ? "failed" : "ok",
        detail: oneLine(run.lines.find((l) => FAIL_LINE.test(l)) ?? run.lines[run.lines.length - 1]?.replace(STAMP, "")),
        agentId: null,
        archived: false,
        log: logPath ? { path: logPath, lines: run.lines } : null,
      });
    });

    if (!state) continue;
    const start = new Date(Math.max(from.getTime(), now.getTime()));
    if (intervalMs) {
      // 간격 작업은 마지막으로 로그를 남긴 시각에서 간격을 더해 다음 실행을 짐작한다(잠자기·로그 없는 실행이 있으면 어긋난다). 다음 실행 시각을 알면 그것에서 센다.
      const last = state.next ? Date.parse(state.next) : runs[runs.length - 1]?.at.getTime();
      if (last === undefined) continue;
      const next = last + Math.ceil((start.getTime() - last) / intervalMs) * intervalMs;
      if (next < to.getTime()) {
        events.push({ id: `${label}:approx`, lane: label, at: new Date(next).toISOString(), end: null, state: "approx", detail: null, agentId: null, archived: false, log: null });
      }
    } else {
      for (const c of calendar) {
        const expression = [c.Minute ?? "*", c.Hour ?? "*", c.Day ?? "*", c.Month ?? "*", c.Weekday ?? "*"].join(" ");
        for (const at of expandCron(expression, start, to)) {
          events.push({ id: `${label}:next:${at.getTime()}`, lane: label, at: at.toISOString(), end: null, state: "next", detail: null, agentId: null, archived: false, log: null });
        }
      }
    }
  }
  return { lanes, events };
}

export async function listRunCalendar(paseo: PaseoApi, input: { from: string; to: string }) {
  const from = new Date(input.from);
  const to = new Date(input.to);
  const now = new Date();
  const [schedules, { entries }, launchd] = await Promise.all([
    readSchedules(),
    listAllAgents(paseo, { filter: { includeArchived: true } }),
    launchdLanes(from, to, now).catch((error: Error) => {
      if (!WINDOWS) throw error;
      // 작업 스케줄러를 읽지 못해도 Paseo 의 일정은 보인다.
      const failed: CalendarLane = { id: "task-scheduler", name: "작업 스케줄러", source: "task-scheduler", cadence: error.message, note: null, intervalMs: null };
      return { lanes: [failed], events: [] as CalendarEvent[] };
    }),
  ]);
  const agents = new Map(entries.map(({ agent }) => [agent.id, { title: agent.title ?? null, archived: Boolean(agent.archivedAt) }]));
  const paseoLanes = scheduleLanes(schedules, agents, from, to, now);
  // 예약 작업 다음 하트비트, 묶음 안에서는 켜진 것 먼저, 그다음 이름 순.
  paseoLanes.lanes.sort((a, b) => Number(a.source === "heartbeat") - Number(b.source === "heartbeat") || Number(a.note !== null) - Number(b.note !== null) || a.name.localeCompare(b.name));
  return {
    lanes: [...paseoLanes.lanes, ...launchd.lanes],
    events: [...paseoLanes.events, ...launchd.events].sort((a, b) => a.at.localeCompare(b.at)),
    now: now.toISOString(),
  };
}
