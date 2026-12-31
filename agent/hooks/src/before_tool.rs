//! 도구를 돌리기 전 판정. 결과 하나만 낸다: weekly-budget 의 멈춤이 먼저, 그다음 첫 거부, 그다음 ab-settle 의 입력 수정.
use crate::config::config;
use crate::util::{
    exec, home, home_str, is_dispatch, normalize, paseo_agent, path_regex, program, resolve, same_name, secret_name, str_at, strip_dir, truthy, unify,
};
use crate::{Call, Event, Question, Tool, Verdict, budget, data, guard, host, memref, turn_end};
use regex::{Regex, RegexBuilder};
use serde_json::{Value, json};
use std::sync::LazyLock;
use std::time::Duration;

type Hook = (&'static str, fn(&Event, &Call) -> Option<Verdict>);

/// 훅마다 자기가 볼 도구인지 먼저 고른다.
const HOOKS: &[Hook] = &[
    ("secret-guard", secret_guard),
    ("dispatch-guard", dispatch_guard),
    ("paseo-src-redirect", paseo_src_redirect),
    ("git-guard", git_guard),
    ("worktree-guard", worktree_guard),
    ("send-target-guard", send_target_guard),
    ("worktree-label", worktree_label),
    ("browser-guard", browser_guard),
    ("drawn-question", drawn_question),
    ("look-question", look_question),
    ("wait-guard", wait_guard),
    ("verify-guard", verify_guard),
    ("ab-reopen", ab_reopen),
    ("ab-settle", ab_settle),
];

pub fn run(event: &Event, call: &Call) -> Option<Verdict> {
    if let Some(reason) = guard("weekly-budget", event, || budget::check("")) {
        return Some(Verdict::Halt(reason));
    }
    guard("memory-ref", event, || memref::log(event, call));
    guard("routine-asked", event, || turn_end::mark_routine_asking(call));
    HOOKS.iter().find_map(|(name, hook)| guard(name, event, || hook(event, call)))
}

fn deny(reason: String) -> Option<Verdict> {
    Some(Verdict::Deny(reason))
}

/// 셸 명령. 셸 도구가 아니면 None.
fn shell(call: &Call) -> Option<&str> {
    match &call.tool {
        Tool::Shell(command) => Some(command),
        _ => None,
    }
}

// ---- dispatch-guard -------------------------------------------------------------------------
// 분배 세션(/dispatch 로 state/dispatch/<세션> 표식을 남긴 세션)이 직접 작업하지 못하게 막는다.
// - 편집: 계획 파일(dispatch/)·메모리·compact 메모(state/compact/*.notes.md)·스크래치패드 밖이면 거부
// - 내장 브라우저와 셸의 agent-browser: 거부 — 화면 검증은 작업 세션이 한다
//   단 탭 열기·이동은 통과 — 미리 반영 서버를 사용자에게 띄워 보여 주는 것은 분배 세션이 한다
// 서브에이전트의 도구 호출도 같은 세션으로 들어와 함께 막힌다.
// ponytail: 셸로 파일을 쓰는 것(sed -i, >)은 막지 않는다 — 정책 문구로만 막는다.
static AGENT_BROWSER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?-u:\b)agent-browser(?-u:\b)").unwrap());

fn dispatch_guard(event: &Event, call: &Call) -> Option<Verdict> {
    if !is_dispatch(&event.session) {
        return None;
    }
    let host = host();
    let route = format!(
        "그 PR 의 작업 세션에 메시지로 돌려보내세요(데스크톱 {}, paseo send_agent_prompt. 작업 세션이 끝났으면 같은 브랜치로 새 작업 세션). 해제는 /dispatch off.",
        host.send
    );
    let looks = match &call.tool {
        Tool::Browser { show_only } => !show_only,
        Tool::Shell(command) => AGENT_BROWSER.is_match(command),
        _ => false,
    };
    if looks {
        return deny(format!("분배 세션은 화면 검증을 하지 않습니다. {route}"));
    }
    let Tool::Edit(Some(path)) = &call.tool else { return None };
    let file = resolve(&event.cwd, path);
    let dir = regex::escape(&format!("{}/", normalize(&data("").to_string_lossy())));
    let allowed = [
        format!(r"^{dir}dispatch/"),
        format!(r"^{dir}{}/", host.memory),
        format!(r"^{dir}state/compact/[^/]+\.notes\.md$"), // precise-compact 메모
        host.scratch.replace("{tmp}", &regex::escape(&normalize(&std::env::temp_dir().to_string_lossy()))),
    ];
    if allowed.iter().any(|r| path_regex(r).is_match(&file)) {
        return None;
    }
    deny(format!(
        "분배 세션은 계획 파일({}/dispatch)·메모리·compact 메모·스크래치패드만 고칩니다({file}). 코드·문서 수정과 충돌 해결은 {route}",
        host.shown()
    ))
}

// ---- paseo-src-redirect ---------------------------------------------------------------------
// Paseo 앱 번들(app.asar 추출, Paseo.app/Contents 안의 빌드 js 검색·읽기)로 내부 코드를 보려는 Bash 를 막고, 소스 클론으로 돌려보낸다.
// 번들 추출은 auto mode 분류기가 [Undermining Oversight] 로 자주 거부하고, 번들은 압축된 빌드라 읽기도 어렵다.
// 같은 내용은 ~/.cache/paseo-src(getpaseo/paseo 전체 클론)에 설치 버전 태그로 있다.
// 번들 하위 경로(Contents/Resources·MacOS·Frameworks)가 든 명령만 본다. 분석 스크립트가 앱 폴더 이름 문자열만 쓰는 경우는 통과한다.
// 버전 확인(Info.plist), 목록 보기(ls·find), app-dist 를 정적 서버로 띄우는 것(http.server·agent-browser)은 소스로 대신할 수 없어 막지 않는다.
static APP: LazyLock<Regex> = LazyLock::new(|| {
    path_regex(if cfg!(windows) { r"Program(s|\\? Files( \(x86\))?)[/\\]+Paseo[/\\]+resources" } else { r"Paseo\.app/Contents/(Resources|MacOS|Frameworks)" })
});
static PLIST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"Paseo\.app/Contents/Info\.plist").unwrap());
static READ_TOOL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(^|[\s;&|(])(rg|grep|egrep|sed|awk|cat|strings|python3?|node|perl)\s").unwrap());
static SERVE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"http\.server|http-server|agent-browser").unwrap());
static ASAR: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"@electron/asar(?-u:\b)|(?-u:\b)asar (extract|list|extract-file)(?-u:\b)").unwrap()
});

/// 앱 번들이 있는 곳과 설치 버전을 보는 명령.
const APP_FILES: &str = if cfg!(windows) { "Programs\\Paseo\\resources" } else { "Paseo.app" };
const APP_VERSION: &str = if cfg!(windows) {
    "$(~/.local/bin/paseo.cmd --version)"
} else {
    "$(defaults read /Applications/Paseo.app/Contents/Info.plist CFBundleShortVersionString)"
};

fn paseo_src_redirect(_: &Event, call: &Call) -> Option<Verdict> {
    let cmd = shell(call)?;
    let app = APP.is_match(&PLIST.replace_all(cmd, ""));
    if !ASAR.is_match(cmd) && !(app && READ_TOOL.is_match(cmd) && !SERVE.is_match(cmd)) {
        return None;
    }
    deny(format!(
        "Paseo 앱 번들({APP_FILES} 안의 app.asar·빌드 js)을 풀거나 뒤지지 않습니다. 같은 코드가 ~/.cache/paseo-src(getpaseo/paseo 전체 클론)에 있습니다. \
         설치 버전 V={APP_VERSION}, 태그가 없으면 git -C ~/.cache/paseo-src fetch -q --tags origin. \
         검색은 git -C ~/.cache/paseo-src grep -n <패턴> v$V -- packages/, 파일은 git -C ~/.cache/paseo-src show v$V:<경로> 로 읽습니다."
    ))
}

