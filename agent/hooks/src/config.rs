//! 프로필이 넘기는 값(`profile.json` 의 `hooks`). 설치 도구가 `~/<dir>/hooks/config.json` 에 쓴다.
//! 파일이 없거나 깨져도 모두 빈 값이라, 설정을 쓰는 규칙만 빠지고 나머지 판정은 그대로 한다.
use crate::data;
use crate::util::str_at;
use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

#[derive(Default)]
pub struct Config {
    /// 여러 세션이 한 작업 트리를 같이 쓰는 폴더. 서비스 설정 폴더는 적지 않아도 든다.
    pub shared_trees: Vec<String>,
    /// 원본 체크아웃에서 바로 고쳐도 되는 레포(`~/repos` 아래 이름)
    pub edit_in_place: Vec<String>,
    /// 이 라벨이 있으면 루틴 세션으로 본다.
    pub routine_labels: Vec<String>,
    /// 디자인 시스템 컴포넌트 이름의 정규식
    pub component_names: Option<String>,
    pub worktree_labels: Vec<WorktreeLabel>,
    pub hints: Vec<Hint>,
}

/// 이 레포에 워크트리를 만드는 Paseo 최상위 세션에 있어야 하는 라벨.
pub struct WorktreeLabel {
    pub repos: String,
    pub label: String,
    /// 막을 때 알릴 글. `{repo}`·`{agent}` 를 채운다.
    pub reason: String,
}

/// 입력에 `pattern` 이 있으면 알릴 Paseo 도구.
#[derive(Clone)]
pub struct Hint {
    pub name: String,
    pub pattern: String,
    pub tools: Vec<String>,
}

static LOADED: LazyLock<(Config, Vec<String>)> = LazyLock::new(|| match std::fs::read(data("hooks/config.json")) {
    Err(_) => Default::default(),
    Ok(raw) => match serde_json::from_slice(&raw) {
        Ok(value) => parse(&value),
        Err(e) => (Config::default(), vec![format!("JSON 이 아닙니다: {e}")]),
    },
});

pub fn config() -> &'static Config {
    &LOADED.0
}

fn strings(v: Option<&Value>) -> Option<Vec<String>> {
    v?.as_array()?.iter().map(|s| s.as_str().map(String::from)).collect()
}

fn list<T>(v: &Value, f: impl Fn(&Value) -> Option<T>) -> Option<Vec<T>> {
    v.as_array()?.iter().map(f).collect()
}

fn parse(value: &Value) -> (Config, Vec<String>) {
    let (mut config, mut errors) = (Config::default(), vec![]);
    let Some(entries) = value.as_object() else { return (config, vec!["객체가 아닙니다".into()]) };
    for (key, v) in entries {
        let ok = match key.as_str() {
            "sharedTrees" => strings(Some(v)).map(|x| config.shared_trees = x),
            "editInPlace" => strings(Some(v)).map(|x| config.edit_in_place = x),
            "routineLabels" => strings(Some(v)).map(|x| config.routine_labels = x),
            "componentNames" => v.as_str().map(|x| config.component_names = Some(x.into())),
            "worktreeLabels" => list(v, |x| {
                Some(WorktreeLabel { repos: str_at(x, "repos")?.into(), label: str_at(x, "label")?.into(), reason: str_at(x, "reason")?.into() })
            })
            .map(|x| config.worktree_labels = x),
            "hints" => list(v, |x| {
                Some(Hint { name: str_at(x, "name")?.into(), pattern: str_at(x, "pattern")?.into(), tools: strings(x.get("tools"))? })
            })
            .map(|x| config.hints = x),
            _ => None,
        };
        if ok.is_none() {
            errors.push(format!("{key}: 모르는 이름이거나 형식이 다릅니다"));
        }
    }
    (config, errors)
}

pub fn check() -> Vec<String> {
    let (config, errors) = &*LOADED;
    let patterns = config.component_names.iter().chain(config.worktree_labels.iter().map(|w| &w.repos)).chain(config.hints.iter().map(|h| &h.pattern));
    errors.iter().cloned().chain(patterns.filter_map(|p| Regex::new(p).err()).map(|e| e.to_string())).collect()
}
