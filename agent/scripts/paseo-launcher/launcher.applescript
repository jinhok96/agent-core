-- Paseo 를 디버깅 포트(9333)와 함께 연다. ab-browser 네이티브 탭이 이 포트로 탭 안 webview 를 agent-browser 에 잇는다.
-- 이미 떠 있으면 앞으로 가져오기만 한다. 빌드: ~/.claude/scripts/paseo-launcher/build.sh
if application "Paseo" is running then
	tell application "Paseo" to activate
else
	do shell script "open -a /Applications/Paseo.app --args --remote-debugging-port=9333"
end if
