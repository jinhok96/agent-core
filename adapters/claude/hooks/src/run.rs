//! run <이름> <제한초> -- <명령...>: 셸·Python 훅 래퍼.
//! 훅이 정상 종료(0)나 의도한 차단(2)이 아닌 코드로 끝나거나 제한 시간을 넘기면
//! 세션에는 아무 일도 없던 것처럼 통과(exit 0, 출력 없음)시키고 state/hook-failures.jsonl 에 남긴다.
//! 제한초는 settings.json 의 timeout 보다 1초 짧게 준다(Claude Code 가 먼저 죽이면 기록이 남지 않는다).
use agent_hooks::log_failure;
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

/// 신호로 죽은 프로세스는 음수로 적는다. Windows 에는 신호가 없어 늘 종료 코드가 있다.
#[cfg(unix)]
fn exit_code(status: ExitStatus) -> i32 {
    use std::os::unix::process::ExitStatusExt;
    status.code().unwrap_or_else(|| -status.signal().unwrap_or(0))
}
#[cfg(windows)]
fn exit_code(status: ExitStatus) -> i32 {
    status.code().unwrap_or(1)
}

pub fn main(args: &[String]) -> i32 {
    let mut data = Vec::new();
    let _ = std::io::stdin().read_to_end(&mut data);
    let event: Value = serde_json::from_slice(if data.is_empty() { b"{}" } else { &data }).unwrap_or_else(|_| json!({}));
    let (name, limit, cmd) = match args {
        [name, limit, sep, cmd @ ..] if sep == "--" && !cmd.is_empty() => (name.as_str(), limit.as_str(), cmd),
        _ => {
            log_failure("run", &format!("bad args {args:?}"), 0, &event, "");
            return 0;
        }
    };
    // python3 는 없는 스크립트에 2 로 끝나 의도한 차단처럼 보이므로 먼저 거른다.
    if let Some(missing) = cmd.get(1).map(std::path::Path::new).filter(|a| a.has_root() && !a.exists()) {
        log_failure(name, &format!("missing {}", missing.display()), 0, &event, "");
        return 0;
    }
    let start = Instant::now();
    let ms = || start.elapsed().as_millis();
    let Ok(secs) = limit.parse::<f64>() else {
        log_failure(name, &format!("bad limit {limit}"), 0, &event, "");
        return 0;
    };
    let mut child = match Command::new(&cmd[0])
        .args(&cmd[1..])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            log_failure(name, &format!("spawn {}: {e}", cmd[0]), ms(), &event, "");
            return 0;
        }
    };
    let mut stdin = child.stdin.take().unwrap();
    std::thread::spawn(move || {
        let _ = stdin.write_all(&data);
    });
    let (tx, rx) = mpsc::channel();
    let mut readers = Vec::new();
    for mut pipe in [Box::new(child.stdout.take().unwrap()) as Box<dyn Read + Send>, Box::new(child.stderr.take().unwrap())] {
        let tx = tx.clone();
        readers.push(std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            let _ = tx.send(());
            buf
        }));
    }
    drop(tx);
    // subprocess.run(capture_output, timeout) 처럼 프로세스가 끝나고 출력이 닫힐 때까지 기다린다.
    let deadline = start + Duration::from_secs_f64(secs);
    let mut closed = 0;
    let status = loop {
        if closed < 2 {
            if rx.recv_timeout(Duration::from_millis(2)).is_ok() {
                closed += 1;
            }
        } else if let Ok(Some(s)) = child.try_wait() {
            break Some(s);
        } else {
            std::thread::sleep(Duration::from_millis(1));
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
    };
    let Some(status) = status else {
        log_failure(name, &format!("timeout {limit}s"), ms(), &event, "");
        return 0;
    };
    let mut outs = readers.into_iter().map(|r| r.join().unwrap_or_default());
    let (out, err) = (outs.next().unwrap_or_default(), outs.next().unwrap_or_default());
    let code = exit_code(status);
    if code == 0 || code == 2 {
        let _ = std::io::stdout().write_all(&out);
        let _ = std::io::stderr().write_all(&err);
        return code;
    }
    let err = String::from_utf8_lossy(&err);
    let tail: String = {
        let chars: Vec<char> = err.chars().collect();
        chars[chars.len().saturating_sub(500)..].iter().collect()
    };
    log_failure(name, &format!("exit {code}"), ms(), &event, &tail);
    0
}
