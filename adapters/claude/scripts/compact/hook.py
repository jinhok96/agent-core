"""정밀 compact 훅. 사용: python3 hook.py <stop|tool|prompt|precompact|restore|queued>

- stop (Stop): Paseo 세션의 컨텍스트가 판단 구간(250k~350k)이면 decide(작은 모델)가 이 턴이 작업 경계에서 끝났는지 보고 그때만 정밀 compact 를 시킨다
  (decide 가 실패하면 예전처럼 50k 마다 큰 모델에게 판단을 묻는다). 상한(350k)이면 바로 정밀 compact 를 시킨다.
- tool (PostToolUse): 한 턴이 오래 이어져 Stop 훅이 돌지 못하는 Paseo 세션이 상한(350k)을 넘으면 50k 마다 한 번 정밀 compact 를 시킨다.
- prompt (UserPromptSubmit): 컨텍스트가 100k 이상이면 현재 크기를 한 줄 알린다(모델은 자기 컨텍스트 크기를 모른다).
- precompact (PreCompact): 기계 추출 상태를 저장하고, 요약 지시(섹션 템플릿)를 stdout 으로 넣는다.
- restore (SessionStart, matcher compact): 저장한 기계 추출 상태와 세션 메모를 원문 그대로 다시 넣고, recall.py 로 compact 전 원문을 검색하는 법을 알린다.
- queued ["재개할 일"]: precise-compact 스킬이 /compact 를 예약했다고 기록한다(그 사이 Stop 훅이 다시 묻지 않게).
  재개할 일을 주면 compact 뒤 restore 가 그 내용으로 세션을 다시 깨운다(/compact 는 모델 턴을 만들지 않아 남은 일이 있으면 멈춘다).
"""
import json
import os
import re
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from extract import extract, render  # noqa: E402  (scripts/ 도 import 자리에 넣는다)
from host import NO_WINDOW, WINDOWS, slash  # noqa: E402

JUDGE_AT = 250_000
HARD_AT = 350_000
REMIND_STEP = 50_000
NOTIFY_AT = 100_000
STATE = slash(os.path.expanduser("~/.claude/state/compact"))
TEMPLATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "compact-instructions.md")


def key(inp):
    return os.environ.get("PASEO_AGENT_ID") or inp.get("session_id") or "unknown"


def path(inp, ext):
    os.makedirs(STATE, exist_ok=True)
    return f"{STATE}/{key(inp)}.{ext}"


def load(inp):
    try:
        return json.load(open(path(inp, "json"), encoding="utf-8"))
    except Exception:
        return {}


def save(inp, st):
    # 같은 세션의 훅(병렬 도구 호출의 PostToolUse 등)이 겹쳐 읽어도 반쯤 쓴 파일을 보지 않게 바꿔 끼운다.
    p = path(inp, "json")
    with open(f"{p}.{os.getpid()}.tmp", "w", encoding="utf-8") as f:
        json.dump(st, f)
    os.replace(f"{p}.{os.getpid()}.tmp", p)


