//! memory-ref: 도구 호출이 자동 메모리 파일(Host.memory 폴더의 <이름>.md)을 다루면
//! memory-dream/refs.jsonl 에 한 줄씩 남긴다. memory-dream 루틴이 오래 안 쓴 메모리를 고를 때 읽는다.
//! 판정은 하지 않고(항상 None) 기록만 한다. MEMORY.md 색인 자체는 세션마다 실리므로 세지 않는다.
//! memory-dream 실행(prepare.py 호출)은 `dream: true` 줄로 남겨, 집계가 그 세션의 참조를 빼게 한다.
use crate::util::{home, home_str, path_regex, split_root};
use crate::{Call, Event, data, host};
use regex::Regex;
use serde_json::json;
use std::collections::BTreeSet;
use std::io::Write;
use std::sync::LazyLock;

static MEM_PATH: LazyLock<Regex> = LazyLock::new(|| {
    // Windows 는 홈을 짧은 이름(`RUNNER~1`)으로도, Git Bash 의 `/c/…` 로도 적는다. 맥·Linux 에서는 둘이 같고 드라이브가 없다.
    let forms = [home().to_string_lossy().into_owned(), home_str()].map(|home| match split_root(&home) {
        ("", rest) => regex::escape(rest),
        (root, rest) => format!("(?:{root}|/{}){}", root.trim_end_matches(':'), regex::escape(rest)),
    });
    let (h, dir, memory) = (forms.join("|"), regex::escape(host().dir), host().memory);
    path_regex(&format!(r"(?:{h}|~|\$HOME|\$\{{HOME\}})/{dir}/{memory}/([A-Za-z0-9_.-]+\.md)"))
});

pub fn log(event: &Event, call: &Call) -> Option<()> {
    let ti = call.input.to_string();
    #[cfg(windows)]
    let ti = ti.replace("\\\\", "/"); // JSON 글이라 백슬래시가 둘씩 있다
    let dream = ti.contains("scripts/memory-dream/prepare.py");
    if !dream && !ti.contains("/memory/") {
        return None; // 대부분의 호출은 정규식을 만들지 않고 넘긴다(훅은 호출마다 새 프로세스)
    }
    let files: BTreeSet<String> = MEM_PATH
        .captures_iter(&ti)
        .filter(|c| &c[2] != "MEMORY.md")
        .map(|c| format!("{}/{}", &c[1], &c[2]))
        .collect();
    if files.is_empty() && !dream {
        return None;
    }
    let dir = data("memory-dream");
    let _ = std::fs::create_dir_all(&dir);
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("refs.jsonl")).ok()?;
    let base = json!({
        "ts": chrono::Utc::now().to_rfc3339(),
        "session": event.session,
        "tool": call.name,
    });
    let mut lines = String::new();
    if dream {
        let mut l = base.clone();
        l["dream"] = json!(true);
        lines += &format!("{l}\n");
    }
    for file in files {
        let mut l = base.clone();
        l["file"] = json!(file);
        lines += &format!("{l}\n");
    }
    let _ = f.write_all(lines.as_bytes()); // 한 번에 써서 동시에 도는 세션의 줄과 섞이지 않게 한다
    None
}
