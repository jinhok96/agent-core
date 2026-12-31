"""트랜스크립트에서 compact 뒤에 다시 넣을 상태를 기계적으로 뽑는다(모델 판단 없음).

사용: python3 extract.py <transcript.jsonl> [cut_line]
cut_line 을 주면 그 줄 앞까지만 본다(검증용).
"""
import json
import os
import re
import sys
from collections import OrderedDict

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import host  # noqa: E402,F401

EDIT_TOOLS = {"Edit", "Write", "MultiEdit", "NotebookEdit"}
CHECK_RE = re.compile(r"\b(test|vitest|jest|lint|eslint|tsc|check-types|typecheck|verify\.sh|build|playwright|pytest)\b")
# 사람이 쓰지 않은 자동 메시지는 사용자 요청으로 세지 않는다(memory-dream/prepare.py 의 SKIP_PREFIXES 와 맞춤).
SKIP_PREFIX = ("<command-", "<local-command", "<system-reminder>", "[session-keeper]", "<task-notification>", "Caveat:",
               "[auto-resume]", "[scheduled-resume]", "[Image", "[Request interrupted", "Stop hook feedback:",
               "Paseo change request update", "[하위 턴 종료]", "[usage-window-anchor]",
               "[Your previous response had no visible output", "[compact 뒤", "[compact 중")


def text_of(content):
    if isinstance(content, str):
        return content
    out = []
    for x in content or []:
        if isinstance(x, dict) and x.get("type") == "text":
            out.append(x.get("text", ""))
    return "\n".join(out)


def result_text(content):
    if isinstance(content, str):
        return content
    return "\n".join(x.get("text", "") for x in content or [] if isinstance(x, dict) and x.get("type") == "text")


