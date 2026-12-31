//! 사용자 입력: weekly-budget(막으면 그것만 낸다), 답변 문체 안내, tool-hints, child-inbox.
use crate::config::{Hint, config};
use crate::util::paseo_agent;
use crate::{Event, Verdict, budget, data, guard, host};
use regex::Regex;
use serde_json::json;
use std::io::Write;

pub fn run(event: &Event, prompt: &str) -> Option<Verdict> {
    if let Some(reason) = guard("weekly-budget", event, || budget::check(prompt)) {
        return Some(Verdict::Deny(reason));
    }
    let mut out =
        format!("답변·생각 요약·도구 설명 칸은 한국어로(코드·명령·에러 원문 제외), 결론부터 짧게 ~습니다체로({} 「답변 문체」).\n", host().doc);
    if let Some(hints) = guard("tool-hints", event, || tool_hints(prompt)) {
        out.push_str(&hints);
    }
    if let Some(inbox) = guard("child-inbox", event, child_inbox) {
        out.push_str(&inbox);
    }
    Some(Verdict::Context(out))
}

/// dispatch-board 플러그인(server/child-relay.ts)이 쌓은 「하위 세션 직접 입력」을
/// 이 Paseo 에이전트(상위 세션)의 프롬프트에 한 번 넣고 비운다. 없으면 아무것도 내지 않는다.
fn child_inbox() -> Option<String> {
    let agent = paseo_agent()?;
    let f = data(&format!("state/child-inbox/{agent}.md"));
    if std::fs::metadata(&f).ok()?.len() == 0 {
        return None;
    }
    let t = f.with_extension(format!("md.{}", std::process::id()));
    std::fs::rename(&f, &t).ok()?;
    let body = std::fs::read(&t).unwrap_or_default();
    let _ = std::fs::remove_file(&t);
    Some(format!(
        "[하위 세션 직접 입력] 사용자가 하위 세션에 직접 보낸 지시·답입니다(플러그인 자동 전달). 계획·결정에 영향이 있으면 반영하고, 같은 것을 사용자에게 다시 묻지 않습니다.\n{}",
        String::from_utf8_lossy(&body)
    ))
}

/// 사용자 입력 단서 → 그 일을 하는 Paseo 플러그인 도구. 도구는 이름만 보이고 설명이 안 보여서,
/// 단서가 있는 턴에만 도구 이름과 불러오는 방법을 한 줄씩 넣는다(상시 프롬프트는 늘리지 않는다).
/// 넓은 낱말(카드·시안·보관·날짜)은 화면·기능 개발 이야기에 걸려서, 동작을 요청하는 표현으로 좁혔다.
/// 프로필 플러그인의 도구는 설정 hints 로 더한다. 이름이 같으면 그 자리의 것을 바꾼다.
const HINTS: &[(&str, &str, &str)] = &[
    (r"메모장|메모([^리]|$)|노트(에|를|로|장)", "메모장", "notes_search,notes_read,notes_list,notes_write"),
    (r"카드(를|로)? ?(추가|만들|등록|옮|발행|올려|넣어)|백로그|할 ?일(에|로|칸)|작업 ?보드", "작업 보드", "board_list,board_add,board_update,board_start"),
    (r"사용 ?리뷰|Paseo 사용 ?(기록|패턴)", "Paseo 사용 리뷰", "usage_review_list,usage_review_decide,usage_review_comment"),
    (r"코멘트 ?(도 )?(업데이트|남겨|달아)|(진행|보류|제외)(로|으로)? ?(처리|바꿔|결정)|일단 보류", "리뷰 결정·코멘트", "usage_review_decide,usage_review_comment"),
    (r"시크릿|API ?키|토큰 (값|넣)|비밀번호|자격 ?증명|(테스트|관리자|회원) ?계정|로그인(해서|한 뒤|하고)", "시크릿", "secrets_list,secrets_run"),
    (r"(시안|디자인|안을?) ?(\d|두|세|여러|몇) ?(개|안|가지)|(\d|두|세|여러) ?(개|가지) ?(안|시안)|디자인 ?(다시|새로)|버전 ?(\d|두|세|여러) ?(개|가지)|(골라|고를) ?(게|수 있게)", "시안 고르기(HTML 2~6개를 나란히)", "design_pick"),
    (r"(?i)(props?|프롭|variant|배리언트|컴포넌트|옵션|조합).{0,20}(바꿔 ?(가며|가면서|보면서|볼 ?수)|골라 ?볼|고르게|고를 ?수)|플레이그라운드(로|에|에서|를)? ?(띄|보여|열)", "컴포넌트 props 바꿔 보기", "component_playground"),
    (r"내가 (직접 )?(고를|고르|정할|정하|선택|입력)", "선택지로 담기 어려운 입력(폼)", "ask_form"),
    (r"루틴|예약 ?작업|스케줄|감시(하는)? ?작업|예약 ?걸어", "루틴", "routine_runs,list_schedules,run_schedule_once"),
    (r"자동 ?작업|launchd", "자동 작업", "automations_list"),
    (r"(내일|이따|모레|[월화수목금토일]요일|오전|오후|\d+ ?시(간)? ?(뒤|후|에)).{0,30}(이어|다시|재개|시작|예약)", "나중에 이어 하기", "session_schedule_resume"),
    (r"보관 ?(해|하고|처리)|세션.{0,10}(정리|닫아|완료 ?처리)|(테스트|시험)(용)? ?세션.{0,15}(정리|남아|지워|닫)", "세션 보관", "session_archive"),
];

