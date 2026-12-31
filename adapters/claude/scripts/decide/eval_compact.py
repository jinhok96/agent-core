#!/usr/bin/env python3
"""compact 판단을 채점한다. 정답 = 큰 모델이 실제로 precise-compact 를 불렀는가. 사용: eval_compact.py <compact_turns.jsonl>"""
import json, os, statistics, sys
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, os.path.dirname(__file__))
from decide import decide  # noqa: E402
from compact_question import compact_request  # noqa: E402

rows = [json.loads(l) for l in open(sys.argv[1], encoding="utf-8")]
def run(r):
    req = compact_request(r["prompt"], r["last_text"], r["tools"]); req["model"] = "haiku"; req["effort"] = "low"
    res = decide(req, timeout=120)
    return r, (res.get("answers") or {}).get("done"), res
tp = fp = fn = tn = err = 0; ms = []; cost = []
with ThreadPoolExecutor(8) as ex:
    for r, h, res in ex.map(run, rows):
        if h is None: err += 1; continue
        ms.append(res["ms"]); cost.append(res.get("cost") or 0); g = r["compacted"]
        tp += h and g; fp += h and not g; fn += (not h) and g; tn += (not h) and (not g)
        if h != g: print("MISS", "pred", h, "gold", g, r["id"], r["last_text"][-160:].replace("\n", " "), file=sys.stderr)
ms.sort()
print(json.dumps(dict(n=len(rows), err=err, tp=tp, fp=fp, fn=fn, tn=tn, precision=round(tp / max(tp + fp, 1), 3), recall=round(tp / max(tp + fn, 1), 3),
                      accuracy=round((tp + tn) / max(len(ms), 1), 3), mean_usd=round(statistics.mean(cost), 6), p50_ms=ms[len(ms) // 2], p95_ms=ms[int(len(ms) * .95)]), ensure_ascii=False))
