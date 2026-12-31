// Windows 에만 있는 설치 단계. 다른 운영체제에서는 부르지 않는다.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { launch, removeFile, replaceFile } from "./platform.mjs";

/** buildShims 가 만드는 파일. 설치 전 사본에 함께 남긴다. */
export const SHIMS = ["bin/gh.exe", "bin/python3.exe"];
const IS_PYTHON3 = "import sys; sys.exit(sys.version_info[0] != 3)";

const works = (command, args, env = process.env) => {
  const [file, argv, options] = launch(command, args, env);
  return spawnSync(file, argv, { env, stdio: "ignore", ...options }).status === 0;
};

/** Python 3 을 부르는 명령. 이름만 있고 Microsoft Store 를 여는 빈 껍데기이거나 3 이 없는 py 일 수 있어 실제로 돌려 본다. */
export const python3Command = (env) => ["py -3", "python"].find((command) => works(command.split(" ")[0], [...command.split(" ").slice(1), "-c", IS_PYTHON3], env));

/** gh.exe 와, python3 이 없는 기기의 python3.exe 를 bin/shim.rs 에서 만든다. changed 는 지난 빌드 뒤 바뀐 파일. */
export function buildShims(share, changed) {
  const wanted = SHIMS.filter((path) => path !== "bin/python3.exe" || existsSync(join(share, path)) || !works("python3", ["-c", IS_PYTHON3]));
  // python3.exe 는 빌드할 때 되는 명령을 정해 넣으므로, Python 을 바꿔 깨졌으면 다시 만든다.
  const broken = (path) => !existsSync(join(share, path)) || (path === "bin/python3.exe" && !works(join(share, path), ["-c", IS_PYTHON3]));
  const stale = wanted.filter((path) => changed.includes("bin/shim.rs") || broken(path));
  if (!stale.length) return;
  const env = { ...process.env, PATH: [process.env.PATH, join(homedir(), ".cargo/bin")].join(delimiter), PYTHON3_COMMAND: python3Command() ?? "py -3" };
  const [file, args, options] = launch("rustc", ["--edition", "2024", "-O", "-C", "target-feature=+crt-static", "-C", "debuginfo=0", "-o", join(share, "bin/shim.tmp.exe"), join(share, "bin/shim.rs")], env);
  for (const path of stale) {
    try {
      execFileSync(file, args, { env, stdio: ["ignore", "inherit", "inherit"], ...options });
    } catch (error) {
      throw new Error(error.code === "ENOENT" ? "gh 래퍼를 빌드할 Rust 가 없습니다. https://rustup.rs 로 설치한 뒤 apply 를 다시 돌립니다" : "gh 래퍼 빌드가 실패했습니다");
    }
    replaceFile(join(share, "bin/shim.tmp.exe"), join(share, path));
  }
  removeFile(join(share, "bin/shim.tmp.pdb"));
}

/**
 * 폴더를 사용자 PATH 의 맨 앞에 넣고 새로 여는 프로그램이 받을 PATH(시스템 것 뒤에 사용자 것)를 돌려준다.
 * setx 는 1024자에서 자르고 .NET 은 %…% 를 풀어 적으므로 레지스트리의 값을 그대로 고친다. key 는 HKCU 아래 자리다.
 */
const REGISTER = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$dir = $env:AGENT_CORE_DIR
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($env:AGENT_CORE_KEY)
$old = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
$rest = @($old -split ';' | Where-Object { $_ -and ([Environment]::ExpandEnvironmentVariables($_).TrimEnd('\\') -ne $dir) })
$new = (@($dir) + $rest) -join ';'
if ($new -ne $old) {
  $key.SetValue('Path', $new, 'ExpandString')
  # 값을 지우는 호출이 바뀐 것을 다른 프로그램에 알린다. 이 이름의 변수는 없다.
  [Environment]::SetEnvironmentVariable('AGENT_CORE_NOTIFY', $null, 'User')
}
$machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
ConvertTo-Json -Compress @($machine, [Environment]::ExpandEnvironmentVariables($new))
`;

export function registerUserPath(dir, { env = process.env, key = "Environment" } = {}) {
  const [file, args, options] = launch("powershell", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(REGISTER, "utf16le").toString("base64")], env);
  // PowerShell 7 에서 물려받은 PSModulePath 가 있으면 Windows PowerShell 이 맞지 않는 모듈을 읽다 실패한다.
  const out = execFileSync(file, args, { encoding: "utf8", env: { ...env, PSModulePath: undefined, AGENT_CORE_DIR: resolve(dir), AGENT_CORE_KEY: key }, stdio: ["ignore", "pipe", "pipe"], ...options });
  return JSON.parse(out).join(delimiter);
}

/** 그 PATH 에서 cmd·PowerShell·자식 프로세스가 부를 gh. */
export const firstGh = (path) =>
  path.split(delimiter).filter(Boolean).flatMap((dir) => ["gh.exe", "gh.cmd", "gh.bat"].map((name) => resolve(dir, name))).find((file) => statSync(file, { throwIfNoEntry: false })?.isFile());