// ---- git-guard ------------------------------------------------------------------------------
// 정규식으로 확실히 가릴 수 있는 금지 명령을 막는다(지침·작업 세션 정책의 문장 규칙을 기계로 옮긴 것).
// 셸:   force push(-f·--force·--force-with-lease·+refspec), --no-verify, gh pr merge --auto, ast-grep -U/--update-all,
//       여러 세션이 같이 쓰는 작업 트리(서비스 설정 폴더와 설정 sharedTrees)에서 경로 없는 git commit·git commit -a/--all, paseo archive,
//       서브에이전트의 git commit·git push·gh pr create/merge.
// 서브에이전트에 맡기기: 설명이 `[<subagent_type>] ` 로 시작하지 않으면 거부.
// 따옴표·heredoc 안 문자열(커밋 메시지 등)은 보지 않는다. 사용자가 명시 요청한 경우 명령 앞에 GIT_GUARD_OK=1 을 붙이면 통과한다.
const OVERRIDE: &str = "사용자가 이 작업을 명시적으로 요청했을 때만 명령 앞에 GIT_GUARD_OK=1 을 붙여 다시 실행합니다.";
static SEGMENT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"&&|\|\||[;|\n]").unwrap());
static HOME_VAR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\$(HOME(?-u:\b)|\{HOME\})").unwrap());
// 값을 모르는 폴더. `cd "$WT"`·`cd -`·`git -C "$WT"`.
static UNKNOWN_DIR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(cd|-C)[ \t]+(?:-|[^\s;|&]*\$[^\s;|&]*)([\s;|&)]|$)").unwrap());
static CD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^cd\s+(\S+)$").unwrap());
static FORCE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(-f|--force|--force-with-lease(=[^\n\r\x{2028}\x{2029}]*)?|--force-if-includes|-[a-zA-Z]*f[a-zA-Z]*)$").unwrap()
});
static REFSPEC: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\+\S").unwrap());
static ALL_FLAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^-[a-zA-Z]*a[a-zA-Z]*$").unwrap());
static OK_PREFIX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*GIT_GUARD_OK=1\s").unwrap());
static AGENT_PREFIX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\[[^\]]*\]\s*").unwrap());

fn skip_ws(s: &str, mut i: usize) -> usize {
    for c in s[i..].chars().take_while(|c| c.is_whitespace()) {
        i += c.len_utf8();
    }
    i
}

/// s[p..] 가 "<<" 로 시작할 때, JS 정규식 /<<-?\s*(['"]?)([A-Za-z_]\w*)\1[\s\S]*?\n\s*\2(?=\s|$)/ 이 p 에서 맞으면 끝 위치.
/// 정규식 엔진 대신 직접 찾는다(백트래킹 정규식은 수 MB heredoc 에서 한도를 넘는다). 따옴표가 없으면 JS 처럼 긴 이름부터 줄여 본다.
fn heredoc_end(s: &str, p: usize) -> Option<usize> {
    let b = s.as_bytes();
    let mut q = p + 2;
    if b.get(q) == Some(&b'-') {
        q += 1;
    }
    q = skip_ws(s, q);
    let quote = match b.get(q) {
        Some(&c @ (b'\'' | b'"')) => {
            q += 1;
            Some(c)
        }
        _ => None,
    };
    if !b.get(q).is_some_and(|c| c.is_ascii_alphabetic() || *c == b'_') {
        return None;
    }
    let mut w = q + 1;
    while b.get(w).is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_') {
        w += 1;
    }
    for wend in (q + 1..=w).rev() {
        let body = match quote {
            Some(c) if b.get(wend) == Some(&c) => wend + 1,
            Some(_) => continue,
            None => wend,
        };
        let word = &s[q..wend];
        let mut k = body;
        while let Some(off) = s[k..].find('\n') {
            let start = skip_ws(s, k + off + 1);
            if s[start..].starts_with(word) {
                let end = start + word.len();
                if s[end..].chars().next().is_none_or(char::is_whitespace) {
                    return Some(end);
                }
            }
            k += off + 1;
        }
    }
    None
}

/// heredoc 본문을 " " 로 바꾼다(JS replace(/…/g, ' ') 와 같은 순서로 왼쪽부터).
fn strip_heredocs(cmd: &str) -> String {
    let (mut out, mut last, mut i) = (String::new(), 0, 0);
    while let Some(off) = cmd[i..].find("<<") {
        let p = i + off;
        match heredoc_end(cmd, p) {
            Some(end) => {
                out.push_str(&cmd[last..p]);
                out.push(' ');
                (last, i) = (end, end);
            }
            None => i = p + 1,
        }
    }
    out.push_str(&cmd[last..]);
    out
}

pub fn strip(cmd: &str) -> String {
    strip_quotes(cmd, cfg!(windows).then_some(is_path_next))
}

/// strip 과 같되 `cd`·`git -C` 폴더를 따옴표·`\ `·`$HOME` 으로 적어도 경로로 남긴다.
fn strip_keeping_dirs(cmd: &str) -> String {
    // `cd ~/"a b"` 처럼 폴더 낱말의 중간에서 열린 따옴표도 벗긴다.
    let kept = strip_quotes(cmd, Some(|before| is_path_next(before) || is_dir_next(before.trim_end_matches(|c: char| !c.is_whitespace()))));
    // 모르는 폴더를 상대 경로로 풀면 앞에서 들른 트리 안으로 보인다. 어느 트리도 아닌 `/` 로 둔다.
    UNKNOWN_DIR.replace_all(&HOME_VAR.replace_all(&kept, "~"), "$1 /$2").into_owned()
}

fn strip_quotes(cmd: &str, keep: Option<fn(&str) -> bool>) -> String {
    // 줄 끝 `\` 이음은 한 줄로 본다(나눠 보면 `git push \` 다음 줄의 --force 를 놓치고 `-- 파일` 을 못 본다).
    let s = strip_heredocs(&cmd.replace("\\\n", " "));
    blank_quotes(&s, keep)
}

/// 따옴표 안을 왼쪽부터 짝지어 비운다. 종류별로 따로 치환하면 큰따옴표 안 아포스트로피(`"don't"`)에서 짝이 어긋난다.
/// keep 이 있으면 `\ ` 를 한 낱말로 잇고, keep(앞부분) 이 참인 자리의 따옴표는 비우지 않고 벗긴다.
fn blank_quotes(s: &str, keep: Option<fn(&str) -> bool>) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        let (close, escapes) = match c {
            '$' if chars.peek() == Some(&'\'') => {
                chars.next();
                ('\'', true)
            }
            '\'' => ('\'', false),
            '"' => ('"', true),
            '\\' if keep.is_some() && chars.peek() == Some(&' ') => {
                chars.next();
                out.push_str(KEPT_SPACE);
                continue;
            }
            '\\' => {
                out.push(c);
                if let Some(n) = chars.next() {
                    out.push(n);
                }
                continue;
            }
            _ => {
                out.push(c);
                continue;
            }
        };
        // 닫는 짝이 없으면 지우지 않고 그대로 둔다(예전 정규식처럼).
        let mut inner = String::new();
        let mut closed = false;
        while let Some(n) = chars.next() {
            if escapes && n == '\\' {
                inner.push(n);
                if let Some(e) = chars.next() {
                    inner.push(e);
                }
            } else if n == close {
                closed = true;
                break;
            } else {
                inner.push(n);
            }
        }
        if closed && keep.is_some_and(|keep| keep(&out)) && !inner.contains([';', '|', '&', '\n']) {
            out.push_str(&inner.replace(char::is_whitespace, KEPT_SPACE));
        } else if closed {
            out.push(close);
            out.push(close);
        } else {
            out.push(c);
            out.push_str(&inner);
        }
    }
    out
}

