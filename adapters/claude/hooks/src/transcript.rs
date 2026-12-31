//! Claude Code 세션 기록(JSONL)에서 끝난 턴을 읽는다. 기록은 수십 MB 라 끝에서부터 필요한 줄까지만 읽는다.
use crate::input;
use agent_hooks::Turn;
use agent_hooks::util::{str_at, truthy};
use serde_json::Value;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

/// 끝난 턴(마지막 실제 사용자 입력 이후).
pub fn turn(raw: &Value) -> Turn {
    let mut turn = Turn { again: truthy(raw.get("stop_hook_active")), answer: str_at(raw, "last_assistant_message").unwrap_or("").into(), ..Turn::default() };
    // 끝에서부터 읽어 결과가 호출보다 먼저 나온다.
    let mut results: HashMap<String, String> = HashMap::new();
    if turn.again {
        return turn;
    }
    for m in RevLines::open(str_at(raw, "transcript_path").unwrap_or("")).into_iter().flatten() {
        let c = content(&m);
        let parts = c.and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
        if is_assistant_array(&m) {
            for p in parts.iter().filter(|p| str_at(p, "type") == Some("tool_use")) {
                let output = str_at(p, "id").and_then(|id| results.remove(id));
                turn.calls.push(input::call(str_at(p, "name").unwrap_or(""), p.get("input").cloned().unwrap_or_default(), output));
            }
            if turn.answer.is_empty() {
                turn.answer = text_of(c).trim().to_string();
            }
        } else if str_at(&m, "type") == Some("user") && !truthy(m.get("isMeta")) && !truthy(m.get("isSidechain")) {
            for p in parts.iter().filter(|p| str_at(p, "type") == Some("tool_result") && !truthy(p.get("is_error"))) {
                results.insert(str_at(p, "tool_use_id").unwrap_or("").into(), p.get("content").map(Value::to_string).unwrap_or_default());
            }
            let is_prompt = c.is_some_and(Value::is_string) || has_type(c, "text");
            if is_prompt && !has_type(c, "tool_result") {
                turn.prompt = text_of(c);
                break;
            }
        }
    }
    turn
}

/// 파일 끝에서부터 한 줄씩 거꾸로 읽는다.
struct RevLines {
    f: File,
    pos: u64,
    carry: Vec<u8>,
    ready: Vec<Vec<u8>>,
    done: bool,
}

impl RevLines {
    fn open(path: &str) -> Option<Self> {
        let f = File::open(path).ok()?;
        let pos = f.metadata().ok()?.len();
        Some(Self { f, pos, carry: Vec::new(), ready: Vec::new(), done: false })
    }
}

impl Iterator for RevLines {
    type Item = Value;

    /// 다음(앞쪽) 줄의 JSON. 깨진 줄은 건너뛴다.
    fn next(&mut self) -> Option<Value> {
        const CHUNK: u64 = 256 * 1024;
        loop {
            if let Some(line) = self.ready.pop() {
                if let Ok(v) = serde_json::from_slice::<Value>(&line) {
                    return Some(v);
                }
                if let Ok(v) = serde_json::from_str::<Value>(&String::from_utf8_lossy(&line)) {
                    return Some(v);
                }
                continue;
            }
            if self.pos == 0 {
                if self.done {
                    return None;
                }
                self.done = true;
                self.ready.push(std::mem::take(&mut self.carry));
                continue;
            }
            let n = CHUNK.min(self.pos);
            self.pos -= n;
            let mut chunk = vec![0u8; n as usize];
            if self.f.seek(SeekFrom::Start(self.pos)).is_err() || self.f.read_exact(&mut chunk).is_err() {
                return None;
            }
            chunk.extend_from_slice(&self.carry);
            let mut pieces = chunk.split(|b| *b == b'\n');
            self.carry = pieces.next().unwrap_or_default().to_vec();
            self.ready.extend(pieces.map(<[u8]>::to_vec));
        }
    }
}

fn content(m: &Value) -> Option<&Value> {
    m.get("message")?.get("content")
}

/// content 의 text 조각을 줄바꿈으로 잇는다(문자열이면 그대로).
fn text_of(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => a
            .iter()
            .filter(|c| str_at(c, "type") == Some("text"))
            .map(|c| str_at(c, "text").unwrap_or(""))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn has_type(content: Option<&Value>, ty: &str) -> bool {
    content.and_then(Value::as_array).is_some_and(|a| a.iter().any(|c| str_at(c, "type") == Some(ty)))
}

fn is_assistant_array(m: &Value) -> bool {
    str_at(m, "type") == Some("assistant") && content(m).is_some_and(Value::is_array)
}
