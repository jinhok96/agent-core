//! Claude Code 의 훅 입력을 공통 사건으로 바꾼다.
use crate::transcript;
use agent_hooks::util::{cwd_string, resolve, str_at, truthy};
use agent_hooks::{Call, Choice, Event, Question, Tool, What};
use serde_json::Value;

pub const PASEO: &str = "mcp__paseo__";
const BROWSERS: &[&str] = &["mcp__paseo__browser_", "mcp__Claude_Browser__", "mcp__claude-in-chrome__"];
/// 사용자에게 탭을 열어 보여 주는 브라우저 도구(접두어를 뺀 이름)
const SHOW_ONLY: &[&str] = &[
    "list_tabs", "new_tab", "close_tab", "navigate", "list_hosts", "tabs_context", "tabs_context_mcp", "tabs_create_mcp",
    "preview_start", "preview_stop", "preview_list",
];

fn text(v: &Value, key: &str) -> String {
    str_at(v, key).unwrap_or("").to_string()
}

/// 여러 칸 가운데 처음으로 비지 않은 것.
fn first(input: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|k| str_at(input, k).filter(|s| !s.is_empty())).map(String::from)
}

fn questions(input: &Value) -> Vec<Question> {
    let list = |v: &Value, key: &str| v.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
    list(input, "questions")
        .iter()
        .map(|q| Question {
            text: text(q, "question"),
            choices: list(q, "options")
                .iter()
                .map(|o| Choice { label: text(o, "label"), description: text(o, "description"), preview: text(o, "preview") })
                .collect(),
        })
        .collect()
}

pub fn call(name: &str, input: Value, output: Option<String>) -> Call {
    let tool = match name {
        "Bash" => Tool::Shell(text(&input, "command")),
        "Read" | "Grep" => Tool::Read(first(&input, &["file_path", "path"])),
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => Tool::Edit(first(&input, &["file_path", "notebook_path"])),
        "AskUserQuestion" => Tool::Ask(questions(&input)),
        "Agent" | "Task" => Tool::Delegate {
            agent: first(&input, &["subagent_type"]).unwrap_or_else(|| "general-purpose".into()),
            description: text(&input, "description"),
        },
        "EnterWorktree" => Tool::MakeWorktree,
        _ if BROWSERS.iter().any(|b| name.starts_with(b)) => {
            let short = name.rsplit("__").next().unwrap_or("").trim_start_matches("browser_");
            Tool::Browser { show_only: SHOW_ONLY.contains(&short) }
        }
        _ => name.strip_prefix(PASEO).map_or(Tool::Other, |tool| Tool::Paseo(tool.into())),
    };
    Call { tool, name: name.into(), input, output }
}

pub fn event(name: &str, raw: Value) -> Event {
    let what = match name {
        "pre-tool-use" => What::BeforeTool(call(&text(&raw, "tool_name"), raw.get("tool_input").cloned().unwrap_or_default(), None)),
        "user-prompt-submit" => What::Prompt(text(&raw, "prompt")),
        "stop" => What::TurnEnd(transcript::turn(&raw)),
        _ => What::SessionStart,
    };
    Event {
        session: text(&raw, "session_id"),
        // 없으면 프로세스 폴더(Claude Code 가 프로젝트 폴더로 띄운다).
        cwd: first(&raw, &["cwd"]).map_or_else(cwd_string, |cwd| resolve("/", &cwd)),
        subagent: truthy(raw.get("agent_id")),
        // auto 모드는 훅이 바꾼 명령을 분류기가 다시 보지 못해 "그 입력으로 다시 부르라"며 한 턴을 돌려보낸다.
        can_rewrite: str_at(&raw, "permission_mode") != Some("auto"),
        what,
        raw,
    }
}