/// 따옴표를 벗기거나 `\ ` 로 적은 경로 안의 공백. expand 가 되돌린다.
const KEPT_SPACE: &str = "\u{1}";

/// 바로 다음 낱말이 명령(명령의 맨 앞)이나 폴더(`cd`·`git -C`)인가.
/// 공백이 든 경로(Windows 는 거의 모든 경로)는 따옴표 안에 있어, 비우면 무슨 명령이고 어느 레포인지 모른다.
fn is_path_next(before: &str) -> bool {
    before.trim_end_matches([' ', '\t']).chars().next_back().is_none_or(|c| "\n;|&(".contains(c)) || is_dir_next(before)
}

/// `cd`·`git -C` 와 공백으로 끝나는가.
fn is_dir_next(before: &str) -> bool {
    let word = before.trim_end();
    word.len() < before.len() && matches!(word.rsplit(|c: char| c.is_whitespace() || ";|&(".contains(c)).next(), Some("cd" | "-C"))
}

fn expand(p: &str) -> String {
    let p = p.replace(KEPT_SPACE, " ");
    match p.strip_prefix('~') {
        Some(rest) => normalize(&format!("{}/{rest}", home_str())),
        None => p,
    }
}

fn in_direct_repo(dir: &str) -> bool {
    let own = host().shown();
    config().shared_trees.iter().chain([&own]).map(|t| unify(&expand(t))).any(|r| same_name(dir, &r) || strip_dir(dir, &r).is_some())
}

/// git 전역 옵션을 건너뛰고 (하위 명령, 나머지 토큰, -C 경로) 를 돌려준다.
fn git_parts<'a>(tokens: &[&'a str], mut i: usize) -> (Option<&'a str>, Vec<&'a str>, Option<&'a str>) {
    let mut cdir = None;
    i += 1;
    while i < tokens.len() && tokens[i].starts_with('-') {
        if tokens[i] == "-C" {
            i += 1;
            cdir = tokens.get(i).copied();
        } else if tokens[i] == "-c" {
            i += 1;
        }
        i += 1;
    }
    (tokens.get(i).copied(), tokens.get(i + 1..).map(<[_]>::to_vec).unwrap_or_default(), cdir)
}

fn check_segment(seg: &str, cwd: &str, is_sub: bool) -> Option<String> {
    let tokens: Vec<&str> = seg.split_whitespace().collect();
    if let Some(g) = tokens.iter().position(|t| program(t) == "git") {
        let (sub, rest, cdir) = git_parts(&tokens, g);
        if sub == Some("push") {
            if is_sub {
                return Some("서브에이전트는 push 하지 않습니다. 메인 세션에 맡깁니다.".into());
            }
            if rest.iter().any(|t| FORCE.is_match(t)) {
                return Some(format!("force push 는 사용자가 명시적으로 요청할 때만 합니다. {OVERRIDE}"));
            }
            if rest.iter().any(|t| REFSPEC.is_match(t)) {
                return Some(format!("+refspec 은 force push 입니다. {OVERRIDE}"));
            }
            if rest.contains(&"--no-verify") {
                return Some(format!("--no-verify 는 사용자가 명시적으로 요청할 때만 씁니다. {OVERRIDE}"));
            }
        }
        if sub == Some("commit") {
            if is_sub {
                return Some("서브에이전트는 커밋하지 않습니다. 메인 세션에 맡깁니다.".into());
            }
            if rest.contains(&"--no-verify") {
                return Some(format!("--no-verify 는 사용자가 명시적으로 요청할 때만 씁니다. {OVERRIDE}"));
            }
            let dir = match cdir {
                Some(c) if !c.is_empty() => resolve(cwd, &expand(c)),
                _ => cwd.to_string(),
            };
            if in_direct_repo(&dir) {
                let dashdash = rest.iter().position(|t| *t == "--");
                let flags = &rest[..dashdash.unwrap_or(rest.len())];
                if flags.iter().any(|t| *t == "--all" || ALL_FLAG.is_match(t)) {
                    return Some("여러 세션이 같은 트리를 쓰므로 git commit -a/--all 은 쓰지 않습니다. git commit -m \"…\" -- <내 파일> 처럼 경로를 지정합니다.".into());
                }
                if dashdash.is_none_or(|d| d == rest.len() - 1) {
                    return Some("여러 세션이 같은 트리를 쓰므로 경로 없는 git commit 은 쓰지 않습니다. git commit -m \"…\" -- <내 파일> 처럼 경로를 지정합니다.".into());
                }
            }
        }
    }
    if let Some(gh) = tokens.iter().position(|t| program(t) == "gh") {
        if tokens.get(gh + 1) == Some(&"pr") {
            let sub = tokens.get(gh + 2).copied();
            if is_sub && matches!(sub, Some("create" | "merge")) {
                return Some("서브에이전트는 PR 을 만들거나 머지하지 않습니다. 메인 세션에 맡깁니다.".into());
            }
            if sub == Some("merge") && tokens.contains(&"--auto") {
                return Some(format!("auto-merge 설정은 사용자가 명시적으로 요청할 때만 합니다. {OVERRIDE}"));
            }
        }
    }
    if let Some(ag) = tokens.iter().position(|t| matches!(program(t).as_str(), "ast-grep" | "sg")) {
        if tokens[ag + 1..].iter().any(|t| *t == "-U" || *t == "--update-all") {
            return Some("ast-grep -U 일괄 적용은 사용자가 허용할 때만 씁니다. --rewrite 미리보기로 대상을 보고 Edit 로 적용합니다.".into());
        }
    }
    if let Some(pa) = tokens.iter().position(|t| program(t) == "paseo") {
        if tokens.get(pa + 1) == Some(&"archive") {
            return Some(format!("paseo archive 는 플러그인이 되살립니다. 세션 보관은 {} 도구로 합니다.", (host().paseo_tool)("session_archive")));
        }
    }
    None
}

fn git_check(event: &Event, call: &Call) -> Option<String> {
    let raw = match &call.tool {
        Tool::Delegate { agent, description } => {
            if description.starts_with(&format!("[{agent}] ")) {
                return None;
            }
            let rest = AGENT_PREFIX.replace(description, "");
            let rest = if rest.is_empty() { "할 일 요약" } else { &rest };
            return Some(format!("Agent description 은 `[{agent}] ` 로 시작합니다. 예: \"[{agent}] {rest}\""));
        }
        Tool::Shell(command) => command,
        _ => return None,
    };
    if OK_PREFIX.is_match(raw) {
        return None;
    }
    // 따옴표를 비우면 폴더를 몰라 cwd 의 트리로 본다. 따라간 폴더로만 판정하면 전에 막던 것이 통과하므로 어느 쪽이든 막으면 막는다.
    [strip(raw), strip_keeping_dirs(raw)].iter().find_map(|cmd| check_command_line(cmd, event))
}

