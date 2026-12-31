"""compact 판단 구간 질문. 채점(eval_compact.py)과 compact 훅이 같은 질문을 쓴다."""
INSTRUCTIONS = (
    "턴이 작업의 경계에서 끝났으면 true: 커밋·푸시·PR·단계 완료·최종 보고를 했거나, "
    "사용자의 답·결정·다음 지시를 기다리며 멈춘 상태. "
    "false: 작업 도중에 끊긴 상태(곧바로 다음 단계를 이어 하겠다는 중간 보고, 방금 시작한 작업의 진행 알림)."
)


def compact_request(prompt, last_text, tools):
    state = (f"[사용자 요청]\n{prompt[-600:]}\n\n[최근 도구 호출]\n{', '.join(t for t in tools[-15:] if t)}\n\n"
             f"[마지막 어시스턴트 메시지]\n{last_text[-1500:]}")
    return {"name": "compact-judge", "state": state, "questions": {"done": {"type": "yesno", "instructions": INSTRUCTIONS}}}
