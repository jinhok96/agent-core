#!/usr/bin/env python3
"""최근 14일 트랜스크립트의 사용 실태를 model-guide/work-environment.md 「측정」 절에 다시 쓴다."""
import collections, datetime, glob, json, os, re, statistics, time

DAYS = 14
HOME = os.path.expanduser("~/.claude")
DOC = f"{HOME}/model-guide/work-environment.md"
cut = time.time() - DAYS * 86400
tools, models = collections.Counter(), collections.Counter()
ctx, turns, subs, compacts = [], [], 0, 0

for path in glob.glob(f"{HOME}/projects/**/*.jsonl", recursive=True):
    if os.path.getmtime(path) < cut:
        continue
    is_sub, peak, users, seen = "/subagents/" in path, 0, 0, set()
    for line in open(path, errors="ignore"):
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

ctx.sort()
total = sum(tools.values()) or 1
lines = [
    "<!-- 측정:시작 -->",
    f"## 측정 (최근 {DAYS}일, {datetime.date.today()})",
    "",
    f"- 세션 {len(ctx)}개, 서브에이전트 {subs}개, compact {compacts}회",
    f"- 세션 최대 컨텍스트: 중앙값 {statistics.median(ctx) / 1000:.0f}K, 상위 10% {ctx[int(len(ctx) * 0.9)] / 1000:.0f}K 토큰. 세션당 사용자 메시지 중앙값 {statistics.median(turns):.0f}개",
    "- 모델 응답 수: " + ", ".join(f"{m}{'(서브)' if s else ''} {n:,}" for (m, s), n in models.most_common(10)),
    "- 도구 호출 비중: " + ", ".join(f"{t} {n * 100 / total:.0f}%" for t, n in tools.most_common(8)),
    "<!-- 측정:끝 -->",
]
text = open(DOC).read()
open(DOC, "w").write(re.sub(r"<!-- 측정:시작 -->.*<!-- 측정:끝 -->", lambda _: "\n".join(lines), text, flags=re.S))
print("\n".join(lines[1:-1]))
