#!/usr/bin/env python3
"""compact 판단 구간 Stop 차단 기록에서 (턴 프롬프트, 차단된 마지막 메시지, 큰 모델의 결정)을 뽑는다.
결정 = 차단 뒤 같은 턴 안에서 precise-compact 스킬을 불렀는가. 사용: extract_compact.py <출력.jsonl>"""
import glob, json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from host import TMP_PROJECT  # noqa: E402
MARK = "판단 구간 250k~350k). 방금 작업 단락"

def text_of(c):
    if isinstance(c, str): return c
    return "\n".join(p.get("text", "") for p in c or [] if isinstance(p, dict) and p.get("type") == "text")

out = open(sys.argv[1], "w", encoding="utf-8"); n = 0
for p in glob.glob(os.path.expanduser("~/.claude/projects/*/*.jsonl")):
    if os.path.basename(os.path.dirname(p)).startswith(TMP_PROJECT): continue
    prompt, last, tools, ev = "", "", [], None
    def flush():
        global n
        if ev: out.write(json.dumps(ev, ensure_ascii=False) + "\n"); n += 1
    for line in open(p, errors="ignore", encoding="utf-8"):
        try: m = json.loads(line)
        except Exception: continue
        if m.get("isSidechain"): continue
        t = m.get("type"); c = (m.get("message") or {}).get("content")
        if t == "user":
            tx = text_of(c)
            if m.get("isMeta") and "Stop hook feedback" in tx and MARK in tx:
                flush()
                ev = {"id": f"{os.path.basename(p)[:8]}-{n}", "prompt": prompt[:600], "last_text": last[-1500:], "tools": tools[-15:], "compacted": False}
                continue
            if m.get("isMeta") or (isinstance(c, list) and any(isinstance(x, dict) and x.get("type") == "tool_result" for x in c)): continue
            if tx.strip():
                flush(); ev = None; prompt, last, tools = tx, "", []
        elif t == "assistant" and isinstance(c, list):
            for x in c:
                if x.get("type") == "tool_use":
                    if ev and x.get("name") == "Skill" and "compact" in json.dumps(x.get("input")): ev["compacted"] = True
                    if not ev: tools.append(x.get("name"))
            tx = text_of(c).strip()
            if tx and not ev: last = tx
    flush()
print(n)
