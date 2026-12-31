#!/usr/bin/env python3
"""dispatch-board 의 턴 끝 판정(progress·asks·routine)을 채점할 표본을 세션 기록에서 뽑는다.
사용: extract_judges.py <일수> [<며칠 전까지>=0] [<표본 이름>]   출력: ~/.claude/state/decide/judges/[<표본 이름>/]{progress,asks,routine}.jsonl
프롬프트를 고칠 때 본 표본과 다른 기간의 표본(예: 28 14 holdout)으로 한 번 더 채점한다.
대화 원문이 들어 있어 이 기기 밖이나 git 에 두지 않는다. 자르는 길이는 플러그인 서버 코드와 같게 둔다."""
import glob, json, os, random, re, sys, time
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from host import TMP_PROJECT  # noqa: E402

OUT = os.path.expanduser("~/.claude/state/decide/judges")
AUTO = re.compile(r"^(\[(auto-resume|session-keeper|하위 세션 직접 입력|하위 턴 종료|scheduled-resume|compact|계속|secrets_run)|<task-notification|Paseo change request|Agent [0-9a-f]{8})")
SKIP = re.compile(r"^(\[session-keeper\]|/compact\b|<local-command|<command-name>|This session is being continued|\[Request interrupted|\[usage-window)")
MARK = re.compile(r'\s*<paseo-message kind="([a-z-]+)[^>]*?/?>(?:</paseo-message>)?')
ROUTINE = re.compile(r"scheduled-tasks/([\w-]+)/SKILL\.md")
BRIEF = re.compile(r"^이 세션은 분배|상위 에이전트|상위 세션 id|source-agent")


def text_of(c):
    if isinstance(c, str):
        return c
    return "\n".join(p.get("text", "") for p in c or [] if isinstance(p, dict) and p.get("type") == "text")


def turns(path):
    out = []
    for line in open(path, errors="ignore", encoding="utf-8"):
        if '"type":"user"' not in line and '"type":"assistant"' not in line:
            continue
        try:
            m = json.loads(line)
        except ValueError:
            continue
        if m.get("isSidechain") or m.get("isMeta"):
            continue
        c = (m.get("message") or {}).get("content")
        if m["type"] == "user":
            if isinstance(c, list) and any(isinstance(p, dict) and p.get("type") == "tool_result" for p in c):
                continue
            raw = text_of(c).strip()
            if raw:
                kinds = [k for k in MARK.findall(raw) if k != "user-message"]
                out.append({"request": MARK.sub("", raw).strip(), "auto": bool(kinds) or bool(AUTO.match(raw)), "answers": [], "ts": m.get("timestamp")})
        elif out and text_of(c).strip():
            out[-1]["answers"].append(text_of(c).strip())
    return out


def main(days, until=0, part=""):
    out = os.path.join(OUT, part)
    os.makedirs(out, exist_ok=True)
    now = time.time()
    progress, asks, routine = [], [], []
    for path in sorted(glob.glob(os.path.expanduser("~/.claude/projects/*/*.jsonl"))):
        if not until * 86400 <= now - os.path.getmtime(path) < days * 86400 or any(name in path for name in TMP_PROJECT) or "-var-folders" in path:
            continue
        all_turns = turns(path)
        if not all_turns:
            continue
        sid, first = os.path.basename(path)[:8], all_turns[0]["request"]
        name = ROUTINE.search(first[:600])
        if name:
            if all_turns[0]["answers"]:
                routine.append({"id": sid, "title": name.group(1), "answer": all_turns[0]["answers"][-1][:4000]})
            continue
        if BRIEF.search(first[:3000]):
            continue
        kept = [t for t in all_turns if t["answers"] and not SKIP.match(t["request"])]
        for i, t in enumerate(kept):
            progress.append({"id": f"{sid}-{i}", "auto": t["auto"], "request": t["request"][:800], "answer": t["answers"][-1]})
        # 부탁 목록은 이어지는 턴 넷을 한 묶음으로 본다.
        for i in range(0, len(kept) - 1, 4):
            part = kept[i:i + 4]
            if any(not t["auto"] for t in part):
                asks.append({"id": f"{sid}-{i}", "turns": [{"request": "" if t["auto"] else t["request"][:3000], "answer": "\n".join(t["answers"])[-5000:]} for t in part]})
    random.seed(7)
    auto, user = [p for p in progress if p["auto"]], [p for p in progress if not p["auto"]]
    pick = lambda rows, n: random.sample(rows, min(n, len(rows)))
    for file, rows in {"progress": pick(user, 110) + pick(auto, 90), "asks": pick(asks, 40), "routine": pick(routine, 90)}.items():
        with open(f"{out}/{file}.jsonl", "w", encoding="utf-8") as f:
            f.writelines(json.dumps(r, ensure_ascii=False) + "\n" for r in rows)
        print(file, len(rows))
    print("모집단: 사용자 턴", len(user), "자동 턴", len(auto), "부탁 묶음", len(asks))


main(int(sys.argv[1]), int(sys.argv[2]) if len(sys.argv) > 2 else 0, sys.argv[3] if len(sys.argv) > 3 else "")
