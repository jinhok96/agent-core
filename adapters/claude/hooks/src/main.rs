//! Claude Code 훅. stdin JSON 을 공통 사건으로 바꿔 agent-hooks 에 묻고, 판정을 Claude Code 출력으로 바꾼다.
//!
//! claude-hooks pre-tool-use | user-prompt-submit | stop | session-start
//! claude-hooks run <이름> <제한초> -- <명령...>   셸·Python 훅 래퍼
//! claude-hooks check-config                       프로필이 넘긴 설정 확인(설치 도구가 부른다)
mod input;
mod run;
mod transcript;

use agent_hooks::{Event, Host, Verdict, What, log_failure};
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::time::{Duration, Instant};

const HOST: Host = Host {
    dir: ".claude",
    doc: "CLAUDE.md",
    ask: "AskUserQuestion",
    send: "SendMessage",
    worktree: "EnterWorktree",
    memory: r#"projects/([^/\s"'`]+)/memory"#,
    // Claude Code 는 Windows 에서 사용자 임시 폴더의 claude 를 쓴다.
    scratch: if cfg!(windows) { r"^{tmp}/claude[-/]" } else { r"^(?:/private)?/tmp/claude-" },
    usage: "state/claude-usage.json",
    paseo_tool: |name| format!("{}{name}", input::PASEO),
    load: |tools| format!("ToolSearch \"select:{}\"", tools.join(",")),
    dispatch_policy: include_str!("../policy/dispatch.md"),
    paseo_policy: include_str!("../policy/paseo.md"),
};

/// settings.json 의 timeout(Stop 10초, 나머지 5초)보다 1초 짧게 둔다. Claude Code 가 먼저 죽이면 기록이 남지 않는다.
/// Stop 은 ask-guard 의 모델 판정을 기다려야 해서 길다.
fn limit(event: &str) -> Duration {
    Duration::from_secs(if event == "stop" { 9 } else { 4 })
}

fn main() {
    std::panic::set_hook(Box::new(|_| {}));
    agent_hooks::init(HOST);
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match args.first().map(String::as_str) {
        Some("run") => run::main(&args[1..]),
        Some("check-config") => {
            let errors = agent_hooks::check_config();
            errors.iter().for_each(|e| eprintln!("{e}"));
            i32::from(!errors.is_empty())
        }
        Some(event @ ("pre-tool-use" | "user-prompt-submit" | "stop" | "session-start")) => event_main(event),
        _ => {
            log_failure("claude-hooks", &format!("unknown args {args:?}"), 0, &json!({}), "");
            0
        }
    };
    std::process::exit(code);
}

fn event_main(name: &str) -> i32 {
    let mut raw = Vec::new();
    let _ = std::io::stdin().read_to_end(&mut raw);
    let raw: Value = serde_json::from_slice(&raw).unwrap_or_else(|_| json!({}));
    let (start, limit, meta) = (Instant::now(), limit(name), raw.clone());
    std::thread::spawn(move || {
        std::thread::sleep(limit);
        log_failure(agent_hooks::current_hook(), &format!("timeout {}s", limit.as_secs()), start.elapsed().as_millis(), &meta, "");
        std::process::exit(0);
    });
    let event = input::event(name, raw);
    if let Some(verdict) = agent_hooks::decide(&event) {
        let mut stdout = std::io::stdout().lock();
        let _ = stdout.write_all(output(&event, verdict).as_bytes());
        let _ = stdout.flush();
    }
    0
}

fn output(event: &Event, verdict: Verdict) -> String {
    let before_tool = |mut fields: Value| {
        fields["hookEventName"] = json!("PreToolUse");
        json!({ "hookSpecificOutput": fields }).to_string()
    };
    match (verdict, &event.what) {
        (Verdict::Context(text), _) => text,
        (Verdict::Halt(reason), _) => json!({ "continue": false, "stopReason": reason }).to_string(),
        (Verdict::Deny(reason), What::BeforeTool(_)) => before_tool(json!({ "permissionDecision": "deny", "permissionDecisionReason": reason })),
        (Verdict::Deny(reason), _) => json!({ "decision": "block", "reason": reason }).to_string(),
        (Verdict::Rewrite { command, note }, _) => {
            let mut input = event.raw["tool_input"].clone();
            input["command"] = json!(command);
            before_tool(json!({ "updatedInput": input, "additionalContext": note }))
        }
    }
}
