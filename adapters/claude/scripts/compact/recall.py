"""compact 뒤에 compact 전 원문(트랜스크립트)을 검색한다. 요약·메모에 없는 세부를 다시 꺼낼 때 쓴다.

사용:
    python3 recall.py <transcript.jsonl> <검색어...>      # 검색어가 많이 맞는 기록을 최근 순으로 보여 준다
    python3 recall.py <transcript.jsonl> --show <번호>    # 검색 결과의 #번호 기록 전체(길면 앞뒤)를 보여 준다

기록 = 사용자 요청·어시스턴트 글·도구 호출 입력·도구 결과. 하위 에이전트(사이드체인) 기록은 뺀다.
"""
import json
import math
import os
import re
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import host  # noqa: E402,F401

LIMIT = 8          # 검색 결과 개수
SNIPPET = 700      # 결과마다 보여 줄 글자 수
SHOW = 6000        # --show 로 보여 줄 글자 수


def records(path):
    names, skip = {}, set()
    for i, line in enumerate(open(path, errors="ignore", encoding="utf-8")):
        try:
            d = json.loads(line)
        except Exception:
            continue
        if d.get("isSidechain") or d.get("isCompactSummary"):
            continue
        m = d.get("message") or {}
        ts = d.get("timestamp", "")[:16]
        c = m.get("content")
        if d.get("type") == "user":
            if isinstance(c, str):
                yield i, ts, "사용자", c
                continue
            for x in c or []:
                if not isinstance(x, dict):
                    continue
                if x.get("type") == "text":
                    yield i, ts, "사용자", x.get("text", "")
                elif x.get("type") == "tool_result":
                    if x.get("tool_use_id") in skip:
                        continue
                    r = x.get("content")
                    txt = r if isinstance(r, str) else "\n".join(y.get("text", "") for y in r or [] if isinstance(y, dict))
                    yield i, ts, f"결과:{names.get(x.get('tool_use_id'), '?')}" + (" 에러" if x.get("is_error") else ""), txt
        elif d.get("type") == "assistant":
            for x in c or []:
                if not isinstance(x, dict):
                    continue
                if x.get("type") == "text":
                    yield i, ts, "어시스턴트", x.get("text", "")
                elif x.get("type") == "tool_use":
                    names[x.get("id")] = x.get("name", "")
                    if "recall.py" in str((x.get("input") or {}).get("command", "")):  # 검색 호출 자체는 빼서 자기 결과가 다시 잡히지 않게
                        skip.add(x.get("id"))
                        continue
                    yield i, ts, f"호출:{x.get('name', '')}", json.dumps(x.get("input"), ensure_ascii=False)


def snippet(text, terms, n):
    low = text.lower()
    pos = min((p for p in (low.find(t) for t in terms) if p >= 0), default=0)
    start = max(0, pos - n // 3)
    s = text[start:start + n]
    return ("…" if start else "") + s + ("…" if start + n < len(text) else "")


def main():
    path, args = sys.argv[1], sys.argv[2:]
    recs = list(records(path))
    if args[:1] == ["--show"]:
        k = int(args[1])
        i, ts, kind, text = recs[k]
        body = text if len(text) <= SHOW else text[: SHOW // 2] + f"\n…(중략 {len(text) - SHOW}자)…\n" + text[-SHOW // 2:]
        print(f"#{k} [{ts}] {kind}\n{body}")
        return
    terms = [t.lower() for t in args if t.strip()]
    if not terms:
        sys.exit("검색어를 주세요")
    lows = [r[3].lower() for r in recs]
    idf = {t: math.log(1 + len(recs) / (1 + sum(t in x for x in lows))) for t in terms}
    scored = []
    for k, x in enumerate(lows):
        s = sum(idf[t] for t in terms if t in x)
        if s:
            scored.append((s, k))
    scored.sort(key=lambda p: (-p[0], -p[1]))
    if not scored:
        print("맞는 기록이 없습니다. 검색어를 바꿔 보세요(경로 일부·함수 이름·에러 단어 등).")
        return
    print(f"맞는 기록 {len(scored)}개 중 상위 몇 개 (#번호로 --show 하면 전체를 봅니다)")
    shown = set()
    for _, k in scored:
        i, ts, kind, text = recs[k]
        if text in shown:  # 같은 파일을 여러 번 읽은 결과 등은 한 번만
            continue
        shown.add(text)
        if len(shown) > LIMIT:
            break
        print(f"\n#{k} [{ts}] {kind} ({len(text)}자)\n" + re.sub(r"\n{3,}", "\n\n", snippet(text, terms, SNIPPET)))


if __name__ == "__main__":
    main()
