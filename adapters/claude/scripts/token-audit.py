#!/usr/bin/env python3
"""Claude Code 토큰 사용량 감사.

~/.claude/projects/ 의 트랜스크립트(jsonl)를 읽어 세션별·서브에이전트별 비용과
세션 정책(작업 세션·분배 세션, hooks/orchestrator-policy) 준수 여부를 집계한다.

사용법:
    python3 ~/.claude/scripts/token-audit.py <시작 ISO> [<끝 ISO>] [--branch <정규식>]
    python3 ~/.claude/scripts/token-audit.py 2026-11-06 2026-11-13
    python3 ~/.claude/scripts/token-audit.py 2026-11-13 --branch 'my-feature'   # PR 브랜치 하나의 세션만

시각은 트랜스크립트의 UTC timestamp 와 문자열 비교하므로 'YYYY-MM-DD' 나 'YYYY-MM-DDTHH:MM' 이면 된다.
세션은 첫 줄의 timestamp 로 구간에 배정한다. --branch 는 세션 기록의 gitBranch 에 맞춘다.
재작업(Auto-fix 회차·리뷰 뒤 수정 커밋)은 트랜스크립트가 아니라 PR 에서 센다.
응답 하나가 블록마다 기록 여러 줄로 나뉘고 줄마다 같은 usage 가 붙으므로 message.id 로 한 번만 센다(2026-W49 부터).
예약 루틴 세션(첫 프롬프트에 scheduled-tasks/<이름>/SKILL.md)은 「루틴」 절에 실행마다 따로 모은다.
"""
import argparse
import collections
import glob
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from host import TMP, TMP_PROJECT, WINDOWS  # noqa: E402

# 모델 id 접두어 → (입력, 출력, 캐시 읽기) USD/MTok. 긴 접두어를 먼저 둔다.
# claude-api 스킬 모델 표(2026-11-03 캐시) 기준. 캐시 읽기 값이 표에 없는 모델은 입력의 0.1배로 둔다.
# Haiku 5.5 는 프롬프트 100K 이하 단가($0.10/$0.50)이고 캐시 읽기는 0.1배 추정이다.
PRICES = [
    ("claude-fable-5-2", (8, 40, 0.20)),
    ("claude-opus-5-5", (4, 20, 0.20)),
    ("claude-opus-5-6", (4, 20, 0.20)),
    ("claude-opus-5", (5, 25, 0.50)),
    ("claude-opus-4", (5, 25, 0.50)),
    ("claude-sonnet-5-5", (2, 10, 0.10)),
    ("claude-sonnet-5-6", (2, 10, 0.10)),
    ("claude-sonnet-5", (2, 10, 0.20)),
    ("claude-sonnet-4", (3, 15, 0.30)),
    ("claude-haiku-5-5", (0.10, 0.50, 0.01)),
    ("claude-haiku-4", (1, 5, 0.10)),
]
CACHE_WRITE = {"5m": 1.25, "1h": 2.0}  # 입력 단가 배수
FAST = 2.0  # speed "fast" 는 표준 단가의 2배(Opus 5.5)
GENERIC_AGENTS = {"Explore", "general-purpose", "claude", "Plan"}
WRITER_AGENTS = {"code-implementer", "refactor-mechanic", "docs-writer"}  # 작업 세션 정책이 맡기지 않는 위임
ROUTINE = re.compile(r"scheduled-tasks/([\w-]+)/SKILL\.md")  # signals.mjs 와 같은 기준
DISPATCH_OK = re.compile(r"/\.claude/(dispatch/|projects/[^/]+/memory/)|^(/private)?/tmp/claude-" + (f"|^{re.escape(TMP)}/claude/" if WINDOWS else ""))


def cost(model, usage):
    """호출 1건의 USD."""
    if not model or model.startswith("<"):
        return 0.0
    pin, pout, pread = next((v for k, v in PRICES if model.startswith(k)), PRICES[1][1])  # 모르는 모델은 Opus 5.5 단가
    created = usage.get("cache_creation") or {}
    if created:
        write = created.get("ephemeral_5m_input_tokens", 0) * CACHE_WRITE["5m"] + created.get(
            "ephemeral_1h_input_tokens", 0
        ) * CACHE_WRITE["1h"]
    else:
        write = usage.get("cache_creation_input_tokens", 0) * CACHE_WRITE["5m"]
    usd = (
        usage.get("input_tokens", 0) * pin
        + write * pin
        + usage.get("cache_read_input_tokens", 0) * pread
        + usage.get("output_tokens", 0) * pout
    ) / 1e6
    return usd * (FAST if usage.get("speed") == "fast" else 1)


def read_jsonl(path):
    try:
        for line in open(path, errors="replace", encoding="utf-8"):
            try:
                yield json.loads(line)
            except ValueError:
                continue
    except OSError:
        return


def session_start(path):
    for rec in read_jsonl(path):
        if rec.get("timestamp"):
            return rec["timestamp"]
    return ""


