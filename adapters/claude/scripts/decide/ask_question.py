"""ask-guard 판정 질문. 채점(eval_ask.py)과 Stop 훅이 같은 질문을 쓴다."""
import re

FENCE = re.compile(r"```[\s\S]*?```")
TAIL_CHARS = 1200

INSTRUCTIONS = (
    "메시지의 끝(마지막 문단)이 사용자에게 결정을 텍스트로 묻고 답을 기다리면 true. "
    "결정: 진행 여부, 여러 방식 중 선택, 범위, 승인, 「원하시면 ~ 하겠습니다」 같은 제안 수락. "
    "false: 수사 의문문, 결과 보고·요약으로 끝남, 이미 정해진 다음 행동을 알리기만 함, "
    "상위 세션·다른 에이전트에게 보내는 보고, 결정이 아닌 정보(로그·값·파일·계정) 요청, 질문이 중간에만 있고 끝은 보고."
)


PROPOSE_TAIL_CHARS = 4000
PROPOSE_INSTRUCTIONS = (
    "메시지 어디에든 사용자가 고르거나 시켜야 이어지는 것이 남아 있으면 true. "
    "1) 에이전트가 하자고 내놓은 일(제안·권장·「원하시면」). "
    "2) 사용자에게 남긴 결정(「직접 정하실 것」·「결정 필요」). "
    "3) 에이전트가 하지 않고 남긴 일 가운데 사용자가 시키면 할 수 있는 것(「남은 것」·「후속」·「보류」·「아직 커밋·배포하지 않았습니다」·「손대지 않았습니다」). "
    "4) 사용자에게 해 달라고 한 일(「직접 해 주세요」·「확인해 주세요」·「알려 주세요」). "
    "5) 이번 작업의 결과에 남은 한계(「남은 한계」·「한계:」·「~한 경우는 여전히 안 됩니다」). 줄일 방법을 적지 않았어도 true. "
    "목록·표로만 적어 둔 것도 true. "
    "false: 한 일의 설명과 결과, 남은 것·한계·정할 것이 없다는 말, 이번 작업의 결과에 남은 한계가 아닌 사실 설명(외부 도구·제품이 원래 그렇다는 설명 등), "
    "지금 진행 중이거나 다른 에이전트·CI 를 기다려 자동으로 이어질 일, 제품 기능 이름의 「제안」, 이미 사용자가 정한 일, "
    "상위 세션·다른 에이전트에게 보내는 보고."
)


ASKED_INSTRUCTIONS = (
    " 「이 턴에 이미 물은 것」에서 다룬 일은 답이 무엇이든 false 다. 거기서 묻지 않은 것이 남아 있을 때만 true."
)


def ask_request(message, propose=False, asked=""):
    """propose: 본문에 제안 표현이 있을 때. 제안은 끝 문단 밖에도 있어 더 길게 보고 질문을 하나 더 한다.
    asked: 이 턴에 질문 도구로 이미 물은 것. 있으면 거기 없는 제안·남은 일만 묻는다."""
    text = FENCE.sub("[코드 블록]", message).strip()[-(PROPOSE_TAIL_CHARS if propose else TAIL_CHARS):]
    questions = {"ask": {"type": "yesno", "instructions": INSTRUCTIONS}}
    if propose:
        questions["propose"] = {"type": "yesno", "instructions": PROPOSE_INSTRUCTIONS}
    if asked:
        text = f"[이 턴에 이미 물은 것]\n{asked[-3000:]}\n\n[마지막 메시지]\n{text}"
        questions = {"propose": {"type": "yesno", "instructions": PROPOSE_INSTRUCTIONS + ASKED_INSTRUCTIONS}}
    return {"name": "ask-guard", "state": text, "questions": questions}
