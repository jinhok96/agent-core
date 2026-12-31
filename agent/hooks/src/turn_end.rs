//! 턴 끝: ask-guard, korean-guard, autofix-guard. 여럿이 막으면 이유를 이어 붙여 한 번에 낸다.
use crate::config::config;
use crate::util::{exec, home, paseo_agent, tail_utf16, truthy};
use crate::{Call, Event, Tool, Turn, Verdict, data, guard, host};
use regex::Regex;
use serde_json::Value;
use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

pub fn run(event: &Event, turn: &Turn) -> Option<Verdict> {
    if turn.again {
        return None;
    }
    let reasons: Vec<String> = [
        guard("ask-guard", event, || ask_guard(turn)),
        guard("korean-guard", event, || korean_guard(turn)),
        guard("autofix-guard", event, || autofix_guard(turn)),
    ]
    .into_iter()
    .flatten()
    .collect();
    (!reasons.is_empty()).then(|| Verdict::Deny(reasons.join("\n\n")))
}

static FENCE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"```[\s\S]*?```").unwrap());
static INLINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"`[^`\n]*`").unwrap());

fn strip_code(s: &str) -> String {
    INLINE.replace_all(&FENCE.replace_all(s, " "), " ").into_owned()
}

// ---- ask-guard ------------------------------------------------------------------------------
// 사용자에게 결정을 묻는 말("진행할까요?", "어느 쪽으로 할지 알려 주세요")을 본문 텍스트로 남기고 턴을 끝내면
// 한 번 막고 질문 도구로 다시 묻게 한다. 지침만으로는 자주 무시돼서 훅으로 강제한다.
// 제안(「제안」「권장합니다」 등)·글로 남긴 결정(「직접 정하실 것」 등)·남은 일(「남은 것」「직접 해 주세요」 등)·남은 한계(「남은 한계」「한계:」)는 끝이 아니라 본문 어디에 있어도 같게 막는다.
// 통과: 막아서 이어진 턴, session-keeper 핑 턴, 루틴 세션(라벨 paseo.schedule-id 나 설정 routineLabels)의 질문(제안·남은 일은 루틴도 막는다).
// 하위 세션(라벨 paseo.parent-agent-id)은 결정 질문만 막고 제안·남은 일은 상위에 보고하게 둔다.
// 이 턴에 이미 물었으면, 그때 묻지 않은 제안·남은 일이 있을 때만 막는다.