def tool_uses(content):
    return [b for b in content if isinstance(b, dict) and b.get("type") == "tool_use"] if isinstance(content, list) else []


def text_of(content):
    if isinstance(content, str):
        return content
    return " ".join(b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text") if isinstance(content, list) else ""


def audit_session(path):
    s = collections.Counter()
    s["branch"], s["dispatch"], s["routine"] = "", False, None
    seen = set()
    for rec in read_jsonl(path):
        if rec.get("forkedFrom"):  # fork 세션이 부모 기록을 복사한 줄(같은 응답을 부모와 fork 마다 다시 세지 않는다)
            continue
        if rec.get("gitBranch") and not s["branch"]:
            s["branch"] = rec["gitBranch"]
        if rec.get("type") == "system" and rec.get("subtype") == "compact_boundary":
            s["compactions"] += 1
        msg = rec.get("message") if isinstance(rec.get("message"), dict) else {}
        content = msg.get("content")
        if rec.get("type") == "user" and isinstance(content, str) and not content.startswith("<"):
            s["user_msgs"] += 1
        if s["routine"] is None and rec.get("type") == "user" and not rec.get("isMeta"):
            txt = text_of(content).lstrip()
            if txt and not txt.startswith("<"):
                m = ROUTINE.search(txt)
                s["routine"] = m.group(1) if m else ""
        usage = msg.get("usage")
        if rec.get("type") != "assistant" or not usage or msg.get("id") in seen:
            continue
        if msg.get("id"):
            seen.add(msg["id"])
        s["calls"] += 1
        s["main_usd"] += cost(msg.get("model", ""), usage)
        ctx = usage.get("input_tokens", 0) + usage.get("cache_creation_input_tokens", 0) + usage.get("cache_read_input_tokens", 0)
        s["max_ctx"] = max(s["max_ctx"], ctx)
        for b in tool_uses(content):
            name, inp = b.get("name", ""), b.get("input") or {}
            if "Claude_Browser" in name or "claude-in-chrome" in name:
                s["browser"] += 1
            elif name == "Bash":
                cmd = inp.get("command", "")
                if "state/dispatch/" in cmd and "touch" in cmd:
                    s["dispatch"] = True
                if "ui-diff.mjs" in cmd:
                    s["ui_diff"] += 1
                if "gh pr merge" in cmd:
                    s["merges"] += 1
            elif name in ("Edit", "Write", "MultiEdit", "NotebookEdit"):
                target = inp.get("file_path") or inp.get("notebook_path") or ""
                target = target.replace(os.sep, "/")
                if not DISPATCH_OK.search(target):
                    s["code_edits"] += 1
            elif name.endswith("start_session"):
                s["sessions_started"] += 1

    subs = collections.defaultdict(collections.Counter)
    for agent_file in glob.glob(path[:-6] + "/subagents/*.jsonl"):
        try:
            atype = json.load(open(agent_file[:-6] + ".meta.json", encoding="utf-8")).get("agentType", "?")
        except (OSError, ValueError):
            atype = "?"
        subs[atype]["runs"] += 1
        sub_seen = set()
        for rec in read_jsonl(agent_file):
            msg = rec.get("message") if isinstance(rec.get("message"), dict) else {}
            if rec.get("type") == "assistant" and msg.get("usage") and msg.get("id") not in sub_seen:
                if msg.get("id"):
                    sub_seen.add(msg["id"])
                subs[atype]["calls"] += 1
                subs[atype]["usd"] += cost(msg.get("model", ""), msg["usage"])
                s["sub_model_usd:" + (msg.get("model") or "?")] += cost(msg.get("model", ""), msg["usage"])
    s["sub_usd"] = sum(v["usd"] for v in subs.values())
    return s, subs


def report(start, end, branch):
    rows, subs_all = [], collections.defaultdict(collections.Counter)
    skipped_tmp = 0
    for path in glob.glob(os.path.expanduser("~/.claude/projects/*/*.jsonl")):
        first = session_start(path)
        if not (start <= first <= end):
            continue
        # /private/tmp 시험 공간(compact 평가용 세션 복사본·플러그인 시험)은 남의 기록을 복사해 비용이 겹친다
        if os.path.basename(os.path.dirname(path)).startswith(tuple(f"{name}-" for name in TMP_PROJECT)):
            skipped_tmp += 1
            continue
        s, subs = audit_session(path)
        if not s["calls"] or (branch and not re.search(branch, s["branch"])):
            continue
        rows.append((first[:16], os.path.basename(path)[:8], s, subs))
        for k, v in subs.items():
            subs_all[k].update(v)
    if not rows:
        print(f"구간 {start} ~ {end} 에 해당하는 세션이 없습니다.")
        return

    main_usd = sum(r[2]["main_usd"] for r in rows)
    sub_usd = sum(r[2]["sub_usd"] for r in rows)
    print(f"구간: {start} ~ {end}{f'  브랜치 /{branch}/' if branch else ''}   세션 {len(rows)}개 (/private/tmp 시험 공간 {skipped_tmp}개 제외)\n")
    print(f"비용: 합계 ${main_usd + sub_usd:,.2f} (본체 ${main_usd:,.2f} · 서브에이전트 ${sub_usd:,.2f})")
    print(f"압축: {sum(r[2]['compactions'] for r in rows)}회   사용자 메시지: {sum(r[2]['user_msgs'] for r in rows)}개\n")

    print("== 세션 ==  (D = 분배 세션)")
    print(f"  {'시작(UTC)':16} {'id':8}  {'브랜치':30} {'본체$':>8} {'서브$':>8} {'최대 ctx':>9} {'압축':>4} {'사용자':>5}")
    for first, sid, s, _ in sorted(rows):
        mark = "D" if s["dispatch"] else " "
        print(
            f"{mark} {first:16} {sid:8}  {s['branch'][:30]:30} {s['main_usd']:8.2f} {s['sub_usd']:8.2f} "
            f"{s['max_ctx'] // 1000:8}K {s['compactions']:4} {s['user_msgs']:5}"
        )

    routines = [r for r in rows if r[2]["routine"]]
    if routines:
        print("\n== 루틴 ==  (실행마다 한 줄. 서브 모델별$ 는 판정 위임 모델 점검용)")
        print(f"  {'루틴':24} {'시작(UTC)':16} {'id':8} {'호출':>5} {'본체$':>8} {'서브$':>8} {'최대 ctx':>9}  서브 모델별$")
        for first, sid, s, _ in sorted(routines, key=lambda r: (r[2]["routine"], r[0])):
            models = " ".join(
                f"{k.split(':', 1)[1].replace('claude-', '')} {v:.2f}" for k, v in sorted(s.items()) if k.startswith("sub_model_usd:")
            )
            print(
                f"  {s['routine'][:24]:24} {first:16} {sid:8} {s['calls']:5} {s['main_usd']:8.2f} {s['sub_usd']:8.2f} "
                f"{s['max_ctx'] // 1000:8}K  {models}"
            )
        by = collections.defaultdict(list)
        for r in routines:
            by[r[2]["routine"]].append(r[2])
        print(f"  -- 루틴별 합계: {'루틴':24} {'실행':>4} {'합계$':>8} {'실행당$':>8} {'최대 ctx':>9}")
        for name, ss in sorted(by.items()):
            usd = sum(x["main_usd"] + x["sub_usd"] for x in ss)
            print(f"                  {name[:24]:24} {len(ss):4} {usd:8.2f} {usd / len(ss):8.2f} {max(x['max_ctx'] for x in ss) // 1000:8}K")

    print("\n== 서브에이전트 ==")
    for k, v in sorted(subs_all.items(), key=lambda x: -x[1]["usd"]):
        flag = "  <- 범용" if k in GENERIC_AGENTS else "  <- 작성 위임" if k in WRITER_AGENTS else ""
        print(f"  {k[:26]:28} 실행 {v['runs']:4}  호출 {v['calls']:6}  ${v['usd']:8.2f}{flag}")

    work = [r for r in rows if not r[2]["dispatch"]]
    disp = [r for r in rows if r[2]["dispatch"]]
    total = lambda rs, key: sum(r[2][key] for r in rs)  # noqa: E731
    print("\n== 정책 점검 ==")
    print(f"  작업 세션 {len(work)}개")
    print(f"    코드·문서 작성 위임 실행      {sum(r[3][k]['runs'] for r in work for k in WRITER_AGENTS):5}  (기대 0 — 사용자가 요청할 때만)")
    print(f"    범용 에이전트 실행            {sum(r[3][k]['runs'] for r in work for k in GENERIC_AGENTS):5}  (기대 0)")
    print(f"    메인 브라우저 도구 호출       {total(work, 'browser'):5}  (기대 0 — ui-verifier 로)")
    print(f"    하위 세션 시작                {total(work, 'sessions_started'):5}  (작업 세션은 띄우지 않는다)")
    print(f"    ui-diff 실행 / ui-verifier 실행 {total(work, 'ui_diff'):3} / {sum(r[3]['ui-verifier']['runs'] for r in work)}")
    if disp:
        print(f"  분배 세션 {len(disp)}개")
        print(f"    계획·메모리 밖 편집           {total(disp, 'code_edits'):5}  (기대 0 — 표식 전 편집 포함)")
        print(f"    메인 브라우저 도구 호출       {total(disp, 'browser'):5}  (기대 0)")
        print(f"    하위 세션 시작 / 머지         {total(disp, 'sessions_started'):3} / {total(disp, 'merges')}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("start")
    ap.add_argument("end", nargs="?", default="9999")
    ap.add_argument("--branch", default="")
    a = ap.parse_args()
    report(a.start, a.end, a.branch)