/// 단서를 찾을 사용자 본문만 남긴다. 루틴 프롬프트·하위 세션 보고는 None, 코드·경로·인용문은 지우고,
/// 1500자를 넘으면(상위가 보낸 브리프·compact 요약) None.
fn user_text(prompt: &str) -> Option<String> {
    if prompt.trim_start().starts_with('[') || prompt.contains("routine-gate") || prompt.contains("<paseo-message") {
        return None;
    }
    let p = Regex::new(r"(?s)```.*?```").ok()?.replace_all(prompt, "");
    let p = Regex::new(r"`[^`\n]*`").ok()?.replace_all(&p, "");
    let p: Vec<&str> = p.lines().filter(|l| !l.trim_start().starts_with('>') && !l.contains("아래 부분을 인용")).collect();
    let p = p.join("\n");
    (p.chars().count() <= 1500).then_some(p)
}

fn hints() -> Vec<Hint> {
    let mut all: Vec<Hint> = HINTS
        .iter()
        .map(|(pattern, name, tools)| Hint { name: name.to_string(), pattern: pattern.to_string(), tools: tools.split(',').map(String::from).collect() })
        .collect();
    for hint in &config().hints {
        match all.iter_mut().find(|h| h.name == hint.name) {
            Some(same) => *same = hint.clone(),
            None => all.push(hint.clone()),
        }
    }
    all
}

fn tool_hints(prompt: &str) -> Option<String> {
    paseo_agent()?;
    let prompt = user_text(prompt)?;
    let hit: Vec<Hint> = hints().into_iter().filter(|h| Regex::new(&h.pattern).is_ok_and(|re| re.is_match(&prompt))).collect();
    if hit.is_empty() {
        return None;
    }
    log_hints(&hit.iter().map(|h| h.name.as_str()).collect::<Vec<_>>());
    let lines: String = hit
        .iter()
        .map(|h| format!("- {}: {}\n", h.name, host().load_paseo(&h.tools.iter().map(String::as_str).collect::<Vec<_>>())))
        .collect();
    Some(format!(
        "[도구 힌트] 이 요청에 쓸 수 있는 Paseo 플러그인 도구입니다. 해당하면 셸·파일 직접 수정 대신 불러 씁니다.\n{lines}"
    ))
}

/// 활용도 집계(paseo-usage.py)가 힌트 뒤 실제 호출 비율을 셀 수 있게 남긴다.
fn log_hints(hit: &[&str]) {
    let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(data("state/tool-hints.jsonl")) else {
        return;
    };
    let line = json!({
        "ts": chrono::Utc::now().to_rfc3339(),
        "agent": paseo_agent(),
        "hints": hit,
    });
    let _ = writeln!(f, "{line}");
}