def clip(s, n):
    s = s.strip()
    return s if len(s) <= n else s[: n // 2] + f"\n…(중략 {len(s) - n}자)…\n" + s[-n // 2 :]


def extract(path, cut=None):
    users, edits, commits, prs, checks, errors = [], OrderedDict(), [], OrderedDict(), [], []
    todos, last_text, branch, cwd, agents = None, "", None, None, OrderedDict()
    turns, decisions, turn_text = [], [], ""  # 턴마다 마지막 어시스턴트 글(결론·보고), AskUserQuestion 답
    pending = {}  # tool_use_id -> (name, input)
    for i, line in enumerate(open(path, errors="ignore", encoding="utf-8")):
        if cut is not None and i >= cut:
            break
        try:
            d = json.loads(line)
        except Exception:
            continue
        if d.get("subtype") == "compact_boundary":
            # 이전 compact 앞부분은 이미 요약에 들어갔다. 사용자 요청·파일 기록은 누적으로 유지한다.
            pass
        branch = d.get("gitBranch") or branch
        cwd = d.get("cwd") or cwd
        m = d.get("message") or {}
        if d.get("isSidechain"):
            continue
        if d.get("type") == "user":
            c = m.get("content")
            if isinstance(c, list):
                for x in c:
                    if isinstance(x, dict) and x.get("type") == "tool_result":
                        name, inp = pending.pop(x.get("tool_use_id"), (None, {}))
                        txt = result_text(x.get("content"))
                        if name == "AskUserQuestion" and not x.get("is_error"):
                            decisions.append((d.get("timestamp", "")[:16], txt))
                        if x.get("is_error"):
                            errors.append((name, clip(str(inp.get("command") or inp.get("file_path") or ""), 200), clip(txt, 600)))
                        if name == "Bash" and CHECK_RE.search(inp.get("command", "")):
                            checks.append((clip(inp["command"], 200), "FAIL" if x.get("is_error") else "OK", clip(txt, 300)))
                        # 조회한 남의 PR 이 섞이지 않게 이 세션이 연 PR(gh pr create 결과)만 센다.
                        if name == "Bash" and "gh pr create" in inp.get("command", ""):
                            for u in re.findall(r"https://github\.com/[\w.-]+/[\w.-]+/pull/\d+", txt):
                                prs[u] = None
                        # 커밋은 성공한 것만 남긴다(훅 실패·변경 없음으로 끝난 커밋을 커밋된 것으로 믿지 않게).
                        if name == "Bash" and not x.get("is_error"):
                            mm = re.search(r"git commit[^\n]*?-m\s+(\"[^\"]*\"|'[^']*'|\S+)", inp.get("command", ""))
                            if mm:
                                commits.append(clip(mm.group(1).strip("\"'"), 200))
            t = text_of(c)
            if t.strip() and not d.get("isMeta") and not d.get("isCompactSummary") and not t.lstrip().startswith(SKIP_PREFIX):
                users.append((d.get("timestamp", "")[:16], t))
                if turn_text:
                    turns.append((d.get("timestamp", "")[:16], turn_text))
                    turn_text = ""
        elif d.get("type") == "assistant":
            for x in m.get("content") or []:
                if not isinstance(x, dict):
                    continue
                if x.get("type") == "text" and x.get("text", "").strip():
                    last_text = turn_text = x["text"]
                if x.get("type") != "tool_use":
                    continue
                name, inp = x.get("name", ""), x.get("input") or {}
                pending[x.get("id")] = (name, inp)
                if name in EDIT_TOOLS and inp.get("file_path"):
                    edits[inp["file_path"]] = edits.get(inp["file_path"], 0) + 1
                    edits.move_to_end(inp["file_path"])
                if name in ("TodoWrite",):
                    todos = [(t.get("status"), t.get("content")) for t in inp.get("todos", [])]
                if name.endswith("send_agent_prompt") and inp.get("agentId"):
                    agents[inp["agentId"]] = None
    return dict(users=users, edits=edits, commits=commits, prs=list(prs), checks=checks, errors=errors,
                todos=todos, last_text=last_text, branch=branch, cwd=cwd, agents=list(agents),
                turns=turns, decisions=decisions)


def render(s):
    out = ["# 기계 추출 상태 (트랜스크립트에서 자동 생성, 요약 아님)", ""]
    out.append(f"- 작업 폴더: `{s['cwd']}`  브랜치: `{s['branch']}`")
    if s["prs"]:
        out.append("- PR: " + " ".join(s["prs"][-5:]))
    if s["agents"]:
        out.append("- 메시지를 보낸 Paseo 에이전트: " + ", ".join(f"`{a}`" for a in s["agents"][-5:]))
    users = s["users"]
    out += ["", f"## 사용자 요청 원문 ({len(users)}개, 오래된 것은 앞부분만)"]
    for k, (ts, t) in enumerate(users):
        recent = k >= len(users) - 12 or k < 2
        out.append(f"- [{ts}] " + clip(t, 2500 if recent else 300).replace("\n", "\n  "))
    out += ["", f"## 수정한 파일 ({len(s['edits'])}개, 최근 수정 순)"]
    for p, n in reversed(list(s["edits"].items())[-40:]):
        out.append(f"- `{p}` (편집 {n}회)")
    if s["commits"]:
        out += ["", "## 커밋 메시지"] + [f"- {c}" for c in s["commits"][-15:]]
    if s["checks"]:
        out += ["", "## 최근 검증 명령과 결과"]
        for cmd, st, txt in s["checks"][-6:]:
            out.append(f"- {st} `{cmd}`\n  " + txt.replace("\n", "\n  "))
    if s["errors"]:
        out += ["", "## 최근 도구 에러 원문"]
        for name, arg, txt in s["errors"][-6:]:
            out.append(f"- {name} `{arg}`\n  " + txt.replace("\n", "\n  "))
    if s["todos"]:
        out += ["", "## 마지막 작업 목록"] + [f"- [{st}] {c}" for st, c in s["todos"]]
    if s["decisions"]:
        out += ["", f"## 사용자 결정 (AskUserQuestion 답 원문, {len(s['decisions'])}개)"]
        out += [f"- [{ts}] " + clip(t, 800).replace("\n", "\n  ") for ts, t in s["decisions"][-20:]]
    if s["turns"]:
        turns = s["turns"]
        out += ["", f"## 턴별 마지막 어시스턴트 메시지 ({len(turns)}턴, 시각은 다음 사용자 요청 시각, 오래된 것은 앞부분만)"]
        for k, (ts, t) in enumerate(turns[-40:]):
            out.append(f"- [{ts}] " + clip(t, 1200 if k >= len(turns[-40:]) - 10 else 250).replace("\n", "\n  "))
    if s["last_text"]:
        out += ["", "## 마지막 어시스턴트 메시지 원문", clip(s["last_text"], 3000)]
    return "\n".join(out)


if __name__ == "__main__":
    cut = int(sys.argv[2]) if len(sys.argv) > 2 else None
    print(render(extract(sys.argv[1], cut)))
