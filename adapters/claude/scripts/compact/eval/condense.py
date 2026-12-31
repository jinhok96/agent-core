"""질문 생성용 축약 트랜스크립트. cut 앞(과거)과 cut 뒤 다음 사용자 요청 2개까지(실제 이후 진행)를 나눠 출력한다."""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from extract import SKIP_PREFIX, result_text, text_of, clip  # noqa: E402

path, cut = sys.argv[1], int(sys.argv[2])
past, future, nuser_after = [], [], 0
for i, line in enumerate(open(path, errors="ignore", encoding="utf-8")):
    try:
        d = json.loads(line)
    except Exception:
        continue
    if d.get("isSidechain"):
        continue
    m = d.get("message") or {}
    buf = past if i < cut else future
    if i >= cut and nuser_after > 2:
        break
    if d.get("type") == "user":
        c = m.get("content")
        if isinstance(c, list):
            for x in c:
                if isinstance(x, dict) and x.get("type") == "tool_result":
                    buf.append(("[도구결과" + (" 에러" if x.get("is_error") else "") + "] " + clip(result_text(x.get("content")), 400 if x.get("is_error") else 200)))
        t = text_of(c)
        if t.strip() and not d.get("isMeta") and not t.lstrip().startswith(SKIP_PREFIX):
            if i >= cut:
                nuser_after += 1
                if nuser_after > 2:
                    break
            buf.append("[사용자] " + clip(t, 3000))
    elif d.get("type") == "assistant":
        for x in m.get("content") or []:
            if isinstance(x, dict) and x.get("type") == "text" and x.get("text", "").strip():
                buf.append("[어시스턴트] " + clip(x["text"], 2500))
            elif isinstance(x, dict) and x.get("type") == "tool_use":
                buf.append(f"[도구 {x.get('name')}] " + clip(json.dumps(x.get("input"), ensure_ascii=False), 300))
print("=== 과거 대화 (compact 대상) ===")
print("\n".join(past))
print("\n=== 실제 이후 진행 (compact 시점 이후에 실제로 일어난 일) ===")
print("\n".join(future))
