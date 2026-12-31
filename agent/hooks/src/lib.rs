//! 코딩 에이전트 훅의 판정. 공통 사건(Event)을 받아 판정(Verdict)을 돌려준다. 구조와 설정은 ../README.md.
//! 서비스마다 다른 입력·출력 형식과 이름(Host)은 adapters/<서비스>/hooks 가 정한다.
//!
//! 훅이 망가져도(panic·제한 시간 초과·명령 실패) 세션은 아무 일도 없던 것처럼 통과시키고 state/hook-failures.jsonl 에 남긴다.
mod before_tool;
mod budget;
mod config;
mod event;
mod memref;
mod prompt;
mod session_start;
mod turn_end;
pub mod util;
#[cfg(any(windows, test))]
mod winpath;

pub use event::{Call, Choice, Event, Host, Question, Tool, Turn, Verdict, What};

use serde_json::{Value, json};
use std::io::Write;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

static HOST: OnceLock<Host> = OnceLock::new();
/// 지금 판정 중인 훅 이름. 제한 시간을 넘겼을 때 어느 훅이었는지 남긴다.
static CURRENT: Mutex<&'static str> = Mutex::new("config");

/// 판정하기 전에 한 번 부른다.
pub fn init(host: Host) {
    let _ = HOST.set(host);
}

pub(crate) fn host() -> &'static Host {
    HOST.get().expect("init 을 먼저 부른다")
}

/// 서비스의 설정 폴더(`~/<dir>`) 아래 경로.
pub(crate) fn data(path: &str) -> PathBuf {
    util::home().join(host().dir).join(path)
}

pub fn decide(event: &Event) -> Option<Verdict> {
    match &event.what {
        What::BeforeTool(call) => before_tool::run(event, call),
        What::Prompt(prompt) => prompt::run(event, prompt),
        What::TurnEnd(turn) => turn_end::run(event, turn),
        What::SessionStart => session_start::run(event),
    }
}

/// 프로필이 넘긴 설정에서 읽지 못하는 것. 설치할 때 확인한다.
pub fn check_config() -> Vec<String> {
    config::check()
}

pub fn current_hook() -> &'static str {
    *CURRENT.lock().unwrap_or_else(|e| e.into_inner())
}

/// 훅 하나를 판정한다. panic 하면 그 훅만 통과시키고 기록한다.
pub(crate) fn guard<T>(name: &'static str, event: &Event, f: impl FnOnce() -> Option<T>) -> Option<T> {
    *CURRENT.lock().unwrap_or_else(|e| e.into_inner()) = name;
    let start = Instant::now();
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(v) => v,
        Err(e) => {
            let msg = e
                .downcast_ref::<&str>()
                .map(|s| s.to_string())
                .or_else(|| e.downcast_ref::<String>().cloned())
                .unwrap_or_default();
            log_failure(name, "panic", start.elapsed().as_millis(), &event.raw, &msg);
            None
        }
    }
}

/// 주간 회고가 ts 를 %Y-%m-%dT%H:%M:%S%z 로 읽는다. raw 는 서비스가 넘긴 원래 입력.
pub fn log_failure(hook: &str, reason: &str, ms: u128, raw: &Value, stderr: &str) {
    let path = data("state/hook-failures.jsonl");
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let line = json!({
        "ts": chrono::Local::now().format("%Y-%m-%dT%H:%M:%S%z").to_string(),
        "hook": hook,
        "reason": reason,
        "ms": ms as u64,
        "event": raw.get("hook_event_name"),
        "tool": raw.get("tool_name"),
        "session": raw.get("session_id"),
        "stderr": stderr,
    });
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "{line}");
    }
}