/// cd <dir> && … 로 옮긴 뒤의 명령은 그 폴더 기준으로 본다.
fn check_command_line(cmd: &str, event: &Event) -> Option<String> {
    let mut dir = event.cwd.clone();
    for seg in SEGMENT.split(cmd) {
        if let Some(m) = CD.captures(seg.trim()) {
            dir = resolve(&dir, &expand(&m[1]));
            continue;
        }
        if let Some(reason) = check_segment(seg, &dir, event.subagent) {
            return Some(reason);
        }
    }
    None
}

fn git_guard(event: &Event, call: &Call) -> Option<Verdict> {
    git_check(event, call).map(Verdict::Deny)
}

// ---- worktree-guard -------------------------------------------------------------------------
// 제품 레포 원본 체크아웃(~/repos/<레포>, .git 이 폴더인 곳)의 파일을 고치지 못하게 막고 워크트리로 보낸다.
// 원본 체크아웃은 여러 세션이 함께 써서 변경이 섞이고, 커밋에 남의 변경이 들어간다. 워크트리(.git 이 파일)는 통과한다.
// 제외: 설정 editInPlace 의 레포(원본에서 직접 작업하거나 루틴이 커밋하는 레포), 레포 안 서비스 설정 폴더(로컬 설정과 워크트리),
//       git 이 무시하는 파일(개인 파일).
// 셸로 쓰는 것은 막지 않는다.
fn main_checkout(file: &str) -> Option<String> {
    let repos = format!("{}/repos", home_str());
    let after = strip_dir(file, &repos)?;
    let name = after.split('/').next().unwrap_or("");
    if config().edit_in_place.iter().any(|r| same_name(r, name)) {
        return None;
    }
    let root = format!("{repos}/{name}");
    let rel = file.get(root.len() + 1..).unwrap_or("");
    if strip_dir(rel, host().dir).is_some() {
        return None; // 워크트리(worktrees/…)도 여기서 빠진다
    }
    if !std::fs::metadata(format!("{root}/.git")).ok()?.is_dir() {
        return None;
    }
    let ignored = std::process::Command::new("git")
        .args(["-C", &root, "check-ignore", "-q", rel])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.code() == Some(0));
    if ignored { None } else { Some(root) }
}

fn worktree_guard(event: &Event, call: &Call) -> Option<Verdict> {
    let Tool::Edit(Some(path)) = &call.tool else { return None };
    let root = main_checkout(&resolve(&event.cwd, path))?;
    let host = host();
    deny(format!(
        "{root} 는 제품 레포 원본 체크아웃이라 여러 세션이 함께 씁니다. 편집은 워크트리에서 합니다: \
         `branch` 스킬로 origin/<base> 에서 {}/worktrees/<이름> 워크트리를 따고(또는 {}) 그 안의 같은 파일을 고칩니다.",
        host.dir, host.worktree
    ))
}

// ---- send-target-guard ----------------------------------------------------------------------
// Paseo send_agent_prompt 를 받을 수 없는 세션(보관됨, 작업 폴더가 사라짐)으로 보내면 막고 새 세션을 띄우게 한다.
// 이 도구는 이런 세션에도 deliveryStatus "queued" 로 성공을 돌려주고 실제 전달은 데몬에서 조용히 실패한다
// 판정을 못 하면(paseo 실패·예외) 통과한다.
fn paseo_json(args: &[&str]) -> Option<Value> {
    let paseo = home().join(if cfg!(windows) { ".local/bin/paseo.cmd" } else { ".local/bin/paseo" });
    serde_json::from_str(&exec(&paseo.to_string_lossy(), args, Duration::from_secs(3)).ok()?).ok()
}

/// 폴더는 남았는데 워크스페이스만 보관된 세션인가(사이드바에서 워크스페이스째 보관). 목록이 빠졌을 때 잘못 막지 않게 쉬는(closed) 세션만 본다.
/// 판정을 못 하면 None.
fn workspace_archived(agent_id: &str) -> Option<bool> {
    let listed = paseo_json(&["ls", "-a", "-g", "--json"])?;
    let listed = listed.as_array()?.iter().find(|a| str_at(a, "id") == Some(agent_id)).cloned();
    let Some(listed) = listed else { return Some(false) };
    if !truthy(listed.get("workspaceId")) || str_at(&listed, "status") != Some("closed") {
        return Some(false);
    }
    let ws = paseo_json(&["workspace", "ls", "--background", "--json"])?;
    Some(!ws.as_array()?.iter().any(|w| w.get("workspaceId") == listed.get("workspaceId")))
}

fn send_target_guard(_: &Event, call: &Call) -> Option<Verdict> {
    let Tool::Paseo(tool) = &call.tool else { return None };
    if tool != "send_agent_prompt" {
        return None;
    }
    let ti = &call.input;
    let agent_id = str_at(ti, "agentId").filter(|s| !s.is_empty())?;
    if truthy(ti.get("serverId")) {
        return None;
    }
    let agent = paseo_json(&["inspect", agent_id, "--json"])?;
    let cwd = str_at(&agent, "Cwd").filter(|s| !s.is_empty());
    let reason = if truthy(agent.get("Archived")) || truthy(agent.get("ArchivedAt")) {
        "보관된 세션입니다".to_string()
    } else if let Some(cwd) = cwd.filter(|c| !std::path::Path::new(c).exists()) {
        format!("작업 폴더({cwd})가 지워져 워크스페이스가 보관된 세션입니다(머지된 워크트리는 디스크 정리가 지움)")
    } else if workspace_archived(str_at(&agent, "Id").filter(|s| !s.is_empty()).unwrap_or(agent_id))? {
        "워크스페이스째 보관돼 사이드바에 보이지 않는 세션입니다".to_string()
    } else {
        return None;
    };
    deny(format!(
        "[send-target-guard] {agent_id} 는 {reason}. 메시지를 보내도 \"queued\" 로만 답하고 전달되지 않습니다. \
         끝난 세션을 살려 쓰지 말고 새 세션을 띄워 맡기세요(분배 세션은 dispatch 스킬 5절·10절 띄우기, 같은 PR 을 이어 고칠 일이면 그 브랜치로)."
    ))
}

// ---- worktree-label -------------------------------------------------------------------------
// 설정 worktreeLabels 의 레포에서 Paseo 최상위 세션이 워크트리를 만들 때(실제 작업 시작) 정해 둔 라벨(이슈 키 등)이 없으면 막고 설정한 글을 알린다.
// 대상 도구: Paseo create_workspace(isolation worktree), 서비스의 워크트리 도구, 셸의 git worktree add.
// 통과: 대상 레포 밖, 서브에이전트, Paseo 밖 세션, 하위 세션(paseo.parent-agent-id 라벨), 세션에 그 라벨이 있음. 판정을 못 하면(paseo·git 실패) 통과한다.
/// dir 이 든 git 레포(워크트리면 원본)의 폴더 이름.
fn repo_name(dir: &str) -> Option<String> {
    let common = exec("git", &["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"], Duration::from_secs(2)).ok()?;
    let root = std::path::Path::new(common.trim()).parent()?;
    Some(root.file_name()?.to_string_lossy().into_owned())
}

