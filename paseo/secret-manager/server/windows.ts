import { join } from "node:path";
import { run } from "./core/system";

/*
 * Windows 에서만 쓰는 것. Node 에 없는 기능(DPAPI·클립보드·작업 개체)을 Windows PowerShell 로 부른다.
 * 키와 값은 표준 입력과 표준 출력으로만 오간다. 스크립트는 고정된 글이라 명령줄에 남아도 된다.
 */

/** PATH 의 다른 powershell 이 키를 받지 않게 경로로 부른다. */
const POWERSHELL = join(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");

/**
 * 오류는 글만 표준 오류에 남긴다. 입력(키·명령)은 오류에 섞지 않는다.
 * PowerShell 7 에서 띄운 데몬은 PSModulePath 에 7 의 모듈이 앞에 있어 Windows PowerShell 이 기본 명령을 로드하지 못할 수 있다. 자기 모듈만 보게 한다.
 */
const invocation = (body: string) => [
  "-NoLogo",
  "-NoProfile",
  "-NonInteractive",
  "-Command",
  `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$modules = $env:PSModulePath; $env:PSModulePath = "$PSHOME\\Modules"
try {
  [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
  ${body}
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }`,
];

const powershell = async (body: string, input = "") => {
  try {
    return await run(POWERSHELL, invocation(body), { input });
  } catch (error) {
    const { stderr, code, killed } = error as { stderr?: string; code?: unknown; killed?: boolean };
    throw new Error(stderr?.trim() || (killed ? "PowerShell 이 끝나지 않았습니다" : `PowerShell 실행 실패(${String(code)})`));
  }
};

const dpapi = async (method: "Protect" | "Unprotect", data: Buffer) =>
  Buffer.from(
    await powershell(
      `Add-Type -AssemblyName System.Security
  $data = [Convert]::FromBase64String([Console]::In.ReadToEnd())
  [Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${method}($data, $null, 'CurrentUser')))`,
      data.toString("base64"),
    ),
    "base64",
  );

/** 이 Windows 사용자만 풀 수 있게 암호화한다. */
export const protect = (data: Buffer) => dpapi("Protect", data);
export const unprotect = (data: Buffer) => dpapi("Unprotect", data);

/** 클립보드의 글. 글이 아니면 빈 문자열이다. */
export const clipboard = () => powershell("[Console]::Out.Write([string](Get-Clipboard -Raw))");

/**
 * 자기를 작업 개체에 넣고 표준 입력으로 받은 명령을 돌린다. 명령이 끝나거나 이 프로세스가 꺼지면 그 아래에서 뜬 것이 모두 꺼진다.
 * Git Bash 가 띄운 프로세스는 부모가 끊겨 있어 taskkill /T 로는 찾지 못한다.
 * 144 는 JOBOBJECT_EXTENDED_LIMIT_INFORMATION 의 크기, 16 은 LimitFlags 의 자리, 0x2000 은 KILL_ON_JOB_CLOSE, 9 는 그 구조체의 번호다.
 */
const JOB = invocation(`Add-Type -Namespace AgentCore -Name Job -MemberDefinition '
[DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr CreateJobObjectW(IntPtr security, IntPtr name);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetInformationJobObject(IntPtr job, int kind, byte[] info, int size);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool TerminateJobObject(IntPtr job, int code);'
  $limits = New-Object byte[] 144
  [BitConverter]::GetBytes(0x2000).CopyTo($limits, 16)
  $job = [AgentCore.Job]::CreateJobObjectW([IntPtr]::Zero, [IntPtr]::Zero)
  if (-not ([AgentCore.Job]::SetInformationJobObject($job, 9, $limits, 144) -and [AgentCore.Job]::AssignProcessToJobObject($job, [Diagnostics.Process]::GetCurrentProcess().Handle))) { throw (New-Object ComponentModel.Win32Exception) }
  $request = (New-Object IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)).ReadToEnd() | ConvertFrom-Json
  $start = New-Object Diagnostics.ProcessStartInfo $request.file, $request.line
  $start.UseShellExecute = $false
  $env:PSModulePath = $modules
  $child = [Diagnostics.Process]::Start($start)
  $child.WaitForExit()
  [void][AgentCore.Job]::TerminateJobObject($job, $child.ExitCode)`);

const quote = (arg: string) => `"${arg.replace(/(\\*)("|$)/g, (_, slashes: string, end: string) => slashes + slashes + (end && '\\"'))}"`;

/** file 을 작업 개체 안에서 돌릴 실행 파일·인자와, 그 표준 입력으로 넘길 글. */
export const inJob = (file: string, args: string[]) => ({ file: POWERSHELL, args: JOB, input: JSON.stringify({ file, line: args.map(quote).join(" ") }) });