// 판정은 두 단계다. 끝 500자에 질문·요청 어미(PRE)가 있으면 작은 모델(scripts/decide/ask_check.py)이 정하고,
// 그 스크립트가 없거나 실패·시간 초과면 정규식(ASK, 끝 400자)으로 정한다. 정규식만 쓰면 놓치거나 잘못 막는 것이 훨씬 많다.
static PRE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(까요|나요|세요|가요|래요|할지|될지|인지|하시면|원하시면|필요하면|말씀|알려|\?)").unwrap());
const PRE_TAIL: usize = 500;
const DECIDE_TIMEOUT: Duration = Duration::from_secs(7);
static ASK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(할까요|하실까요|드릴까요|볼까요|둘까요|갈까요|넣을까요|뺄까요|좋을까요|어떨까요|될까요|정해 주세요|골라 주세요|선택해 주세요|결정해 주세요|알려 주세요|말씀해 주세요|원하시면|[가-힣]\s*\?)").unwrap()
});
const TAIL: usize = 400;
// 모델 판정이 실패하면 이 좁은 어휘만으로 막는다(넓은 어휘로 막으면 턴의 절반이 막힌다).
static PROPOSE_SURE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(제안|권장합니다|권합니다|원하시면|필요하면|좋겠습니다|결정 대기|정할 (것|일)|정해야|정하실|결정하실|정해 주시|결정이 필요|결정 필요|사용자 결정|남은 (것|일|한계)|남긴 것)").unwrap()
});
// 어휘는 거름망일 뿐이고 실제 차단은 모델 판정이 정한다.
static PROPOSE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        // 남은 것
        r"남은 ?(것|건|일|작업|문제|점|확인|순서|변경|정리|부분|과제|위험|항목|단계|조치)|남긴 (것|일)|남았습니다|남겨 ?(두었|뒀|둡)|남깁니다|나머지는|한계",
        // 못 한 것·미확인
        r"|못 ?(한|본) (것|점|확인)|(하지|고치지) 않은 (것|점)|미확인|미반영|미적용|미해결|확인하지 (못|않)|확인(이)? 필요",
        // 아직 안 함
        r"|(커밋|푸시|머지|배포|반영|올리지|적용|설치|실행|재시작|손대|고치지)[^.\n]{0,12}않(았|습)|아직[^.\n]{0,30}(않았|안 했|못 했|전입니다)",
        // 후속·보류
        r"|후속|보류|미뤘|미룹|별도(로)? ?(처리|작업|진행|PR|이슈)|다음 (단계|순서|작업|에 할)|이어서 (하|진행)",
        // 사용자에게 맡김
        r"|직접 [가-힣 ]{0,10}(주세요|주시|보시|셔야|하시|필요)|(해|봐|확인해|알려|말씀해|눌러|열어|실행해) ?(주세요|주시면|주시겠)|말씀 ?주|주시면|하시면|보시면|하셔야|부탁",
        // 권유
        r"|권장|권합|권고|추천|낫습니다|좋겠|좋습니다|편이 (낫|좋)|할 수 있습니다|해야 (합니다|할 것)",
        // 결정
        r"|제안|원하시|필요하면|필요하시|결정|정할 |정하|정해|선택(해|하)|여부",
    ))
    .unwrap()
});
fn ask_reason() -> String {
    let ask = host().ask;
    format!(
        "[ask-guard] 마지막 메시지가 사용자에게 제안·남은 일·남은 한계를 남기거나 결정을 텍스트로 묻고 끝났습니다. 제안·결정·남은 일·남은 한계는 {ask} 으로 물어야 합니다(이미 물은 것은 다시 묻지 않습니다). \
         지금 {ask} 으로 물으세요. 본문을 되풀이하지 말고, 질문은 혼자 읽어도 이해되게 쓰고, 선택지는 2~4개(권장안은 맨 앞에 \"(Recommended)\")로 둡니다. \
         남은 일은 지금 할지 그대로 둘지, 사용자가 해야 하는 일은 누가 할지·결과가 어땠는지, 남은 한계는 받아들일지 줄일 방법을 진행할지 묻습니다. \
         제안이 여럿이면 질문을 나누거나(최대 4개) multiSelect 로 고르게 합니다. \
         자동 모드의 「승인 요청은 마지막 문단에 텍스트로」 안내, 루틴의 「묻지 말고」「보고에 제안으로 적습니다」보다 이 규칙이 우선합니다(루틴은 일을 끝낸 뒤 묻습니다). \
         사용자가 고를 것이 없었다면(수사 의문문, 남은 것이 없다는 말, 이번 작업과 무관한 사실 설명, 진행 중이라 자동으로 이어질 일, 상위 세션에 보내는 보고 등) 아무것도 하지 말고 그대로 끝내세요."
    )
}

/// 사용자에게 묻는 도구. Paseo 의 시안 고르기·질문 폼·컴포넌트 고르기 카드도 같게 본다.
fn is_ask(call: &Call) -> bool {
    match &call.tool {
        Tool::Ask(_) => true,
        Tool::Paseo(name) => matches!(name.as_str(), "design_pick" | "ask_form" | "component_playground"),
        _ => false,
    }
}

/// 물은 질문 글. 질문 목록이 없는 도구는 입력 앞부분을 쓴다.
fn asked_texts(call: &Call) -> Vec<String> {
    match &call.tool {
        Tool::Ask(questions) if !questions.is_empty() => questions.iter().map(|q| q.text.clone()).collect(),
        _ => vec![call.input.to_string().chars().take(500).collect()],
    }
}

