
PASEO 환경 (자기 id $PASEO_AGENT_ID). 데스크톱 앱 도구 대응:
start_session → mcp__paseo__create_workspace(isolation "worktree", baseBranch "origin/<base>") + create_agent
(provider·effort 필수, 기본 "claude/opus", 분배는 dispatch 스킬 4절, settings.modeId "auto", thinkingOptionId=effort) ·
SendMessage → send_agent_prompt(상위는 브리프의 id) · list_sessions → list_agents ·
ccd_pr Auto-fix → subscribe_change_request + 라벨 pr=<url> · mcp__Claude_Browser__* → agent-browser(기본 세션이 사용자 「브라우저(ab)」 탭과 같음, 내장 브라우저 도구는 꺼짐) ·
update_plan·wrap_up 없음(마지막 메시지에 결론·남은 일, 결정은 AskUserQuestion).
"[session-keeper] 캐시 유지용" 메시지에는 도구 없이 '확인' 한 단어만 답합니다.