/// 워크트리를 만드는 호출이면 그 레포를 볼 폴더.
fn worktree_dir(event: &Event, call: &Call) -> Option<String> {
    let ti = &call.input;
    let cwd = event.cwd.clone();
    match &call.tool {
        Tool::MakeWorktree => Some(cwd),
        Tool::Paseo(tool) if tool == "create_workspace" => {
            if str_at(ti, "isolation") != Some("worktree") || truthy(ti.get("serverId")) {
                return None;
            }
            Some(str_at(ti, "path").filter(|s| !s.is_empty()).map(|p| resolve(&cwd, &expand(p))).unwrap_or(cwd))
        }
        Tool::Shell(command) => {
            let mut dir = cwd;
            for seg in SEGMENT.split(&strip(command)) {
                let seg = seg.trim();
                if let Some(m) = CD.captures(seg) {
                    dir = resolve(&dir, &expand(&m[1]));
                    continue;
                }
                let tokens: Vec<&str> = seg.split_whitespace().collect();
                let Some(g) = tokens.iter().position(|t| program(t) == "git") else { continue };
                let (sub, rest, cdir) = git_parts(&tokens, g);
                if sub == Some("worktree") && rest.first() == Some(&"add") {
                    return Some(match cdir {
                        Some(c) if !c.is_empty() => resolve(&dir, &expand(c)),
                        _ => dir,
                    });
                }
            }
            None
        }
        _ => None,
    }
}

fn worktree_label(event: &Event, call: &Call) -> Option<Verdict> {
    let rules = &config().worktree_labels;
    if rules.is_empty() || event.subagent {
        return None;
    }
    let me = paseo_agent()?;
    let repo = repo_name(&worktree_dir(event, call)?)?;
    let rule = rules.iter().find(|r| RegexBuilder::new(&r.repos).case_insensitive(cfg!(windows)).build().is_ok_and(|re| re.is_match(&repo)))?;
    let listed = paseo_json(&["ls", "-g", "--background", "--json"])?;
    let agent = listed.as_array()?.iter().find(|a| str_at(a, "id") == Some(me.as_str()))?;
    let labels = agent.get("labels");
    let label = |k: &str| labels.and_then(|l| l.get(k)).is_some_and(|v| truthy(Some(v)));
    if label(&rule.label) || label("paseo.parent-agent-id") {
        return None;
    }
    deny(rule.reason.replace("{repo}", &repo).replace("{agent}", &me))
}

// ---- drawn-question -------------------------------------------------------------------------
/// 화면·구조를 글자로 그린 질문은 늘 막고 HTML 시안으로 보낸다.
/// preview 는 고정폭 글로만 보이므로 코드 비교(``` 블록)일 때만 통과한다. 선 문자로 그린 그림은 어디에 있든 막는다.
static DRAWN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[├└┌┐┘┬┴┼│╭╮╰╯║╔╗╚╝]|──|\+--").unwrap());

fn questions(call: &Call) -> &[Question] {
    match &call.tool {
        Tool::Ask(questions) => questions,
        _ => &[],
    }
}

fn first_60(q: &Question) -> String {
    q.text.chars().take(60).collect()
}

fn drawn_question(_: &Event, call: &Call) -> Option<Verdict> {
    paseo_agent()?;
    let hit = questions(call).iter().find(|q| {
        DRAWN.is_match(&q.text)
            || q.choices.iter().any(|c| {
                let preview = c.preview.trim();
                (!preview.is_empty() && !preview.starts_with("```")) || [&c.label, &c.description, &c.preview].iter().any(|s| DRAWN.is_match(s))
            })
    })?;
    deny(format!(
        "[drawn-question] 「{}」 은 화면이나 구조를 글자로 그려 묻고 있습니다. 사용자는 이런 것을 항상 HTML 로 보기를 원합니다. \
         안마다 HTML 파일을 만들어(실제 화면의 색·글꼴·크기로) {} 의 paths 로 띄우고 턴을 마칩니다. \
         열려 있는 브라우저 화면의 모양이면 page_looks 를 씁니다. 그림이 필요 없는 질문이면 preview 를 빼고, 코드 비교면 preview 를 ``` 코드 블록으로 씁니다.",
        first_60(hit),
        host().load_paseo(&["design_pick"])
    ))
}

// ---- look-question --------------------------------------------------------------------------
/// 컴포넌트의 모양(variant·크기·색)을 글 선택지로 물으면 한 번 막고 진짜 컴포넌트를 보여 주는 카드로 보낸다.
/// 10분 안에 다시 물으면 통과한다(여러 화면 통일·스펙처럼 카드로 보일 수 없는 결정이 있다).
/// 근거: 두 주 동안 이런 질문은 모두 글로 물었고 component_playground 는 0회였다.
static LOOK_WHAT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"버튼|단추|뱃지|배지|칩|입력칸|검색창|토글|컴포넌트").unwrap());
static LOOK_OPTION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(solid|soft|outline|ghost|opaque|neutral|danger|primary|variant)\b|(^|\s)(2[0-9]|3[0-9]|4[0-9]|5[0-6])(px)?(\s|$|으로|로)|회색|빨강|빨간|파랑|파란|검정|초록|둥글|크게|작게").unwrap()
});
/// 카드로 보일 수 없거나 이미 보여 준 질문.
static LOOK_SKIP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"통일|화면마다|시안|스펙").unwrap());
const LOOK_AGAIN: Duration = Duration::from_secs(600);

fn look_question(_: &Event, call: &Call) -> Option<Verdict> {
    let agent = paseo_agent()?;
    if questions(call).is_empty() {
        return None;
    }
    let named = config().component_names.as_ref().and_then(|p| Regex::new(p).ok());
    let hit = questions(call).iter().find(|q| {
        (LOOK_WHAT.is_match(&q.text) || named.as_ref().is_some_and(|re| re.is_match(&q.text)))
            && !LOOK_SKIP.is_match(&q.text)
            && q.choices.iter().filter(|c| LOOK_OPTION.is_match(&c.label)).count() >= 2
    })?;
    let dir = data("state/look-question");
    let mark = dir.join(agent);
    let recent = std::fs::metadata(&mark).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|e| e < LOOK_AGAIN);
    if recent {
        return None;
    }
    // 표식을 남기지 못하면 다시 물어도 계속 막히므로 막지 않는다.
    std::fs::create_dir_all(&dir).ok()?;
    std::fs::write(&mark, "").ok()?;
    deny(format!(
        "[look-question] 「{}」 은 컴포넌트의 모양을 고르는 질문으로 보입니다. 글로는 모양이 보이지 않으니 진짜 컴포넌트를 보여 주고 고르게 합니다. \
         {} 로 불러 entry·exportName 과 compare(안마다 label·props)를 주면 나란히 그립니다(css·글꼴은 알아서 찾음). \
         열려 있는 화면 안에서 봐야 하면 page_looks 를 씁니다. \
         여러 화면의 값 통일, 스펙·작업 범위 결정, 이미 시안을 보여 준 것, React 컴포넌트가 아닌 것이면 같은 질문을 그대로 다시 부르세요(통과합니다).",
        first_60(hit),
        host().load_paseo(&["component_playground"])
    ))
}

