import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { WINDOWS } from "./core/system";
import { cli, HOME } from "./exec";
import { watchFile, watchPath } from "./file-changes";
import { settings } from "./settings";
import { taskPlists, taskStates } from "./task-scheduler";

/**
 * 사용자가 직접 등록한 macOS launchd 작업(~/Library/LaunchAgents 에서 라벨이 launchdPrefix 로 시작하는 것) 목록. Windows 는 작업 스케줄러의 작업이다.
 * 무엇이 언제 도는지, 지금 상태, 마지막 결과, 로그 끝부분을 보여 주기 위한 읽기 전용 조회다.
 */
const AGENTS_DIR = join(HOME, "Library", "LaunchAgents");
const LOG_LINES = 5;

export interface Plist {
  Label?: string;
  ProgramArguments?: string[];
  Program?: string;
  StartInterval?: number;
  StartCalendarInterval?: CalendarInterval | CalendarInterval[];
  KeepAlive?: unknown;
  RunAtLoad?: boolean;
  StandardOutPath?: string;
}
/** next 는 다음 실행 시각. launchd 는 알려 주지 않는다. */
export type JobState = { running: boolean; lastExit: number | null; next?: string | null };
export type CalendarInterval = { Minute?: number; Hour?: number; Day?: number; Weekday?: number; Month?: number };

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토", "일"];

function every(seconds: number): string {
  if (seconds % 86_400 === 0) return `${seconds / 86_400}일마다`;
  if (seconds % 3_600 === 0) return `${seconds / 3_600}시간마다`;
  if (seconds % 60 === 0) return `${seconds / 60}분마다`;
  return `${seconds}초마다`;
}

function calendar(c: CalendarInterval): string {
  const time = c.Hour !== undefined ? `${String(c.Hour).padStart(2, "0")}:${String(c.Minute ?? 0).padStart(2, "0")}` : `매시 ${c.Minute ?? 0}분`;
  if (c.Weekday !== undefined) return `매주 ${WEEKDAYS[c.Weekday]}요일 ${time}`;
  if (c.Day !== undefined) return `매월 ${c.Day}일 ${time}`;
  return c.Hour !== undefined ? `매일 ${time}` : time;
}

export function schedule(p: Plist): string {
  if (p.StartInterval) return every(p.StartInterval);
  if (p.StartCalendarInterval) {
    const list = Array.isArray(p.StartCalendarInterval) ? p.StartCalendarInterval : [p.StartCalendarInterval];
    return list.map(calendar).join(", ");
  }
  if (p.KeepAlive) return "항상 실행";
  if (p.RunAtLoad) return "로그인할 때";
  return "직접 실행할 때만";
}

/** 스크립트 머리 주석(셔뱅 다음 # 줄들)을 설명으로 쓴다. */
async function describe(script: string | undefined): Promise<string | null> {
  if (!script) return null;
  try {
    const lines = (await readFile(script, "utf8")).split("\n");
    const out: string[] = [];
    for (const line of lines.slice(lines[0]?.startsWith("#!") ? 1 : 0)) {
      if (!line.startsWith("#")) break;
      const text = line.replace(/^#\s?/, "");
      if (out.length > 0 && text === "") break; // 첫 문단만
      if (text) out.push(text);
    }
    return out.length > 0 ? out.join(" ") : null;
  } catch {
    return null;
  }
}

async function tail(path: string | undefined, watch = false): Promise<string[]> {
  if (!path) return [];
  if (watch) watchFile("automations", path); // 작업이 돌며 로그를 쓰면 화면이 바로 다시 읽는다.
  try {
    const lines = (await readFile(path, "utf8")).split("\n").filter((l) => l.trim() !== "");
    return lines.slice(-LOG_LINES);
  } catch {
    return [];
  }
}

/** `launchctl list` 의 「PID 상태 라벨」 표. 없는 라벨은 등록(load)되지 않은 것이다. */
export async function loadedJobs(): Promise<Map<string, JobState>> {
  if (WINDOWS) return taskStates();
  const out = await cli("launchctl", ["list"]);
  const jobs = new Map<string, JobState>();
  for (const line of out.split("\n").slice(1)) {
    const [pid, status, label] = line.split("\t");
    if (!label?.startsWith(settings.launchdPrefix)) continue;
    jobs.set(label, { running: pid !== "-", lastExit: status === "-" ? null : Number(status) });
  }
  return jobs;
}

/** 등록한 작업의 plist 를 읽는다. 작업을 등록·수정·제거하면 화면이 바로 다시 읽게 폴더를 감시한다(Windows 의 등록 폴더는 관리자만 볼 수 있어 감시하지 못한다). */
export async function readJobPlists() {
  if (WINDOWS) return taskPlists();
  watchPath("automations", AGENTS_DIR);
  const files = (await readdir(AGENTS_DIR).catch(() => [] as string[])).filter((f) => f.startsWith(settings.launchdPrefix) && f.endsWith(".plist"));
  return Promise.all(
    files.map(async (file) => {
      const path = join(AGENTS_DIR, file);
      try {
        const plist = JSON.parse(await cli("plutil", ["-convert", "json", "-o", "-", path])) as Plist;
        const label = plist.Label ?? file.replace(/\.plist$/, "");
        return [{ path, plist, label, name: label.slice(settings.launchdPrefix.length) }];
      } catch (error) {
        // 지워지는 중이거나 반쯤 쓴 plist 하나 때문에 화면·달력 전체가 실패하지 않게 건너뛴다.
        console.error("[dispatch-board] plist 읽기 실패", file, error instanceof Error ? error.message : error);
        return [];
      }
    }),
  ).then((lists) => lists.flat());
}

export async function listAutomations() {
  const [plists, loaded] = await Promise.all([readJobPlists(), loadedJobs()]);
  const jobs = await Promise.all(
    plists.map(async ({ path, plist, label, name }) => {
      const args = plist.ProgramArguments ?? (plist.Program ? [plist.Program] : []);
      const script = args.find((a) => (WINDOWS ? /\.(sh|py|m?js)$/i.test(a) : a.startsWith("/") && !a.startsWith("/bin/") && !a.startsWith("/usr/")));
      const state = loaded.get(label);
      return {
        label,
        name,
        plistPath: path,
        command: args.join(" "),
        script: script ?? null,
        description: await describe(script),
        schedule: schedule(plist),
        loaded: Boolean(state),
        running: state?.running ?? false,
        lastExit: state?.lastExit ?? null,
        logPath: plist.StandardOutPath ?? null,
        logTail: await tail(plist.StandardOutPath, true),
      };
    }),
  );
  return { jobs: jobs.sort((a, b) => a.name.localeCompare(b.name)) };
}
