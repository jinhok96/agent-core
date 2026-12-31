//! 세션 시작: 세션 종류에 맞는 정책을 넣는다. 글은 ../policy/ 에 있다.
//! - 작업 세션: 코드는 직접 쓰고, 서브에이전트는 탐색·외부 조사·브라우저·독립 리뷰에만 쓴다.
//! - 분배 세션(/dispatch 로 state/dispatch/<세션> 표식을 남긴 세션): 압축·재개 때도 다시 넣는다. 편집·브라우저 차단은 before_tool 의 dispatch-guard 가 한다.
use crate::util::{is_dispatch, paseo_agent};
use crate::{Event, Verdict, config, guard, host, log_failure};

pub fn run(event: &Event) -> Option<Verdict> {
    let errors = config::check();
    if !errors.is_empty() {
        log_failure("config", "hooks/config.json 을 다 읽지 못함", 0, &event.raw, &errors.join("\n"));
    }
    guard("session-policy", event, || {
        let host = host();
        let mut text = if is_dispatch(&event.session) {
            include_str!("../policy/dispatch.md").to_string() + host.dispatch_policy
        } else {
            include_str!("../policy/work.md").to_string()
        };
        if paseo_agent().is_some() {
            text += host.paseo_policy;
        }
        Some(Verdict::Context(text.replace("{dir}", &host.shown()).replace("{doc}", host.doc).replace("{ask}", host.ask)))
    })
}