// ---- secret-guard ---------------------------------------------------------------------------
// 시크릿 파일(.env·.env.*, AWS 자격증명, 개인키)의 내용이 화면에 나오는 호출을 막는다(지침 「보안·민감정보」). 설정을 읽지 않는다.
// 지침을 받지 않는 서브에이전트에도 걸린다. 한 번만 어겨도 되돌릴 수 없어 둔다.
// 서비스의 권한 규칙으로 읽기를 통째로 막지 않는 까닭은 워크트리로 옮기는 cp 와 키 이름만 보는 grep -o 까지 막히기 때문이다.
// 파일로 보내는 것(>), cp, --env-file, source 는 통과한다. 셸로 돌려 여는 것(sh -c, python)까지는 막지 못한다.
// 맥의 파일 시스템도 대소문자를 가리지 않아 `.ENV` 로 `.env` 가 열린다. 견본 이름은 맥에서 소문자만 통과시킨다(`.env.EXAMPLE` 은 전부터 막았다).
static SECRET_FILE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(^|/)(\.env(\.[\w.-]+)?|[^/]*key[^/]*\.pem|id_(rsa|ed25519|ecdsa)|\.aws/credentials)$").unwrap());
static SECRET_SAMPLE: LazyLock<Regex> = LazyLock::new(|| path_regex(r"\.(example|sample|template|dist)$"));
static KEY_ONLY_FLAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(-[A-Za-z]*[oclqL][A-Za-z]*|--(only-matching|count|quiet|files-with-matches))$").unwrap());

fn is_secret_file(path: &str) -> bool {
    let path = secret_name(path);
    SECRET_FILE.is_match(&path) && !SECRET_SAMPLE.is_match(&path)
}

/// 따옴표를 지키며 명령을 `;`·`&`·`|`·줄바꿈으로 나누고 낱말로 쪼갠다. 둘째 값은 표준 출력을 파일로 보내는지.
fn shell_segments(cmd: &str) -> Vec<(Vec<String>, bool)> {
    let (mut out, mut words, mut word, mut quote, mut to_file) = (vec![], vec![], String::new(), None, false);
    let mut chars = cmd.chars().peekable();
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some(q), _) if c == q => quote = None,
            (Some(_), _) => word.push(c),
            (None, '\'' | '"') => quote = Some(c),
            (None, '>') => {
                let stderr = word == "2";
                if stderr || word == "1" {
                    word.clear();
                }
                if chars.peek() == Some(&'&') {
                    chars.next(); // 2>&1 의 & 는 명령을 나누지 않는다
                } else if !stderr {
                    to_file = true;
                }
            }
            (None, ';' | '&' | '|' | '\n' | '(' | ')') => {
                words.push(std::mem::take(&mut word));
                out.push((std::mem::take(&mut words), std::mem::take(&mut to_file)));
            }
            (None, c) if c.is_whitespace() => words.push(std::mem::take(&mut word)),
            (None, c) => word.push(c),
        }
    }
    words.push(word);
    out.push((words, to_file));
    for (words, _) in &mut out {
        words.retain(|w| !w.is_empty());
    }
    out
}

fn prints_secret(words: &[String]) -> Option<&String> {
    let (cmd, args) = words.split_first()?;
    let args: Vec<&String> = args.iter().collect();
    // grep·rg·sed·awk 의 첫 인자는 파일이 아니라 패턴이다.
    let files = match program(unify(cmd).rsplit('/').next()?).as_str() {
        "cat" | "head" | "tail" | "less" | "more" | "bat" | "strings" | "xxd" | "od" | "nl" => &args[..],
        "grep" | "egrep" | "rg" if args.iter().any(|a| KEY_ONLY_FLAG.is_match(a)) => return None,
        "sed" | "awk" if args.iter().any(|a| a.contains("=.*") || a.starts_with("-F")) => return None,
        "grep" | "egrep" | "rg" | "sed" | "awk" => &args[args.iter().position(|a| !a.starts_with('-')).map_or(args.len(), |i| i + 1)..],
        "findstr" if cfg!(windows) => &args[..],
        _ => return None,
    };
    files.iter().copied().find(|f| is_secret_file(f))
}

fn secret_guard(_: &Event, call: &Call) -> Option<Verdict> {
    let found = match &call.tool {
        Tool::Shell(command) => {
            let cmd = strip_heredocs(&command.replace("\\\n", " "));
            shell_segments(&cmd).iter().filter(|(_, to_file)| !to_file).find_map(|(words, _)| prints_secret(words).cloned())?
        }
        Tool::Read(Some(path)) if is_secret_file(path) => path.clone(),
        _ => return None,
    };
    deny(format!(
        "[secret-guard] 시크릿 파일의 내용을 화면에 내지 않습니다({found}). 키 이름만 필요하면 `grep -oE '^[A-Za-z_]+=' <파일>`, \
         값으로 명령을 돌려야 하면 `--env-file` 이나 Paseo `secrets_run`, 값 자체가 필요하면 사용자에게 부탁합니다."
    ))
}

// ---- browser-guard --------------------------------------------------------------------------
// 메인 세션(서브에이전트가 아닌 호출)이 내장 브라우저로 화면을 읽거나 조작하지 못하게 막고 browser-tester·ui-verifier 로 보낸다.
// 스크린샷·스냅숏이 메인 컨텍스트에 남아 이후 모든 호출에서 다시 읽힌다(작업 세션 정책 4번).
// 사용자에게 탭을 열어 보여 주는 것(탭 목록·열기·닫기·이동, 미리보기 서버)은 통과한다.
// 사용자가 메인이 직접 하라고 명시하면 state/browser-ok/<세션> 을 만들면 그 세션은 통과한다.
fn browser_guard(event: &Event, call: &Call) -> Option<Verdict> {
    if event.subagent || !matches!(call.tool, Tool::Browser { show_only: false }) {
        return None;
    }
    let (tool, sid, dir) = (&call.name, &event.session, host().shown());
    if !sid.is_empty() && data("state/browser-ok").join(sid).exists() {
        return None;
    }
    deny(format!(
        "[browser-guard] 메인 세션은 내장 브라우저로 화면을 읽거나 조작하지 않습니다({tool}). 스크린샷·스냅숏이 메인 컨텍스트에 남습니다. \
         기능 확인은 browser-tester(3명령 이하면 Bash agent-browser), 육안 판단은 ui-verifier, 전·후 비교는 ui-diff 스킬, 고친 뒤 재확인은 {dir}/scripts/ab-probe.mjs 로 합니다. \
         탭 열기·이동으로 사용자에게 보여 주는 것은 됩니다. 사용자가 메인이 직접 하라고 명시했으면 `mkdir -p {dir}/state/browser-ok && touch {dir}/state/browser-ok/{sid}` 뒤 다시 부릅니다."
    ))
}

// ---- wait-guard -----------------------------------------------------------------------------
// 서버 기동·종료를 sleep 과 curl·lsof·nc 로 기다리는 Bash 를 막고 scripts/wait-ready.sh 한 번으로 보낸다.
// agent-browser 뒤 sleep 은 ab-settle 이 맡는다.
// 사용자가 허용했거나 서버 대기가 아니면 명령 앞에 WAIT_OK=1 을 붙이면 통과한다.
static SLEEP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?-u:\b)sleep\s+\d").unwrap());
static LOCAL_PROBE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?-u:\b)(curl|wget|lsof|nc)(?-u:\b)[^\n;&|]*(localhost|127\.0\.0\.1|0\.0\.0\.0|-iTCP|-i\s*:\d|:\d{4,5}(?-u:\b)|-z)").unwrap()
});

fn wait_guard(_: &Event, call: &Call) -> Option<Verdict> {
    let raw = shell(call)?;
    if raw.contains("WAIT_OK=1") || raw.contains("wait-ready.sh") || AGENT_BROWSER.is_match(raw) {
        return None;
    }
    let cmd = strip_heredocs(raw);
    if !SLEEP.is_match(&cmd) || !LOCAL_PROBE.is_match(&cmd) {
        return None;
    }
    let dir = host().shown();
    deny(format!(
        "[wait-guard] 서버 대기를 sleep·curl·lsof 로 하지 않습니다. 한 번에 기다리는 `{dir}/scripts/wait-ready.sh url <URL> [초]` \
         (또는 `port <포트>`, 끈 뒤 `free <포트>`)를 씁니다. 서버를 띄우는 명령은 run_in_background 로 따로 돌립니다. \
         서버 대기가 아니면 명령 앞에 WAIT_OK=1 을 붙여 다시 실행합니다."
    ))
}

