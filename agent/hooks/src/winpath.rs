//! Windows 경로를 판정에 쓰는 한 가지 모양(`C:/a/b`)으로 바꾼다. 맥에서도 테스트할 수 있게 파일은 보지 않는다.

/// `C:\a`·`c:/a`·Git Bash 의 `/c/a`·`\\?\C:\a` 를 모두 `C:/a` 로 적는다. 대소문자는 드라이브만 맞춘다.
pub fn unify(path: &str) -> String {
    let path = path.replace('\\', "/");
    let path = match path.strip_prefix("//?/").or_else(|| path.strip_prefix("//./")) {
        Some(rest) if rest.get(..4).is_some_and(|s| s.eq_ignore_ascii_case("UNC/")) => format!("//{}", &rest[4..]),
        Some(rest) => rest.to_string(),
        None => path,
    };
    match path.as_bytes() {
        [drive, b':', ..] | [b'/', drive] | [b'/', drive, b'/', ..] if drive.is_ascii_alphabetic() => {
            format!("{}:{}", drive.to_ascii_uppercase() as char, &path[2..])
        }
        _ => path,
    }
}

/// unify 한 경로를 (뿌리, 나머지)로 나눈다. 뿌리는 드라이브(`C:`)이고, `//서버/공유` 는 `/`, 그 밖은 비어 있다.
pub fn split_root(path: &str) -> (&str, &str) {
    match path.as_bytes() {
        [drive, b':', ..] if drive.is_ascii_alphabetic() => (&path[..2], if path.len() == 2 { "/" } else { &path[2..] }),
        [b'/', b'/', ..] => path.split_at(1),
        _ => ("", path),
    }
}

/// 시크릿 파일인지 볼 이름. Windows 는 `.env::$DATA`·`.env.`·`C:.env` 로도 `.env` 를 연다.
pub fn secret_name(path: &str) -> String {
    let path = unify(path);
    let path = path.split_once("::").map_or(path.as_str(), |(file, _)| file);
    path.trim_end_matches(['.', ' ']).replace(':', "/")
}

/// 명령 이름. `git.exe`·`Paseo.CMD`·`~/.local/bin/paseo.cmd` 도 같은 명령이다. `A=/x/git` 은 명령이 아니라 변수다.
pub fn program(token: &str) -> String {
    if token.contains('=') {
        return token.into();
    }
    let token = unify(token).to_ascii_lowercase();
    let token = token.rsplit('/').next().unwrap_or("");
    [".exe", ".cmd", ".bat", ".com"].iter().find_map(|ext| token.strip_suffix(ext)).unwrap_or(token).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_shape() {
        for path in [r"C:\a\b", "c:/a/b", "/c/a/b", r"\\?\C:\a\b", r"c:\a/b"] {
            assert_eq!(unify(path), "C:/a/b", "{path}");
        }
        assert_eq!(unify("/c"), "C:");
        assert_eq!(unify("/cat/a"), "/cat/a");
        assert_eq!(unify(r"\\?\UNC\srv\share"), "//srv/share");
        assert_eq!(unify(r"src\가.ts"), "src/가.ts");
    }

    #[test]
    fn root() {
        assert_eq!(split_root("C:/a"), ("C:", "/a"));
        assert_eq!(split_root("C:"), ("C:", "/"));
        assert_eq!(split_root("//srv/share"), ("/", "/srv/share"));
        assert_eq!(split_root("/a"), ("", "/a"));
        assert_eq!(split_root("a/b"), ("", "a/b"));
    }

    #[test]
    fn other_names_of_one_file() {
        for path in [".env", ".env::$DATA", ".env.", ".env ", r"x\.env"] {
            assert!(secret_name(path).ends_with(".env"), "{path}");
        }
        assert_eq!(secret_name("C:.env"), "C/.env");
        assert_eq!(program("Git.EXE"), "git");
        assert_eq!(program("paseo.cmd"), "paseo");
        assert_eq!(program("cat"), "cat");
        assert_eq!(program(r"C:\Git\cmd\git.exe"), "git");
        assert_eq!(program("A=/x/git"), "A=/x/git");
    }
}
