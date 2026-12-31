#!/usr/bin/env python3
"""최근 14일 트랜스크립트의 사용 실태를 ~/.claude/state/model-facts.md 에 쓴다. write-guide.sh 가 work-environment.md 뒤에 붙여 넘긴다.

설치한 파일(model-guide/)을 고치면 다음 apply 가 막히므로 측정은 따로 둔다."""
import collections, datetime, glob, json, os, statistics, sys, time
sys.path.insert(0, os.path.expanduser("~/.claude/scripts"))
import host  # noqa: E402,F401

DAYS = 14
HOME = os.path.expanduser("~/.claude")
DOC = f"{HOME}/state/model-facts.md"
cut = time.time() - DAYS * 86400
tools, models = collections.Counter(), collections.Counter()
ctx, turns, subs, compacts = [], [], 0, 0

for path in glob.glob(f"{HOME}/projects/**/*.jsonl", recursive=True):
    if os.path.getmtime(path) < cut:
        continue
    is_sub, peak, users, seen = f"{os.sep}subagents{os.sep}" in path, 0, 0, set()
    for line in open(path, errors="ignore", encoding="utf-8"):
        try:
            row = json.loads(line)
        except ValueError:
            continue
        msg = row.get("message") or {}
        if row.get("type") == "assistant":
            tools.update(b["name"] for b in msg.get("content") or [] if isinstance(b, dict) and b.get("type") == "tool_use")
            if msg.get("id") in seen or msg.get("model") == "<synthetic>":
                continue
            seen.add(msg.get("id"))
            models[(msg.get("model"), is_sub)] += 1
            u = msg.get("usage") or {}
            peak = max(peak, sum(u.get(k) or 0 for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")))
        elif row.get("type") == "user" and isinstance(msg.get("content"), str):
            users += 1
        elif row.get("subtype") == "compact_boundary":
            compacts += 1
    if is_sub:
        subs += 1
    elif peak > 30000:
        ctx.append(peak)
        turns.append(users)

if not ctx:
    sys.exit(f"최근 {DAYS}일 세션 기록이 없어 측정하지 못했습니다.")
ctx.sort()
total = sum(tools.values()) or 1
lines = [
    f"## 측정 (최근 {DAYS}일, {datetime.date.today()})",
    "",
    f"- 세션 {len(ctx)}개, 서브에이전트 {subs}개, compact {compacts}회",
    f"- 세션 최대 컨텍스트: 중앙값 {statistics.median(ctx) / 1000:.0f}K, 상위 10% {ctx[int(len(ctx) * 0.9)] / 1000:.0f}K 토큰. 세션당 사용자 메시지 중앙값 {statistics.median(turns):.0f}개",
    "- 모델 응답 수: " + ", ".join(f"{m}{'(서브)' if s else ''} {n:,}" for (m, s), n in models.most_common(10)),
    "- 도구 호출 비중: " + ", ".join(f"{t} {n * 100 / total:.0f}%" for t, n in tools.most_common(8)),
]
os.makedirs(os.path.dirname(DOC), exist_ok=True)
with open(DOC, "w", encoding="utf-8") as f:
    f.write("\n".join(lines) + "\n")
print("\n".join(lines))