// ---- verify-guard ---------------------------------------------------------------------------
// pnpm 워크스페이스에서 메인 세션이 lint·타입체크·테스트를 하나씩 돌리지 못하게 막고 scripts/verify.sh 한 번으로 보낸다(작업 세션 정책 1번).
// 서브에이전트는 통과한다.
// 통과: 고치기(--write·--fix·format), 테스트 파일·경로를 지정한 실행(TDD 반복), playwright, pnpm-workspace.yaml 이 없는 레포.
// 그 밖에 필요하면 명령 어디든 VERIFY_OK=1(`export VERIFY_OK=1;` 포함)을 두면 통과한다.
const CHECK_WORDS: &[&str] = &["check-types", "typecheck", "lint", "test", "vitest", "jest", "tsc", "eslint"];

fn check_command(tokens: &[&str]) -> bool {
    let Some(r) = tokens.iter().position(|t| matches!(program(t).as_str(), "pnpm" | "npm" | "npx" | "yarn" | "bunx" | "bun")) else { return false };
    let rest = &tokens[r + 1..];
    if rest.iter().any(|t| matches!(*t, "--write" | "--fix" | "format" | "playwright" | "--watch" | "-w" | "--update" | "-u")) {
        return false;
    }
    // 파일·경로를 지정한 실행은 한 파일 반복이라 통과한다.
    if rest.iter().any(|t| !t.starts_with('-') && (unify(t).contains('/') || t.contains(".test.") || t.contains(".spec."))) {
        return false;
    }
    let biome_check = rest.windows(2).any(|w| w[0] == "biome" && matches!(w[1], "check" | "lint" | "ci"));
    biome_check || rest.iter().any(|t| CHECK_WORDS.contains(t))
}

fn verify_guard(event: &Event, call: &Call) -> Option<Verdict> {
    if event.subagent {
        return None;
    }
    let raw = shell(call)?;
    if raw.contains("VERIFY_OK=1") || raw.contains("verify.sh") {
        return None;
    }
    let mut dir = event.cwd.clone();
    for seg in SEGMENT.split(&strip(raw)) {
        let seg = seg.trim();
        if let Some(m) = CD.captures(seg) {
            dir = resolve(&dir, &expand(&m[1]));
            continue;
        }
        let tokens: Vec<&str> = seg.split_whitespace().collect();
        if !check_command(&tokens) {
            continue;
        }
        let top = exec("git", &["-C", &dir, "rev-parse", "--show-toplevel"], Duration::from_secs(2)).ok()?;
        if !std::path::Path::new(&format!("{}/pnpm-workspace.yaml", top.trim())).exists() {
            return None;
        }
        return deny(format!(
            "[verify-guard] lint·check-types·test 는 하나씩 돌리지 않고 `{}/scripts/verify.sh <패키지>... [-- <스크립트>...]` 한 번으로 돌립니다 \
             (기본 check-types lint test 동시 실행, 레포 루트 스크립트는 패키지 자리에 `.`, 보고는 verify: 줄과 FAIL 에러 줄만). 고치기(--write·--fix)와 파일을 지정한 테스트는 막지 않습니다. \
             이 명령이 꼭 따로 필요하면 앞에 VERIFY_OK=1 을 붙여 다시 실행합니다.",
            host().shown()
        ));
    }
    None
}

// ---- ab-settle ------------------------------------------------------------------------------
// Bash 명령에서 agent-browser 명령 바로 뒤(`;`·`&&`·줄바꿈)의 `sleep N`(2초 이상)을 scripts/ab-settle.sh N 으로 바꾼다.
// ab-settle 은 화면이 조용해지면(DOM 변화·진행 중 fetch·XHR·새 리소스가 1.5초 없음) 끝나고, 늦어도 N초에 끝나 sleep 보다 길게 기다리지 않는다.
// 지침으로는 줄지 않아 명령을 바꾼다.
// 따옴표·heredoc 안(eval 의 JS 등)은 보지 않는다. 세션은 그 앞의 마지막 `--session <이름>` 을 넘기고, 없으면 AGENT_BROWSER_SESSION·default 를 쓴다.
// `--config <경로>` 도 넘긴다. 빼면 AGENT_BROWSER_CONFIG 의 설정으로 바뀌어, 따로 띄운 시험 세션이 사용자의 Paseo 브라우저 탭에 붙는다.
// 정해진 시간(타이머·애니메이션)을 기다릴 때는 `agent-browser wait <ms>` 를 쓰면 바뀌지 않는다. 입력을 바꿀 수 있으면(can_rewrite) 바꾸고, 아니면 거부하고 바꿀 곳을 알린다.
static SLEEP_STMT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*(sleep\s+(\d+(?:\.\d+)?))\s*$").unwrap());
static AB_FN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?:^|[\s;&|(])([A-Za-z_][\w-]*)\s*\(\)\s*\{[^}]*agent-browser").unwrap());
static SESSION: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"--session(?:\s+|=)(\S+)").unwrap());
static CONFIG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"--config(?:\s+|=)(\S+)").unwrap());

/// 따옴표 안·heredoc·\ 뒤 글자를 'x' 로 바꾼 같은 길이의 문자열. 바이트 위치가 원문과 같다.
fn mask(cmd: &str) -> Option<String> {
    let b = cmd.as_bytes();
    let mut out = b.to_vec();
    let fill = |from: usize, to: usize, out: &mut Vec<u8>| out[from..to.min(b.len())].fill(b'x');
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'\\' => {
                fill(i + 1, i + 2, &mut out);
                i += 2;
            }
            b'\'' => {
                let end = b[i + 1..].iter().position(|&c| c == b'\'').map_or(b.len(), |p| i + 1 + p);
                fill(i + 1, end, &mut out);
                i = end + 1;
            }
            b'"' => {
                let mut k = i + 1;
                while k < b.len() && b[k] != b'"' {
                    k += if b[k] == b'\\' { 2 } else { 1 };
                }
                fill(i + 1, k, &mut out);
                i = k + 1;
            }
            b'<' if cmd[i..].starts_with("<<") => match heredoc_end(cmd, i) {
                Some(end) => {
                    fill(i, end, &mut out);
                    i = end;
                }
                None => i += 2,
            },
            _ => i += 1,
        }
    }
    String::from_utf8(out).ok()
}

/// 가린 명령을 `&&`·`||`·`;`·줄바꿈·`&`(리다이렉션 `2>&1` 은 빼고)로 나눈 (시작, 끝, 앞 구분자).
fn statements(m: &str) -> Vec<(usize, usize, &'static str)> {
    let b = m.as_bytes();
    let (mut v, mut start, mut sep, mut i) = (Vec::new(), 0, "", 0);
    while i < b.len() {
        let (s, len) = match b[i] {
            b'&' if b.get(i + 1) == Some(&b'&') => ("&&", 2),
            b'|' if b.get(i + 1) == Some(&b'|') => ("||", 2),
            b';' => (";", 1),
            b'\n' => ("\n", 1),
            b'&' if i > 0 && b[i - 1] != b'>' && b.get(i + 1) != Some(&b'>') => ("&", 1),
            _ => {
                i += 1;
                continue;
            }
        };
        v.push((start, i, sep));
        (sep, i) = (s, i + len);
        start = i;
    }
    v.push((start, b.len(), sep));
    v
}