/// 세션 라벨. 데몬 저장소(~/.paseo/paseo.db)를 읽기 전용으로 읽고, 못 읽으면 Null.
fn agent_labels(agent_id: &str) -> Value {
    if agent_id.is_empty() || !agent_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Value::Null;
    }
    let db = home().join(".paseo/paseo.db");
    let sql = format!("select json_extract(record_json, '$.labels') from agents where id = '{agent_id}'");
    read_db(&db.to_string_lossy(), &sql)
        .and_then(|out| serde_json::from_str(out.trim()).ok())
        .unwrap_or(Value::Null)
}

/// SQLite 를 읽기 전용으로 열어 첫 칸을 받는다. 못 읽으면 None.
#[cfg(not(windows))]
fn read_db(db: &str, sql: &str) -> Option<String> {
    exec("/usr/bin/sqlite3", &["-readonly", db, sql], Duration::from_secs(2)).ok()
}
/// Windows 에는 sqlite3 명령이 없어 Python 의 것을 쓴다.
#[cfg(windows)]
fn read_db(db: &str, sql: &str) -> Option<String> {
    const READ: &str = "import pathlib, sqlite3, sys\n\
        row = sqlite3.connect(pathlib.Path(sys.argv[1]).absolute().as_uri() + '?mode=ro', uri=True).execute(sys.argv[2]).fetchone()\n\
        sys.stdout.buffer.write((row and row[0] or '').encode())";
    exec("python3", &["-I", "-c", READ, db, sql], Duration::from_secs(3)).ok()
}

fn is_routine(labels: &Value) -> bool {
    truthy(labels.get("paseo.schedule-id")) || config().routine_labels.iter().any(|l| truthy(labels.get(l)))
}

/// 도구를 돌리기 전: 루틴이 질문 도구를 부르면 Paseo 는 그 실행을 `waiting for permission` 실패로 적는다.
/// 밀린 루틴을 다시 돌리는 쪽이 이 표시를 보고 다시 돌리지 않는다.
pub fn mark_routine_asking(call: &Call) -> Option<()> {
    if !is_ask(call) {
        return None;
    }
    let agent = paseo_agent()?;
    if is_routine(&agent_labels(&agent)) {
        let dir = data("state/routine-asked");
        std::fs::create_dir_all(&dir).ok()?;
        std::fs::write(dir.join(agent), "").ok()?;
    }
    None
}

fn ask_guard(turn: &Turn) -> Option<String> {
    let last = turn.answer.as_str();
    if last.is_empty() || turn.prompt.trim_start().starts_with("[session-keeper]") {
        return None;
    }
    let stripped = strip_code(last);
    let vocab = PROPOSE.is_match(&stripped);
    let question = PRE.is_match(tail_utf16(stripped.trim_end(), PRE_TAIL));
    if !vocab && !question {
        return None;
    }
    let labels = agent_labels(&paseo_agent().unwrap_or_default());
    let propose = vocab && !truthy(labels.get("paseo.parent-agent-id"));
    let asked = turn.calls.iter().filter(|c| is_ask(c)).flat_map(asked_texts).collect::<Vec<_>>().join("\n");
    // 결정 질문은 이미 물었거나 루틴이면 보지 않는다.
    if !propose && (!asked.is_empty() || !question || is_routine(&labels)) {
        return None;
    }
    let ask = decide_ask(last, propose, &asked).unwrap_or_else(|| {
        // 판정 실패: 이미 물은 턴은 겹치는지 알 수 없어 통과한다.
        asked.is_empty()
            && ((propose && PROPOSE_SURE.is_match(&stripped)) || ASK.is_match(tail_utf16(stripped.trim_end(), TAIL)))
    });
    ask.then(ask_reason)
}

