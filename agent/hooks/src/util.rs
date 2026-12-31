//! 훅들이 같이 쓰는 도우미. JS 원본의 의미(truthy, path.resolve, 정규식 \w·\b 는 ASCII)를 맞춘다.
#[cfg(windows)]
pub use crate::winpath::{program, secret_name, split_root, unify};
use regex::Regex;
use serde_json::Value;
use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[cfg(not(windows))]
pub fn home() -> PathBuf {
    PathBuf::from(std::env::var_os("HOME").unwrap_or_default())
}
/// HOME 은 Git Bash 가 준다. 앱이 바로 띄운 프로세스에는 없을 수 있다.
#[cfg(windows)]
pub fn home() -> PathBuf {
    let set = |name| std::env::var(name).ok().filter(|v| !v.is_empty());
    PathBuf::from(unify(&set("HOME").or_else(|| set("USERPROFILE")).unwrap_or_default()))
}

pub fn home_str() -> String {
    let home = home().to_string_lossy().into_owned();
    if cfg!(windows) { normalize(&home) } else { home }
}

// 경로를 한 가지 모양으로 적는 것. 맥·Linux 에서는 받은 그대로다(Windows 는 winpath.rs).
#[cfg(not(windows))]
pub fn unify(path: &str) -> String {
    path.into()
}
#[cfg(not(windows))]
pub fn split_root(path: &str) -> (&str, &str) {
    ("", path)
}
#[cfg(not(windows))]
pub fn secret_name(path: &str) -> String {
    path.into()
}
#[cfg(not(windows))]
pub fn program(token: &str) -> String {
    token.into()
}

/// 경로·파일 이름을 보는 정규식. Windows 는 대소문자를 가리지 않는다.
pub fn path_regex(pattern: &str) -> Regex {
    Regex::new(&format!("{}{pattern}", if cfg!(windows) { "(?i)" } else { "" })).unwrap()
}

/// 같은 파일 이름·경로인가. Windows 는 대소문자를 가리지 않는다.
pub fn same_name(a: &str, b: &str) -> bool {
    if cfg!(windows) { a.eq_ignore_ascii_case(b) } else { a == b }
}

/// dir 아래면 그 뒤의 경로.
pub fn strip_dir<'a>(path: &'a str, dir: &str) -> Option<&'a str> {
    let rest = path.get(dir.len()..)?.strip_prefix('/')?;
    same_name(&path[..dir.len()], dir).then_some(rest)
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

/// path.normalize 처럼 `.`·`..`·중복 `/` 를 없앤 절대 경로. 끝의 `/` 는 뺀다. Windows 에서는 `C:/a/b` 모양이다.
pub fn normalize(p: &str) -> String {
    let p = unify(p);
    let (root, rest) = split_root(&p);
    let mut parts: Vec<&str> = Vec::new();
    for c in rest.split('/') {
        match c {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(c),
        }
    }
    #[cfg(windows)]
    let parts = long_names(root, &parts);
    format!("{root}/{}", parts.join("/"))
}

/// 짧은 이름(`RUNNER~1`)을 긴 이름으로 바꾼다. 없는 파일은 그대로 둔다.
#[cfg(windows)]
fn long_names(root: &str, parts: &[&str]) -> Vec<String> {
    let mut dir = root.to_string();
    let mut out = Vec::new();
    for part in parts {
        let short = part.rsplit_once('~').is_some_and(|(_, n)| n.starts_with(|c: char| c.is_ascii_digit()));
        let long = if short { std::fs::canonicalize(format!("{dir}/{part}")).ok() } else { None };
        let name = long.as_deref().and_then(|p| p.file_name()).map_or(part.to_string(), |n| n.to_string_lossy().into_owned());
        dir = format!("{dir}/{name}");
        out.push(name);
    }
    out
}

/// path.resolve(base, p).
pub fn resolve(base: &str, p: &str) -> String {
    let (base, p) = (unify(base), unify(p));
    let absolute = |p: &str| split_root(p).1.starts_with('/');
    if absolute(&p) {
        // Windows 의 `/a` 는 base 가 있는 드라이브의 `/a` 다. 맥·Linux 에서는 뿌리가 늘 비어 있다.
        let drive = if split_root(&p).0.is_empty() { split_root(&base).0 } else { "" };
        return normalize(&format!("{drive}{p}"));
    }
    let base = if absolute(&base) {
        base
    } else {
        format!("{}/{base}", std::env::current_dir().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default())
    };
    // base 가 `/` 일 때 `//` 로 시작하면 Windows 에서 서버 이름으로 읽힌다.
    normalize(&format!("{}/{p}", base.trim_end_matches('/')))
}

pub fn cwd_string() -> String {
    std::env::current_dir().map(|d| unify(&d.to_string_lossy())).unwrap_or_else(|_| "/".into())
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
        assert_eq!(resolve("/aa/b", "../c/./d/"), "/aa/c/d");
        assert_eq!(resolve("/aa", "/xx//y"), "/xx/y");
        assert_eq!(resolve("/", ".."), "/");
    }

    #[test]
    fn under_dir() {
        assert_eq!(strip_dir("/a/b/c", "/a/b"), Some("c"));
        assert_eq!(strip_dir("/a/bc", "/a/b"), None);
        assert_eq!(strip_dir("/a/b", "/a/b"), None);
        assert_eq!(strip_dir("/가/나", "/a"), None);
    }

    #[cfg(windows)]
    #[test]
    fn windows_paths() {
        assert_eq!(resolve(r"C:\a", r"..\b\.\c"), "C:/b/c");
        assert_eq!(resolve("/", "/d/x/"), "D:/x");
        assert_eq!(resolve(r"C:\a", "/xx"), "C:/xx");
        assert_eq!(resolve(r"C:\a", r"d:\x\..\.."), "D:/");
        assert_eq!(normalize(r"\\srv\share\x"), "//srv/share/x");
        assert_eq!(strip_dir("C:/Work/A/x", "c:/work/a"), Some("x"));
    }

    #[test]
    fn tail() {
        assert_eq!(tail_utf16("가나다", 2), "나다");
        assert_eq!(tail_utf16("ab", 5), "ab");
    }
}
