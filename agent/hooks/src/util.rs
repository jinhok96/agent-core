//! 훅들이 같이 쓰는 도우미. JS 원본의 의미(truthy, path.resolve, 정규식 \w·\b 는 ASCII)를 맞춘다.
use serde_json::Value;
use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub fn home() -> PathBuf {
    PathBuf::from(std::env::var_os("HOME").unwrap_or_default())
}

pub fn home_str() -> String {
    home().to_string_lossy().into_owned()
}

/// JS 의 truthy.
pub fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

pub fn str_at<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// path.normalize 처럼 `.`·`..`·중복 `/` 를 없앤 절대 경로. 끝의 `/` 는 뺀다.
pub fn normalize(p: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for c in p.split('/') {
        match c {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(c),
        }
    }
    format!("/{}", parts.join("/"))
}

/// path.resolve(base, p).
pub fn resolve(base: &str, p: &str) -> String {
    if p.starts_with('/') {
        return normalize(p);
    }
    let base = if base.starts_with('/') {
        base.to_string()
    } else {
        let cwd = std::env::current_dir().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
        format!("{cwd}/{base}")
    };
    normalize(&format!("{base}/{p}"))
}

pub fn cwd_string() -> String {
    std::env::current_dir().map(|d| d.to_string_lossy().into_owned()).unwrap_or_else(|_| "/".into())
}

/// Paseo 세션이면 자기 에이전트 id.
pub fn paseo_agent() -> Option<String> {
    std::env::var("PASEO_AGENT_ID").ok().filter(|s| !s.is_empty())
}

/// /dispatch 로 지정한 분배 세션인가.
pub fn is_dispatch(session: &str) -> bool {
    !session.is_empty() && std::path::Path::new(&normalize(&crate::data("state/dispatch").join(session).to_string_lossy())).exists()
}

/// execFileSync(cmd, args, { timeout }) 처럼 stdout 을 돌려준다. 실패·시간 초과는 Err.
pub fn exec(cmd: &str, args: &[&str], timeout: Duration) -> Result<String, String> {
    let mut child = Command::new(cmd)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut stdout = child.stdout.take().ok_or("no stdout")?;
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = stdout.read_to_string(&mut s);
        s
    });
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            let out = reader.join().map_err(|_| "reader")?;
            return if status.success() { Ok(out) } else { Err(format!("{status}")) };
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err("timeout".into());
        }
        std::thread::sleep(Duration::from_millis(2));
    }
}

/// JS 의 s.slice(-n) (UTF-16 코드 단위 기준).
pub fn tail_utf16(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices().rev() {
        units += c.len_utf16();
        if units > n {
            return &s[i + c.len_utf8()..];
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_like_node() {
        assert_eq!(resolve("/a/b", "../c/./d/"), "/a/c/d");
        assert_eq!(resolve("/a", "/x//y"), "/x/y");
        assert_eq!(resolve("/", ".."), "/");
    }

    #[test]
    fn tail() {
        assert_eq!(tail_utf16("가나다", 2), "나다");
        assert_eq!(tail_utf16("ab", 5), "ab");
    }
}
