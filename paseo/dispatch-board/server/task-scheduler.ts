import { join } from "node:path";
import type { JobState, Plist } from "./automations";
import { cli } from "./exec";
import { settings } from "./settings";

/*
 * Windows 작업 스케줄러에 등록한 작업(루트 폴더에서 이름이 launchdPrefix 로 시작하는 것). launchd 의 plist 와 같은 모양으로 바꿔 준다.
 * schtasks 의 표는 칸 이름과 값이 그 Windows 의 언어로 나와 읽을 수 없어 COM 으로 묻는다.
 */
interface Task {
  name: string;
  path: string;
  /** 1 은 꺼짐, 4 는 실행 중이다. */
  state: number;
  lastExit: number;
  next: string | null;
  command: string;
  args: string;
  /** 1·2·3·4 는 한 번·매일·매주·매월, 8·9 는 부팅·로그인. days 는 요일이나 날짜마다 한 비트다. */
  triggers: { type: number; start: string | null; every: string | null; days: number }[];
}

/** 정하지 않았으면 agent-core 가 만든 작업만 본다. launchd 의 폴더와 달리 루트 폴더에는 다른 프로그램의 작업이 섞여 있다. */
const prefix = () => settings.launchdPrefix || "agent-core";

const POWERSHELL = join(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
/** 다른 프로그램의 작업은 읽지 않고, 읽지 못한 작업은 건너뛴다. 하나 때문에 화면·달력 전체가 실패하지 않게 한다. */
const query = (prefix: string) => `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; $env:PSModulePath = "$PSHOME\\Modules"
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
$service = New-Object -ComObject Schedule.Service
$service.Connect()
$tasks = foreach ($task in $service.GetFolder('\\').GetTasks(1)) { try {
  if (-not $task.Name.StartsWith('${prefix.replaceAll("'", "''")}', 'Ordinal')) { continue }
  $action = @($task.Definition.Actions | Where-Object { $_.Type -eq 0 })[0]
  $triggers = foreach ($trigger in $task.Definition.Triggers) {
    if ($trigger.Enabled) { @{ type = $trigger.Type; start = $trigger.StartBoundary; every = $trigger.Repetition.Interval; days = [long]$(if ($trigger.Type -eq 3) { $trigger.DaysOfWeek } elseif ($trigger.Type -eq 4) { $trigger.DaysOfMonth }) } }
  }
  $next = $task.NextRunTime
  @{
    name = $task.Name; path = $task.Path; state = $task.State; lastExit = $task.LastTaskResult; command = [string]$action.Path; args = [string]$action.Arguments; triggers = @($triggers)
    next = $(if ($next.Year -gt 1900) { [DateTime]::SpecifyKind($next, 'Local').ToUniversalTime().ToString('o') })
  }
} catch {} }
ConvertTo-Json -Compress -Depth 4 -InputObject @($tasks)`;

let asking: Promise<Task[]> | undefined;
/** 정의와 상태를 함께 묻는 화면이 PowerShell 을 두 번 띄우지 않게, 도는 중인 조회를 같이 쓴다. */
function tasks(): Promise<Task[]> {
  asking ??= cli(POWERSHELL, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(query(prefix()), "utf16le").toString("base64")])
    .then((out) => JSON.parse(out) as Task[])
    .catch((error) => {
      // 에러 문구에 인코딩한 조회문이 통째로 들어 있어 화면에는 짧게 낸다.
      console.error("[dispatch-board] 작업 스케줄러 조회 실패", error?.stderr || error);
      throw new Error("작업 스케줄러를 읽지 못했습니다");
    })
    .finally(() => (asking = undefined));
  return asking;
}

/** `PT15M`·`P1DT2H` 같은 간격을 초로. */
function seconds(interval: string): number {
  const [, d, h, m, s] = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(interval) ?? [];
  return Number(d ?? 0) * 86_400 + Number(h ?? 0) * 3_600 + Number(m ?? 0) * 60 + Number(s ?? 0);
}

const bits = (days: number, count: number) => Array.from({ length: count }, (_, i) => i).filter((i) => Math.floor(days / 2 ** i) % 2 === 1);

function plist({ name, command, args, triggers }: Task): Plist {
  const words = [...args.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
  const every = triggers.find((t) => t.every)?.every;
  const calendar = triggers.flatMap(({ type, start, days }) => {
    const [, Hour, Minute] = (/T(\d+):(\d+)/.exec(start ?? "") ?? []).map(Number);
    if (type === 2) return [{ Hour, Minute }];
    if (type === 3) return bits(days, 7).map((Weekday) => ({ Hour, Minute, Weekday }));
    if (type === 4) return bits(days, 31).map((day) => ({ Hour, Minute, Day: day + 1 }));
    return [];
  });
  return {
    Label: name,
    ProgramArguments: [command, ...words],
    StartInterval: every ? seconds(every) : undefined,
    StartCalendarInterval: calendar.length > 0 ? calendar : undefined,
    RunAtLoad: triggers.some((t) => t.type === 8 || t.type === 9),
    // agent-core 의 작업은 agent-task.exe 가 첫 인자의 파일에 로그를 남긴다.
    StandardOutPath: /[\\/]agent-task\.exe$/i.test(command) ? words[0] : undefined,
  };
}

export const taskPlists = async () => (await tasks()).map((task) => ({ path: task.path, plist: plist(task), label: task.name, name: task.name.slice(settings.launchdPrefix.length) }));

/** 꺼 둔 작업은 뺀다. */
export async function taskStates(): Promise<Map<string, JobState>> {
  const on = (await tasks()).filter((task) => task.state !== 1);
  // 0x413xx 는 결과가 아니라 「아직 돈 적 없음」「도는 중」 같은 상태다.
  return new Map(on.map((task) => [task.name, { running: task.state === 4, lastExit: task.lastExit >> 8 === 0x413 ? null : task.lastExit, next: task.next }]));
}
