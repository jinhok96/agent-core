//! Windows 시험용. 이름이 같은 sh 스크립트(<이름>.exe 옆의 <이름>)를 Git Bash 로 돌린다. 옆에 스크립트가 없으면 FAKE_HOOKS_EXIT 로 끝난다.
use std::os::windows::process::CommandExt;
use std::process::{Command, exit};

fn main() {
    let script = std::env::current_exe().unwrap().with_extension("");
    if !script.exists() {
        exit(std::env::var("FAKE_HOOKS_EXIT").ok().and_then(|code| code.parse().ok()).unwrap_or(0));
    }
    // bash 는 따옴표로 감싸지 않은 인자 안의 \" 를 잘못 풀어(표준 라이브러리는 빈 칸이 있을 때만 감싼다) 모두 감싸 넘긴다.
    let mut command = Command::new(env!("FAKE_SH"));
    command.arg(script);
    for word in std::env::args().skip(1) {
        let mut quoted = String::from("\"");
        let mut slashes = 0;
        for letter in word.chars() {
            if letter == '"' {
                quoted.push_str(&"\\".repeat(slashes + 1));
            }
            slashes = if letter == '\\' { slashes + 1 } else { 0 };
            quoted.push(letter);
        }
        quoted.push_str(&"\\".repeat(slashes));
        command.raw_arg(quoted + "\"");
    }
    exit(command.status().unwrap().code().unwrap_or(1));
}
