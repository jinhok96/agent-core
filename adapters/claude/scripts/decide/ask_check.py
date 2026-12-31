#!/usr/bin/env python3
"""ask-guard 용: stdin 의 마지막 어시스턴트 메시지가 결정을 텍스트로 묻는지 decide 로 판정해 true/false 를 낸다.
인자 propose 가 있으면 채택 여부가 남은 제안·남은 일이 있는지도 함께 묻고, 둘 중 하나라도 참이면 true.
환경변수 ASK_GUARD_ASKED(이 턴에 이미 물은 것)가 있으면 거기 없는 제안·남은 일만 묻는다.
실패하면 아무것도 내지 않고 1 로 끝난다(훅이 예전 정규식으로 판정한다)."""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ask_question import ask_request  # noqa: E402
from decide import decide  # noqa: E402

req = ask_request(sys.stdin.read(), propose="propose" in sys.argv[1:], asked=os.environ.get("ASK_GUARD_ASKED", ""))
answers = decide(req, timeout=6).get("answers") or {}
got = [answers.get(k) for k in req["questions"]]
if None in got:
    sys.exit(1)
print("true" if any(got) else "false")
