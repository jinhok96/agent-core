//! weekly-budget: 평일(월~금, 로컬 시간)에는 주간 사용량을 98% 까지만 쓴다. 남은 2% 는 주말 루틴 몫이다.
//! 주간 사용률은 사용량을 재는 Paseo 플러그인이 Host.usage 파일에 남긴다.
//! 사용자 입력은 막고, 진행 중인 턴은 도구를 부를 때 멈춘다. 파일이 없거나 주간 초기화 시각이 지났으면 막지 않는다.
//! Paseo 세션이면 멈춘 세션을 state/budget-stops/<agentId>.json 에 남긴다. dispatch-board 가 읽어
//! 사용량 한도 에러로 멈춘 세션처럼 자동 이어하기를 건다(풀리는 시각: 토요일 0시와 주간 초기화 중 이른 쪽).
use crate::util::{paseo_agent, truthy};
use crate::{data, host};
use chrono::{DateTime, Datelike, Duration, Local, TimeZone, Timelike, Utc};
use serde_json::{Value, json};

const LIMIT_PCT: f64 = 98.0;

fn parse_date(v: Option<&Value>) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(v?.as_str()?).ok().map(|d| d.with_timezone(&Utc))
}

fn iso(d: DateTime<Utc>) -> String {
    d.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// toLocaleString("ko-KR"): "2026. 12. 13. 오후 4:00:00"
fn ko_kr(d: Option<DateTime<Utc>>) -> String {
    let Some(d) = d else { return "Invalid Date".into() };
    let l = d.with_timezone(&Local);
    let (pm, h) = l.hour12();
    let ampm = if pm { "오후" } else { "오전" };
    format!("{}. {}. {}. {} {}:{:02}:{:02}", l.year(), l.month(), l.day(), ampm, h, l.minute(), l.second())
}

/// 막힌 세션을 남긴다. session-keeper 핑은 이어 할 작업이 없어 남기지 않는다.
fn record_stop(prompt: &str, reason: &str, now: DateTime<Local>, resets_at: Option<DateTime<Utc>>) {
    let Some(agent_id) = paseo_agent() else { return };
    if prompt.starts_with("[session-keeper]") {
        return;
    }
    let days = 6 - now.weekday().num_days_from_sunday() as i64;
    let date = now.date_naive() + Duration::days(days);
    let saturday = Local
        .from_local_datetime(&date.and_hms_opt(0, 0, 0).unwrap())
        .earliest()
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|| now.with_timezone(&Utc));
    let until = resets_at.map_or(saturday, |r| r.min(saturday));
    let dir = data("state/budget-stops");
    let _ = std::fs::create_dir_all(&dir);
    let data = json!({ "error": reason, "stoppedAt": iso(now.with_timezone(&Utc)), "until": iso(until) });
    let _ = std::fs::write(dir.join(format!("{agent_id}.json")), data.to_string());
}

/// 막아야 하면 이유. prompt 는 사용자 입력이고, 턴 중간이면 빈 문자열이다.
pub fn check(prompt: &str) -> Option<String> {
    let now = Local::now();
    let day = now.weekday().num_days_from_sunday();
    if day == 0 || day == 6 {
        return None;
    }
    let raw = std::fs::read(data(host().usage)).ok()?;
    let usage: Value = serde_json::from_slice(&raw).ok()?;
    let pct = usage.get("weeklyPct")?.as_f64()?;
    if pct < LIMIT_PCT {
        return None;
    }
    let resets_at = parse_date(usage.get("resetsAt"));
    let has_resets = truthy(usage.get("resetsAt"));
    if has_resets && resets_at.is_some_and(|r| r.timestamp_millis() <= now.timestamp_millis()) {
        return None;
    }
    let resets = if has_resets { format!(", 초기화 {}", ko_kr(resets_at)) } else { String::new() };
    let reason = format!(
        "평일 주간 사용량 한도({LIMIT_PCT}%)에 닿았습니다(현재 {pct}%{resets}). 남은 사용량은 주말 루틴 몫입니다."
    );
    record_stop(prompt, &reason, now, resets_at);
    Some(reason)
}