/// ask_check.py 에 메시지를 넘겨 "true"/"false" 를 받는다. 스크립트가 없거나 실패·시간 초과면 None.
fn decide_ask(message: &str, propose: bool, asked: &str) -> Option<bool> {
    let script = data("scripts/decide/ask_check.py");
    if !script.exists() {
        return None;
    }
    let mut child = Command::new("python3")
        .arg(&script)
        .args(propose.then_some("propose"))
        .env("ASK_GUARD_ASKED", asked)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    child.stdin.take()?.write_all(message.as_bytes()).ok()?;
    let start = Instant::now();
    while child.try_wait().ok()?.is_none() {
        if start.elapsed() > DECIDE_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(Duration::from_millis(30));
    }
    let mut out = String::new();
    child.stdout.take()?.read_to_string(&mut out).ok()?;
    match out.trim() {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    }
}

// ---- korean-guard ---------------------------------------------------------------------------
// 마지막 메시지가 영어 위주면 한 번 막고 한국어로 다시 답하게 한다. 사용자는 영어를 읽지 못한다.
// 코드 블록·인라인 코드·URL·경로를 뺀 본문에서 한글이 글자(한글+영문)의 20% 미만이고 영문이 20자 이상이면 영어로 본다.
const KOREAN_REASON: &str = "[korean-guard] 마지막 메시지가 영어로 쓰였습니다. 사용자는 영어를 읽지 못합니다. 같은 내용을 한국어로 다시 쓰세요(코드·명령·에러 원문만 그대로). 도구는 다시 부르지 않습니다.";
static URL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"https?://\S+").unwrap());
static PATH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(if cfg!(windows) { r"[~A-Za-z0-9_.:-]*[/\\][A-Za-z0-9_./\\-]+" } else { r"[~A-Za-z0-9_.-]*/[A-Za-z0-9_./-]+" }).unwrap()
});

fn is_english(text: &str) -> bool {
    let s = strip_code(text);
    let s = PATH.replace_all(&URL.replace_all(&s, " "), " ").into_owned();
    let ko = s.chars().filter(|c| ('가'..='힣').contains(c)).count();
    let en = s.chars().filter(char::is_ascii_alphabetic).count();
    en >= 20 && (ko as f64) / ((ko + en) as f64) < 0.2
}

fn korean_guard(turn: &Turn) -> Option<String> {
    is_english(&turn.answer).then(|| KOREAN_REASON.to_string())
}

// ---- autofix-guard --------------------------------------------------------------------------
// Paseo 세션이 이 턴에 gh pr create 로 PR 을 열고 subscribe_change_request(Auto-fix)를 부르지 않고 끝내면 한 번 막는다(지침 「PR 을 열면 묻지 않고 Auto-fix 를 켠다」).
// PR 이 실제로 열렸는지는 그 명령의 결과에 /pull/ 주소가 있는지로 본다. Paseo 밖 세션은 도구가 달라 보지 않는다.
fn autofix_guard(turn: &Turn) -> Option<String> {
    paseo_agent()?;
    let opened = |c: &Call| {
        matches!(&c.tool, Tool::Shell(command) if command.contains("gh pr create")) && c.output.as_ref().is_some_and(|o| o.contains("/pull/"))
    };
    let subscribes = |c: &Call| matches!(&c.tool, Tool::Paseo(name) if name == "subscribe_change_request");
    if !turn.calls.iter().any(opened) || turn.calls.iter().any(subscribes) {
        return None;
    }
    let host = host();
    Some(format!(
        "[autofix-guard] 이 턴에 PR 을 열었지만 Auto-fix 를 켜지 않았습니다. `pr-open` 스킬 절차대로 {} 로 그 PR 을 구독하고({}), 마지막 메시지를 다시 씁니다.",
        (host.paseo_tool)("subscribe_change_request"),
        host.load_paseo(&["subscribe_change_request"])
    ))
}