def context_tokens(transcript):
    """마지막 메인 대화 응답의 입력 토큰(= 다음 호출이 다시 읽을 컨텍스트 크기)."""
    try:
        with open(transcript, "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 2_000_000))
            lines = f.read().decode("utf-8", "ignore").splitlines()
    except Exception:
        return 0
    for line in reversed(lines):
        if '"usage"' not in line and "compact" not in line:
            continue
        try:
            d = json.loads(line)
        except Exception:
            continue
        # compact 뒤 아직 응답이 없으면 마지막 usage 는 compact 전 크기다.
        if d.get("subtype") == "compact_boundary" or d.get("isCompactSummary"):
            return 0
        if d.get("isSidechain") or d.get("type") != "assistant":
            continue
        u = (d.get("message") or {}).get("usage") or {}
        return u.get("input_tokens", 0) + u.get("cache_creation_input_tokens", 0) + u.get("cache_read_input_tokens", 0)
    return 0


def live_git(cwd):
    def run(*a):
        try:
            return subprocess.run(["git", "-C", cwd, *a], capture_output=True, text=True, timeout=10, encoding="utf-8").stdout.strip()
        except Exception:
            return ""
    if not cwd or run("rev-parse", "--is-inside-work-tree") != "true":
        return ""
    out = ["", "## git 현재 상태 (compact 시점)", f"- 브랜치: `{run('branch', '--show-current')}`", "", "```",
           run("status", "--short")[:4000] or "(변경 없음)", "```", "", "최근 커밋:", "```",
           run("log", "--oneline", "-10"), "```", "", "커밋 안 된 변경 요약:", "```", run("diff", "--stat", "HEAD")[-3000:] or "(없음)", "```"]
    return "\n".join(out)


def k(n):
    return f"{n // 1000}k"


def turn_done(inp):
    """decide(작은 모델)로 이 턴이 작업 경계(보고·커밋·PR·사용자 답 기다림)에서 끝났는지 본다. 판정하지 못하면 None.
    큰 모델에게 판단을 물으면 그때마다 250k 넘는 컨텍스트를 다시 읽는데, 대부분은 아무것도 하지 않고 끝난다."""
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "decide"))
    try:
        from compact_question import compact_request
        from decide import decide
    except Exception:
        return None
    prompt, tools, last = "", [], inp.get("last_assistant_message") or ""
    try:
        with open(inp.get("transcript_path", ""), "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 2_000_000))
            lines = f.read().decode("utf-8", "ignore").splitlines()
    except Exception:
        lines = []
    for line in reversed(lines):
        try:
            d = json.loads(line)
        except Exception:
            continue
        if d.get("isSidechain"):
            continue
        c = (d.get("message") or {}).get("content")
        if d.get("type") == "assistant" and isinstance(c, list):
            tools[:0] = [x.get("name", "") for x in c if isinstance(x, dict) and x.get("type") == "tool_use"]
            if not last:
                last = "\n".join(x.get("text", "") for x in c if isinstance(x, dict) and x.get("type") == "text").strip()
        elif d.get("type") == "user" and not d.get("isMeta"):
            if isinstance(c, str) and c.strip():
                prompt = c
                break
            if isinstance(c, list) and not any(isinstance(x, dict) and x.get("type") == "tool_result" for x in c):
                prompt = "\n".join(x.get("text", "") for x in c if isinstance(x, dict) and x.get("type") == "text")
                break
    if not last:
        return None
    try:
        res = decide(compact_request(prompt, last, tools), timeout=7)
    except Exception:
        return None  # 판단 실패(시간 초과·claude 없음)는 폴백으로 넘긴다.
    return (res.get("answers") or {}).get("done")


def on_stop(inp):
    if not os.environ.get("PASEO_AGENT_ID") or inp.get("stop_hook_active"):
        return
    st = load(inp)
    if time.time() - st.get("queued_at", 0) < 15 * 60:
        return
    ctx = context_tokens(inp.get("transcript_path", ""))
    if ctx >= HARD_AT:
        reason = (f"[compact] 컨텍스트가 {k(ctx)} 로 상한 {k(HARD_AT)} 을 넘었습니다. precise-compact 스킬 절차대로 "
                  "지금 정밀 compact 를 예약하세요. 남은 일·받은 지시가 있으면 재개할 일로 넘겨 compact 뒤 이어 합니다.")
    elif ctx >= JUDGE_AT:
        done = turn_done(inp)
        if done:
            reason = (f"[compact] 컨텍스트가 {k(ctx)} 이고(판단 구간 {k(JUDGE_AT)}~{k(HARD_AT)}) 이 턴이 작업 경계에서 끝났습니다. "
                      "precise-compact 스킬 절차를 실행하세요. 작업 도중이면 아무것도 하지 말고 그대로 턴을 끝내세요.")
        elif done is None and ctx >= st.get("reminded_ctx", 0) + REMIND_STEP:
            st["reminded_ctx"] = ctx
            save(inp, st)
            reason = (f"[compact] 컨텍스트가 {k(ctx)} 입니다(판단 구간 {k(JUDGE_AT)}~{k(HARD_AT)}). 방금 작업 단락(커밋·PR·단계 완료·"
                      "보고)이 끝났으면 precise-compact 스킬 절차를 실행하세요. 작업 도중이면 아무것도 하지 말고 그대로 턴을 끝내세요.")
        else:
            return
    else:
        return
    print(json.dumps({"decision": "block", "reason": reason}, ensure_ascii=False))


def on_tool(inp):
    """긴 턴(워커가 한 턴에 수백 호출)은 Stop 훅이 돌지 못해 안전망 약 500k 까지 간다. 도구 호출 뒤에 상한을 알린다."""
    if not os.environ.get("PASEO_AGENT_ID") or inp.get("agent_id"):
        return
    st = load(inp)
    now = time.time()
    if now - st.get("queued_at", 0) < 15 * 60 or now - st.get("tool_checked_at", 0) < 30:
        return
    st["tool_checked_at"] = now
    ctx = context_tokens(inp.get("transcript_path", ""))
    if ctx < HARD_AT:
        st["tool_reminded_ctx"] = 0
    elif ctx >= st.get("tool_reminded_ctx", 0) + REMIND_STEP:
        st["tool_reminded_ctx"] = ctx
        msg = (f"[compact] 컨텍스트가 {k(ctx)} 로 상한 {k(HARD_AT)} 을 넘었는데 한 턴이 이어져 Stop 훅이 돌지 못했습니다. "
               "지금 단계를 마무리할 수 있는 지점에서 precise-compact 스킬 절차(메모 → 예약)를 하고 턴을 끝내세요. "
               "남은 일은 재개할 일로 넘기면 compact 뒤 이어 합니다.")
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": msg}}, ensure_ascii=False))
    save(inp, st)


def on_prompt(inp):
    prompt = (inp.get("prompt") or "").lstrip()
    if "/compact 정밀 compact" in prompt and not prompt.startswith("/compact"):
        # Paseo 가 대기 중이던 다른 메시지(알림 등)와 합쳐 보내면 슬래시 명령으로 실행되지 않는다.
        print("[compact] 예약한 /compact 가 다른 메시지와 합쳐져 실행되지 않았습니다. 이 메시지에 지시가 있으면 지금 하거나, "
              "컨텍스트가 상한을 넘었으면 메모 4·5절에 적고 재개할 일로 넘겨 precise-compact 스킬 3단계(예약)를 다시 하세요. "
              "하위 세션이면 미룬 사실을 상위에 한 줄 보고합니다.")
    ctx = context_tokens(inp.get("transcript_path", ""))
    if ctx >= NOTIFY_AT:
        print(f"[context] 현재 컨텍스트는 약 {k(ctx)} 토큰입니다.")


def merged_messages(args):
    """예약한 `/compact 정밀 compact` 뒤에 Paseo 가 합쳐 붙인 메시지(사용자 입력·알림 등)를 돌려준다.
    합쳐지면 그 메시지는 /compact 의 요약 지시 인자로만 쓰이고 모델 턴이 생기지 않는다."""
    m = re.match(r"\s*정밀 compact\s*(?:<paseo-message [^>]*/>)?", args or "")
    if not m:
        return ""
    rest = args[m.end():]
    kinds = re.findall(r'<paseo-message kind="([^"]+)"', rest)
    text = re.sub(r"<paseo-message [^>]*/>", "", rest).strip()
    if not text:
        return ""
    who = "사용자" if "user-message" in kinds else "다른 세션·알림"
    return f"[compact 중 받은 메시지] compact 예약과 합쳐져 처리되지 않았던 메시지입니다(보낸 쪽: {who}). 지금 처리하세요:\n\n{text}"


def on_precompact(inp):
    cwd = inp.get("cwd") or os.getcwd()
    try:
        snap = render(extract(inp.get("transcript_path", ""))) + live_git(cwd)
    except Exception as e:
        # 옛 스냅샷이 이번 compact 직전 상태로 복원되지 않게 실패를 남긴다.
        snap = f"# 기계 추출 실패\n\n`{type(e).__name__}: {e}`. 트랜스크립트를 recall.py 로 찾아 확인합니다.\n"
    open(path(inp, "md"), "w", encoding="utf-8").write(snap)
    st = load(inp)
    st.pop("queued_at", None)
    carry = merged_messages(inp.get("custom_instructions"))
    if carry:
        st["carry"] = carry
        st["carry_at"] = time.time()
    st["reminded_ctx"] = 0
    save(inp, st)
    print(open(TEMPLATE, encoding="utf-8").read())


# Claude Code 는 훅 출력이 1만 자를 넘으면 통째로 파일로 빼고 앞 2KB 만 보여 준다(파일로 빠진 최소 출력 10,235자).
# 그러면 메모·재개 지시가 뒤에 있어 모델이 못 본다. 한도 안에 들도록 절마다 잘라 넣고 전체 파일을 읽게 한다.
RESTORE_LIMIT = 9000
# 기계 추출 절 이름 → (비중, 자를 때 남길 쪽). 시간순 목록은 최근(뒤쪽)을 남긴다.
SNAP_WEIGHTS = [("마지막 어시스턴트", 3, "head"), ("사용자 요청 원문", 4, "tail"), ("수정한 파일", 2, "head"),
                ("커밋 메시지", 2, "head"), ("git 현재 상태", 2, "head"), ("사용자 결정", 2, "tail"),
                ("최근 도구 에러", 1, "head"), ("최근 검증", 1, "head"), ("턴별 마지막", 2, "tail")]
# 세션 메모 절 번호 → 비중. 진행 상태·다음 단계가 가장 중요하다.
NOTE_WEIGHTS = {"4": 4, "5": 4, "6": 2, "1": 2, "7": 1, "2": 1, "3": 1}


def split_sections(text):
    head, *secs = re.split(r"(?m)^(?=## )", text)
    return head, secs


def clip(text, cap, side):
    if len(text) <= cap:
        return text
    lines = text.split("\n")
    title, body = lines[0], lines[1:]
    kept, size = [], len(title) + 40
    for line in (reversed(body) if side == "tail" else body):
        if size + len(line) + 1 > cap:
            break
        kept.append(line)
        size += len(line) + 1
    if side == "tail":
        kept.reverse()
    note = f"(… 앞부분 {len(body) - len(kept)}줄 생략)" if side == "tail" else f"(… 뒷부분 {len(body) - len(kept)}줄 생략)"
    return "\n".join([title, note, *kept] if side == "tail" else [title, *kept, note]) + "\n"


def fit(secs, weigh, budget):
    """절마다 비중만큼 몫을 나누고, 몫보다 짧은 절이 남긴 자리는 긴 절에 다시 나눈다."""
    items = [(sec, *weigh(sec)) for sec in secs]
    caps = {}
    left, rest = budget, list(range(len(items)))
    while rest:
        total = sum(items[i][1] for i in rest) or 1
        short = [i for i in rest if len(items[i][0]) <= left * items[i][1] / total]
        if not short:
            for i in rest:
                caps[i] = int(left * items[i][1] / total)
            break
        for i in short:
            caps[i] = len(items[i][0])
            left -= caps[i]
        rest = [i for i in rest if i not in short]
    return "".join(clip(sec, caps[i], side) for i, (sec, _, side) in enumerate(items))


def snap_weight(sec):
    for name, weight, side in SNAP_WEIGHTS:
        if sec.startswith(f"## {name}"):
            return weight, side
    return 1, "head"


def note_weight(sec):
    m = re.match(r"## (\d)", sec)
    return NOTE_WEIGHTS.get(m.group(1) if m else "", 1), "head"


def on_restore(inp):
    snap, notes = path(inp, "md"), path(inp, "notes.md")
    if not os.path.exists(snap) or time.time() - os.path.getmtime(snap) > 6 * 3600:
        return
    header = ("[compact 뒤 복원] 아래는 compact 직전에 저장한 상태입니다. 믿을 순서: 기계 추출(트랜스크립트·git 원문) > 세션 메모 > 요약. "
              "세션 메모는 모델이 쓴 것이라 틀릴 수 있으니, 기계 추출과 다르면 기계 추출을 따릅니다.\n")
    snap_text = open(snap, encoding="utf-8").read()
    notes_text = open(notes, encoding="utf-8").read() if os.path.exists(notes) else ""
    transcript = inp.get("transcript_path")
    recall_text = ""
    if transcript:
        transcript = slash(transcript)
        recall = slash(os.path.join(os.path.dirname(os.path.abspath(__file__)), "recall.py"))
        recall_text = (f"\n## compact 전 원문 검색\ncompact 전 대화·도구 결과 원문은 `{transcript}` 에 그대로 있습니다. 요약·메모에 없는 세부"
                       f"(경로·값·에러 원문·결정 이유·사용자 발언)가 필요하면 추측하지 말고 `python3 {recall} {transcript} <검색어...>` 로 찾고, "
                       "`--show <번호>` 로 기록 전체를 봅니다.\n")
    st = load(inp)
    resume = st.pop("resume", None)
    fresh = time.time() - st.pop("resume_at", 0) < 30 * 60  # 합쳐져 실행 안 된 옛 예약이 나중 compact 에 붙지 않게
    carry = st.pop("carry", None)
    if time.time() - st.pop("carry_at", 0) > 30 * 60:
        carry = None  # compact 가 실패해 남은 옛 메시지를 나중 compact 에 다시 보내지 않는다.
    save(inp, st)
    wake = []
    if resume and fresh:
        wake.append(f"[compact 뒤 재개] compact 전에 남긴 할 일입니다. 위 복원 상태와 메모를 보고 이어 하세요: {resume}")
    if carry:
        wake.append(carry)
    wake_text = ""
    if wake and os.environ.get("PASEO_AGENT_ID"):
        # 지금은 compact 턴 안이다. paseo send 는 이 턴이 끝난 뒤 큐로 들어가 세션을 깨운다. 따로 보내도 큐에서 합쳐지므로 한 번에 보낸다.
        message = ["--prompt", "\n\n".join(wake)]
        if WINDOWS:  # paseo.cmd 는 줄바꿈이 든 인자를 받지 못한다
            message = ["--prompt-file", path(inp, "wake.md")]
            with open(message[1], "w", encoding="utf-8") as f:
                f.write("\n\n".join(wake))
        subprocess.Popen(["paseo", "send", key(inp), "--no-wait", *message], creationflags=NO_WINDOW,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        wake_text = "\n[compact 뒤 재개] 이 세션에 아래 메시지를 다시 보냈습니다:\n" + "\n\n".join(wake) + "\n"
    age = os.path.getmtime(snap) - os.path.getmtime(notes) if notes_text else 0
    when = "compact 직전" if age < 30 * 60 else f"{age / 3600:.1f}시간 전(이번 compact 전에 갱신 안 됨, 4·5절은 옛 상태일 수 있음)"
    notes_title = f"\n# 세션 메모 (`{notes}`, {when} 모델이 작성, 틀릴 수 있음. 다음 정밀 compact 때 이 파일을 갱신합니다)\n\n" if notes_text else ""

    full = header + "\n" + snap_text + "\n" + recall_text + wake_text + notes_title + notes_text
    if len(full) <= RESTORE_LIMIT:
        print(full)
        return
    # 한도를 넘으면 재개 지시·메모를 앞에 두고, 각 파일을 절마다 잘라 넣은 뒤 전체 파일을 읽게 한다.
    def guide_for(with_notes):
        target = f"세션 메모 `{notes}` 전체와 기계 추출" if with_notes else "기계 추출"
        return (f"\n이 출력은 훅 한도(1만 자)에 맞춰 절마다 잘랐습니다. 이어 하기 전에 Read 로 {target} "
                f"`{snap}`({len(snap_text) // 1000}k자)의 필요한 절을 읽습니다.\n")
    guide = guide_for(bool(notes_text))
    budget = RESTORE_LIMIT - len(header) - len(guide) - len(recall_text) - len(wake_text) - len(notes_title) - 200
    notes_budget = min(len(notes_text), budget // 2) if notes_text else 0
    snap_head, snap_secs = split_sections(snap_text)
    snap_part = snap_head + fit(snap_secs, snap_weight, budget - notes_budget - len(snap_head))
    notes_part = ""
    if notes_text:
        notes_head, note_secs = split_sections(notes_text)
        notes_part = notes_head + fit(note_secs, note_weight, notes_budget - len(notes_head))
    if notes_part == notes_text:
        guide = guide_for(False)
    print(header + guide + wake_text + notes_title + notes_part + "\n" + snap_part + recall_text)


def on_queued(inp):
    st = load(inp)
    st["queued_at"] = time.time()
    if len(sys.argv) > 2 and sys.argv[2].strip():
        st["resume"], st["resume_at"] = sys.argv[2].strip(), time.time()
    else:
        st.pop("resume", None)
        st.pop("resume_at", None)
    save(inp, st)


if __name__ == "__main__":
    event = sys.argv[1]
    try:
        inp = json.load(sys.stdin) if event != "queued" else {}
    except Exception:
        inp = {}
    try:
        {"stop": on_stop, "tool": on_tool, "prompt": on_prompt, "precompact": on_precompact, "restore": on_restore, "queued": on_queued}[event](inp)
    except Exception as e:  # 훅 실패가 세션을 막지 않게 한다
        print(f"compact hook {event} 실패: {e}", file=sys.stderr)
    sys.exit(0)
