//! Windows 에서 이 bin 폴더에 두는 실행 파일. 이름에 맞는 프로그램을 자식으로 띄우고 표준 입출력과 종료 코드를 그대로 잇는다.
//!   gh.exe       레포 소유자에 맞는 GitHub 계정으로 gh 를 부르는 lib/gh.mjs
//!   python3.exe  Python 3 (Windows 설치본에는 python3 이라는 이름이 없다)
//!   paseo.exe    Paseo CLI (paseo.cmd 뿐이라 Git Bash 와 자식 프로세스가 paseo 로 부르지 못한다)
//! .cmd 나 셸 스크립트로 두면 Node·Python·Rust 가 띄우는 자식 프로세스는 그것을 건너뛰고 PATH 뒤의 진짜 gh.exe 를 부른다.
//! apply 가 `rustc` 로 빌드하고, 그 기기에서 되는 Python 명령을 `|` 로 이어 PYTHON3_COMMAND 로 넘긴다(lib/windows.mjs).
use std::ffi::c_void;
use std::os::windows::io::AsRawHandle;
use std::path::PathBuf;
use std::process::{Command, exit};

#[repr(C)]
#[derive(Default)]
struct JobLimits {
    process_time: i64,
    job_time: i64,
    flags: u32,
    min_working_set: usize,
    max_working_set: usize,
    active_processes: u32,
    affinity: usize,
    priority_class: u32,
    scheduling_class: u32,
    io_counters: [u64; 6],
    process_memory: usize,
    job_memory: usize,
    peak_process_memory: usize,
    peak_job_memory: usize,
}
const EXTENDED_LIMIT_INFORMATION: i32 = 9;
const SILENT_BREAKAWAY_OK: u32 = 0x1000;
const KILL_ON_JOB_CLOSE: u32 = 0x2000;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn SetConsoleCtrlHandler(handler: extern "system" fn(u32) -> i32, add: i32) -> i32;
    fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> *mut c_void;
    fn SetInformationJobObject(job: *mut c_void, class: i32, info: *const JobLimits, size: u32) -> i32;
    fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
}

/** Ctrl+C 는 콘솔이 자식에게도 보낸다. 끝낼지는 자식이 정하므로 여기서는 기다리기만 한다. */
extern "system" fn ignore(_: u32) -> i32 {
    1
}

/** 부를 paseo.cmd. 앱이 ~/.local/bin 에 두는 것은 앱 안의 진짜를 `call` 로 부르는데, 그러면 인자의 % 가 한 번 더 풀리므로 진짜를 바로 부른다. */
fn paseo() -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE").map(|home| PathBuf::from(home).join(".local/bin"));
    let path = std::env::var_os("PATH").unwrap_or_default();
    let found = std::env::split_paths(&path).chain(home).map(|dir| dir.join("paseo.cmd")).find(|file| file.is_file())?;
    let text = std::fs::read(&found).unwrap_or_default();
    let bundled = String::from_utf8_lossy(&text).lines().find_map(|line| Some(PathBuf::from(line.trim().strip_prefix("set \"BUNDLED_CLI=")?.strip_suffix('"')?)));
    Some(bundled.filter(|file| file.is_file()).unwrap_or(found))
}

fn main() {
    let me = std::env::current_exe().expect("실행 파일의 자리를 모릅니다");
    let name = me.file_stem().unwrap_or_default().to_string_lossy().to_lowercase();
    let mut words = if name == "gh" { "node" } else { env!("PYTHON3_COMMAND") }.split('|');
    let mut program = PathBuf::from(words.next().unwrap_or_default());
    let mut command = Command::new(&program);
    command.args(words);
    if name == "paseo" {
        program = paseo().unwrap_or_else(|| {
            eprintln!("paseo 래퍼: paseo.cmd 를 찾지 못했습니다. Paseo 앱의 설정에서 CLI 를 설치합니다");
            exit(127);
        });
        // cmd 는 줄바꿈에서 명령을 자른다. 잘린 채로 보내지 않는다.
        if std::env::args_os().any(|word| word.to_string_lossy().contains(['\n', '\r'])) {
            eprintln!("paseo 래퍼: 줄바꿈이 든 인자는 넘길 수 없습니다. 메시지는 파일에 적어 --prompt-file 로 넘깁니다");
            exit(2);
        }
        command = Command::new(&program);
    }
    if name == "gh" {
        command.arg(me.with_file_name("../lib/gh.mjs"));
    }
    // 이 프로세스가 강제로 꺼지면(시간 초과 등) 자식도 함께 끝낸다. 자식이 띄운 브라우저 같은 것은 묶지 않는다.
    let job = unsafe {
        SetConsoleCtrlHandler(ignore, 1);
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        let limits = JobLimits { flags: KILL_ON_JOB_CLOSE | SILENT_BREAKAWAY_OK, ..Default::default() };
        SetInformationJobObject(job, EXTENDED_LIMIT_INFORMATION, &limits, size_of::<JobLimits>() as u32);
        job
    };
    match command.args(std::env::args_os().skip(1)).spawn() {
        Ok(mut child) => {
            unsafe { AssignProcessToJobObject(job, child.as_raw_handle()) };
            exit(child.wait().ok().and_then(|status| status.code()).unwrap_or(1));
        }
        Err(error) => {
            eprintln!("{name} 래퍼: {} 를 띄우지 못했습니다: {error}", program.display());
            exit(127);
        }
    }
}
