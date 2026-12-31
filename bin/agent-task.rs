//! 작업 스케줄러에 등록한 예약 작업이 부르는 실행 파일. 셸 스크립트를 콘솔 창 없이 Git Bash 로 돌리고 종료 코드를 그대로 낸다.
//! Windows 에만 설치된다(~/.local/share/agent-core/bin/agent-task.exe). bash.exe 를 바로 등록하면 돌 때마다 콘솔 창이 뜬다.
//!
//! 쓰기: agent-task <로그 파일> <스크립트> [인자…]
//!   스크립트의 표준 출력과 오류를 로그 파일 끝에 잇는다. bash 를 띄우지 못하면 로그에 이유를 적고 127 로 끝난다.
#![windows_subsystem = "windows"]
use std::fs::{File, OpenOptions, create_dir_all};
use std::io::{Seek, SeekFrom, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio, exit};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/** PATH 의 bash 는 WSL 것일 수 있어 git 이 설치된 자리에서 찾는다. */
fn bash() -> Result<PathBuf, String> {
    if let Some(given) = std::env::var_os("CLAUDE_CODE_GIT_BASH_PATH").map(PathBuf::from).filter(|path| path.is_file()) {
        return Ok(given);
    }
    let found = Command::new("git").arg("--exec-path").creation_flags(CREATE_NO_WINDOW).output();
    let core = found.map_err(|error| format!("git 을 띄우지 못했습니다: {error}"))?.stdout;
    let core = String::from_utf8_lossy(&core).trim().to_string();
    // <Git>/mingw64/libexec/git-core
    Path::new(&core).ancestors().nth(3).map(|root| root.join("bin/bash.exe")).ok_or(format!("Git Bash 를 찾지 못했습니다: {core}"))
}

fn run(log: &File, script: &str, args: &[String]) -> Result<i32, String> {
    let bash = bash()?;
    let output = || log.try_clone().map(Stdio::from).map_err(|error| error.to_string());
    // 스크립트가 $0 에서 제 폴더를 구한다. Git Bash 의 dirname 은 백슬래시를 구분자로 보지 않는다.
    let status = Command::new(&bash).arg(script.replace('\\', "/")).args(args).stdin(Stdio::null()).stdout(output()?).stderr(output()?).creation_flags(CREATE_NO_WINDOW).status();
    let status = status.map_err(|error| format!("{} 를 띄우지 못했습니다: {error}", bash.display()))?;
    Ok(status.code().unwrap_or(1))
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [log, script, rest @ ..] = args.as_slice() else { exit(2) };
    if let Some(dir) = Path::new(log).parent() {
        let _ = create_dir_all(dir);
    }
    // append 로 열면 Git Bash 가 직접 쓰는 줄이 소리 없이 사라진다(파이썬처럼 Windows 프로그램인 자식의 출력만 남는다).
    let Ok(mut file) = OpenOptions::new().create(true).truncate(false).write(true).open(log) else { exit(1) };
    if file.seek(SeekFrom::End(0)).is_err() {
        exit(1);
    }
    exit(run(&file, script, rest).unwrap_or_else(|problem| {
        let _ = writeln!(file, "예약 작업 {script}: {problem}");
        127
    }));
}
