#!/usr/bin/env python3
"""transcript 에서 턴 끝 마지막 어시스턴트 텍스트를 뽑아 ask-guard 채점용 데이터셋(jsonl)을 만든다.
사용: extract_ask.py <일수> <출력.jsonl>"""
import json, os, re, sys, time, glob
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import host  # noqa: E402,F401

ASK = re.compile(r"(할까요|하실까요|드릴까요|볼까요|둘까요|갈까요|넣을까요|뺄까요|좋을까요|어떨까요|될까요|정해 주세요|골라 주세요|선택해 주세요|결정해 주세요|알려 주세요|말씀해 주세요|원하시면|[가-힣]\s*\?)")
FENCE = re.compile(r"```[\s\S]*?```"); INLINE = re.compile(r"`[^`\n]*`")
ASK_TOOLS = ("AskUserQuestion",)
BLOCK = "결정을 텍스트로 묻고 끝났습니다"

def tail16(s, n=400):
    units = 0
    for i in range(len(s) - 1, -1, -1):
        units += 2 if ord(s[i]) > 0xFFFF else 1
        if units > n: return s[i + 1:]
    return s

def regex_hit(text):
    return bool(ASK.search(tail16(INLINE.sub(" ", FENCE.sub(" ", text)).rstrip())))

def text_of(c):
    if isinstance(c, str): return c
    return "\n".join(p.get("text", "") for p in c or [] if isinstance(p, dict) and p.get("type") == "text")

def turns(path):
    cur = None
    for line in open(path, errors="ignore", encoding="utf-8"):
        try: m = json.loads(line)
        except Exception: continue
        if m.get("isSidechain"): continue
        t = m.get("type"); c = (m.get("message") or {}).get("content")
        if t == "user":
            if m.get("isMeta") or (isinstance(c, list) and any(isinstance(p, dict) and p.get("type") == "tool_result" for p in c)):
                if cur is not None and BLOCK in text_of(c) + (c if isinstance(c, str) else ""):
                    cur["blocked"] = True
                continue
            txt = text_of(c)
            if not txt.strip(): continue
            if cur: yield cur
            cur = {"prompt": txt[:300], "last_text": "", "asked": False, "blocked": False, "ts": m.get("timestamp")}
        elif t == "assistant" and cur is not None and isinstance(c, list):
            for p in c:
                if p.get("type") == "tool_use":
                    n = p.get("name", "")
                    if n in ASK_TOOLS or n.endswith("design_pick") or n.endswith("ask_form"): cur["asked"] = True
            tx = text_of(c).strip()
            if tx and not cur["blocked"]: cur["last_text"] = tx
    if cur: yield cur

days, out = int(sys.argv[1]), sys.argv[2]
cut = time.time() - days * 86400
n = 0
with open(out, "w", encoding="utf-8") as f:
    for p in glob.glob(os.path.expanduser("~/.claude/projects/*/*.jsonl")):
        if os.path.getmtime(p) < cut: continue
        for i, t in enumerate(turns(p)):
            if t["asked"] or not t["last_text"] or t["prompt"].lstrip().startswith("[session-keeper]"): continue
            t.update(id=f"{os.path.basename(p)[:8]}-{i}", regex=regex_hit(t["last_text"]), project=os.path.basename(os.path.dirname(p)))
            t["last_text"] = t["last_text"][-1500:]
            f.write(json.dumps(t, ensure_ascii=False) + "\n"); n += 1
print(n)
