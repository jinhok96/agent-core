//! 훅이 받는 공통 사건과 돌려주는 판정, 서비스마다 다른 이름(Host).
use serde_json::Value;

pub struct Event {
    /// 세션 id. 모르면 빈 문자열.
    pub session: String,
    /// 도구가 도는 폴더(절대 경로).
    pub cwd: String,
    /// 서브에이전트가 부른 것인가.
    pub subagent: bool,
    /// 훅이 도구 입력을 바꿔도 되는가. 안 되면 거부하고 바꿀 것을 알린다.
    pub can_rewrite: bool,
    pub what: What,
    /// 서비스가 넘긴 원래 입력. 판정에 쓰지 않고 실패 기록에만 쓴다.
    pub raw: Value,
}

pub enum What {
    BeforeTool(Call),
    Prompt(String),
    TurnEnd(Turn),
    SessionStart,
}

/// 도구 호출 하나.
pub struct Call {
    pub tool: Tool,
    /// 서비스가 부르는 도구 이름.
    pub name: String,
    pub input: Value,
    /// 성공한 결과의 글. 아직 돌지 않았거나 실패했으면 None.
    pub output: Option<String>,
}

pub enum Tool {
    /// 셸 명령
    Shell(String),
    /// 파일 내용을 보여 주는 도구(읽기·검색)
    Read(Option<String>),
    /// 파일을 고치거나 쓰는 도구
    Edit(Option<String>),
    /// 사용자에게 선택지로 묻는 도구
    Ask(Vec<Question>),
    /// 서브에이전트에 맡기는 도구
    Delegate { agent: String, description: String },
    /// 지금 레포에 워크트리를 만드는 도구
    MakeWorktree,
    /// 내장 브라우저. show_only 는 탭 열기·이동처럼 화면을 읽거나 조작하지 않는 것
    Browser { show_only: bool },
    /// Paseo 도구(`send_agent_prompt` 처럼 접두어를 뺀 이름). 입력은 Call.input
    Paseo(String),
    Other,
}

pub struct Question {
    pub text: String,
    pub choices: Vec<Choice>,
}

pub struct Choice {
    pub label: String,
    pub description: String,
    pub preview: String,
}

/// 끝난 턴(마지막 사용자 입력 이후).
#[derive(Default)]
pub struct Turn {
    /// 훅이 막아서 이어진 턴이 다시 끝난 것인가.
    pub again: bool,
    pub prompt: String,
    /// 마지막 답변
    pub answer: String,
    pub calls: Vec<Call>,
}

pub enum Verdict {
    /// 도구·입력·턴 끝내기를 막고 이유를 알린다.
    Deny(String),
    /// 셸 명령을 바꿔 돌리고 바꾼 것을 알린다.
    Rewrite { command: String, note: String },
    /// 턴을 멈춘다.
    Halt(String),
    /// 세션에 글을 더한다.
    Context(String),
}

/// 서비스마다 다른 이름과 자리. 문구와 경로에 쓴다.
pub struct Host {
    /// 홈 아래 설정 폴더
    pub dir: &'static str,
    /// 지침 파일
    pub doc: &'static str,
    /// 사용자에게 묻는 도구
    pub ask: &'static str,
    /// 다른 세션에 메시지를 보내는 도구
    pub send: &'static str,
    /// 워크트리를 만드는 도구
    pub worktree: &'static str,
    /// dir 아래 세션 메모리 폴더의 정규식. 첫 묶음이 프로젝트 이름
    pub memory: &'static str,
    /// 임시 작업 폴더의 정규식. `{tmp}` 는 운영체제의 임시 폴더
    pub scratch: &'static str,
    /// dir 아래 주간 사용량 파일
    pub usage: &'static str,
    /// Paseo 도구의 전체 이름
    pub paseo_tool: fn(&str) -> String,
    /// 이름만 보이는 도구를 불러오는 방법. 받는 것은 전체 이름
    pub load: fn(&[String]) -> String,
    /// 분배 세션 정책 뒤에 붙일 글
    pub dispatch_policy: &'static str,
    /// Paseo 세션이면 정책 뒤에 붙일 글
    pub paseo_policy: &'static str,
}

impl Host {
    /// 문구에 쓰는 설정 폴더. 예: `~/.agent`
    pub fn shown(&self) -> String {
        format!("~/{}", self.dir)
    }

    /// Paseo 도구를 불러오는 말
    pub fn load_paseo(&self, tools: &[&str]) -> String {
        (self.load)(&tools.iter().map(|t| (self.paseo_tool)(t)).collect::<Vec<_>>())
    }
}
