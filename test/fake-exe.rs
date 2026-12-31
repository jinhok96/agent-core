//! Windows 시험용. 이름이 같은 sh 스크립트(<이름>.exe 옆의 <이름>)를 Git Bash 로 돌린다. 옆에 스크립트가 없으면 FAKE_HOOKS_EXIT 로 끝난다.
use std::process::{Command, exit};

fn main() {
    let script = std::env::current_exe().unwrap().with_extension("");
    if !script.exists() {
        exit(std::env::var("FAKE_HOOKS_EXIT").ok().and_then(|code| code.parse().ok()).unwrap_or(0));
    }
    exit(Command::new(env!("FAKE_SH")).arg(script).args(std::env::args_os().skip(1)).status().unwrap().code().unwrap_or(1));
}