fn ab_settle(event: &Event, call: &Call) -> Option<Verdict> {
    let cmd = shell(call)?;
    if !cmd.contains("agent-browser") {
        return None;
    }
    let m = mask(cmd)?;
    let fns: Vec<&str> = AB_FN.captures_iter(&m).filter_map(|c| c.get(1)).map(|g| g.as_str()).collect();
    let runs_ab = |s: &str| {
        AGENT_BROWSER.is_match(s)
            || s.split_whitespace().find(|w| !matches!(*w, "do" | "then" | "else" | "{" | "(")).is_some_and(|w| fns.contains(&w))
    };
    let st = statements(&m);
    let settle = format!("{}/scripts/ab-settle.sh", host().shown());
    let mut edits = Vec::new();
    for k in 1..st.len() {
        let (s, e, sep) = st[k];
        let Some(c) = SLEEP_STMT.captures(&m[s..e]) else { continue };
        let secs: f64 = c[2].parse().ok()?;
        if !matches!(sep, ";" | "&&" | "\n") || secs < 2.0 || !runs_ab(&m[st[k - 1].0..st[k - 1].1]) {
            continue;
        }
        let last = |re: &Regex, flag: &str| {
            re.captures_iter(&m[..s]).last().and_then(|c| c.get(1)).map(|g| format!(" {flag} {}", &cmd[g.range()])).unwrap_or_default()
        };
        let r = c.get(1)?.range();
        edits.push((s + r.start..s + r.end, format!("{settle} {}{}", &c[2], last(&SESSION, "--session") + &last(&CONFIG, "--config"))));
    }
    if edits.is_empty() {
        return None;
    }
    // 입력을 바꿔도 다시 부르라고 한 턴을 돌려보내는 상태가 있다(서비스가 can_rewrite 로 알린다).
    // 같은 한 턴이면 거부하고 바꿀 곳을 알려, 그 세션이 이후 명령부터 ab-settle 을 직접 쓰게 한다.
    if !event.can_rewrite {
        let list: Vec<String> = edits.iter().map(|(r, rep)| format!("`{}` 대신 `{rep}`", &cmd[r.clone()])).collect();
        return deny(format!(
            "[ab-settle] agent-browser 바로 뒤 sleep 은 고정 대기라 쓰지 않습니다. {} 로 바꿔 다시 실행하세요. \
             ab-settle 은 화면이 1.5초 조용해지면(DOM·fetch·XHR) 끝나고 늦어도 적은 초에 끝납니다. 이후 명령에도 같은 식으로 씁니다. \
             타이머·애니메이션처럼 정해진 시간을 기다려야 하면 agent-browser wait <ms> 를 씁니다.",
            list.join(", ")
        ));
    }
    let mut command = cmd.to_string();
    for (range, rep) in edits.iter().rev() {
        command.replace_range(range.clone(), rep);
    }
    Some(Verdict::Rewrite {
        command,
        note: format!(
            "[ab-settle] agent-browser 뒤 sleep {}곳을 {settle} 로 바꿨습니다. 화면이 1.5초 조용해지면(DOM·fetch·XHR) 끝나고 늦어도 적은 초에 끝납니다. 타이머·애니메이션처럼 정해진 시간을 기다려야 하면 agent-browser wait <ms> 를 씁니다.",
            edits.len()
        ),
    })
}

// ---- ab-reopen ------------------------------------------------------------------------------
// 메인 세션(서브에이전트 아님)이 코드를 고친 뒤 이 세션에서 이미 연 URL 을 agent-browser 로 다시 열면 막고 scripts/ab-probe.mjs 로 보낸다.
// 고친 뒤 같은 화면을 다시 여는 것은 같은 확인을 되풀이하는 것이고, 프로브는 Bash 한 번에 그 확인을 하고 바뀐 값만 돌려준다.
// 상태는 state/ab-reopen/<세션>.json(고친 횟수, URL 마다 마지막으로 연 때의 고친 횟수). 브라우저를 연 세션만 고침을 센다.
// 편집 도구만 고침으로 센다(셸로 쓴 것은 모른다). 다른 값을 한 번만 보는 것이면 명령에 AB_PROBE_SKIP=1 을 넣어 통과하고, 막음·통과는 state/ab-reopen.jsonl 에 남는다.
static OPEN_URL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?-u:\b)(?:open|goto|navigate)\s+["']?((?:https?|file)://[^\s"'<>|;&)]+)"#).unwrap());
// 로그인·로그아웃 화면은 다시 로그인하려고 여는 것이라 확인 되풀이로 보지 않는다.
static AUTH_URL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)/(login|signin|sign-in|logout|auth)(?-u:\b)").unwrap());

fn reopen_log(sid: &str, url: &str, action: &str) {
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(data("state/ab-reopen.jsonl")) {
        let _ = writeln!(f, "{}", json!({ "at": chrono::Local::now().format("%Y-%m-%dT%H:%M:%S%z").to_string(), "session": sid, "url": url, "action": action }));
    }
}

fn ab_reopen(event: &Event, call: &Call) -> Option<Verdict> {
    let sid = event.session.as_str();
    let edit = matches!(call.tool, Tool::Edit(_));
    if event.subagent || sid.is_empty() || !(edit || matches!(call.tool, Tool::Shell(_))) {
        return None;
    }
    let dir = data("state/ab-reopen");
    let path = dir.join(format!("{sid}.json"));
    let mut st: Value = std::fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null);
    let save = |st: &Value| {
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(&path, st.to_string());
    };
    if edit {
        if st.is_object() {
            st["edits"] = json!(st["edits"].as_u64().unwrap_or(0) + 1);
            save(&st);
        }
        return None;
    }
    let cmd = shell(call)?;
    if !AGENT_BROWSER.is_match(cmd) {
        return None;
    }
    let urls: Vec<String> =
        OPEN_URL.captures_iter(cmd).map(|c| c[1].trim_end_matches('/').to_string()).filter(|u| !AUTH_URL.is_match(u)).collect();
    if urls.is_empty() {
        return None;
    }
    if !st.is_object() {
        st = json!({ "edits": 0, "urls": {} });
    }
    let edits = st["edits"].as_u64().unwrap_or(0);
    let again = urls.iter().find(|u| st["urls"][u.as_str()].as_u64().is_some_and(|at| at < edits)).cloned();
    if let Some(url) = &again {
        if !cmd.contains("AB_PROBE_SKIP=1") {
            reopen_log(sid, url, "deny");
            return deny(format!(
                "[ab-reopen] {url} 는 이 세션에서 고치기 전에 연 화면입니다. 고친 뒤 같은 확인을 다시 하는 것이면 프로브로 돌립니다: \
                 스크래치패드에 <이름>.probe.json(pages: name·url·actions, eval: 알고 싶은 값을 돌려주는 JS 식, viewports, state)을 쓰고 \
                 `{}/scripts/ab-probe.mjs <파일>` 로 실행합니다. 한 번에 모든 페이지·뷰포트를 확인하고 다음 실행부터는 바뀐 값만 출력합니다(형식은 그 파일 머리 주석). \
                 지난번과 다른 것을 한 번만 보는 것이면 명령 앞에 AB_PROBE_SKIP=1 을 붙입니다.",
                host().shown()
            ));
        }
        reopen_log(sid, url, "skip");
    }
    for u in &urls {
        st["urls"][u.as_str()] = json!(edits);
    }
    save(&st);
    None
}
