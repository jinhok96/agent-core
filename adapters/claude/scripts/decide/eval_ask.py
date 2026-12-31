#!/usr/bin/env python3
"""ask-guard 판정을 채점한다. 정답(gold)은 Opus(high), 후보는 Haiku(low). 결과는 캐시해 다시 돌리면 이어 한다.
사용: eval_ask.py <ask_turns.jsonl> [음성 표본 수=300]"""
import json, os, random, statistics, sys
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(__file__))
from decide import decide  # noqa: E402
from ask_question import ask_request  # noqa: E402
from host import TMP_PROJECT  # noqa: E402  (scripts/ 는 decide 가 import 자리에 넣는다)

CACHE = os.path.expanduser("~/.claude/state/decide/ask_eval_cache.jsonl")
ENGINES = {"gold": ("opus", "high"), "haiku": ("haiku", "low")}


def load_cache():
    c = {}
    if os.path.exists(CACHE):
        for line in open(CACHE, encoding="utf-8"):
            r = json.loads(line)
            c[(r["id"], r["engine"])] = r
    return c


def run(item, engine):
    model, effort = ENGINES[engine]
    req = ask_request(item["last_text"])
    req.update(model=model, effort=effort, name=f"eval-ask-{engine}")
    res = decide(req, timeout=120)
    return {"id": item["id"], "engine": engine, "ask": (res.get("answers") or {}).get("ask"), "ms": res["ms"],
            "cost": res.get("cost"), "error": res.get("error")}


def main():
    rows = [json.loads(l) for l in open(sys.argv[1], encoding="utf-8")]
    rows = [r for r in rows if not r["project"].startswith(TMP_PROJECT)]
    neg_n = int(sys.argv[2]) if len(sys.argv) > 2 else 300
    random.seed(7)
    pos = [r for r in rows if r["regex"]]
    neg = random.sample([r for r in rows if not r["regex"]], neg_n)
    sample = pos + neg
    cache = load_cache()
    todo = [(it, e) for it in sample for e in ENGINES if (it["id"], e) not in cache or cache[(it["id"], e)]["ask"] is None]
    print(f"표본 {len(sample)} (정규식 양성 {len(pos)}, 음성 {len(neg)}), 새로 부를 것 {len(todo)}", file=sys.stderr)
    with ThreadPoolExecutor(8) as ex, open(CACHE, "a", encoding="utf-8") as f:
        for r in ex.map(lambda a: run(*a), todo):
            f.write(json.dumps(r, ensure_ascii=False) + "\n"); f.flush()
            cache[(r["id"], r["engine"])] = r
    report(sample, cache, len(rows), len(pos))


def report(sample, cache, total, pos_total):
    neg_total = total - pos_total
    neg_n = sum(1 for r in sample if not r["regex"])
    w = lambda r: 1 if r["regex"] else neg_total / neg_n  # 음성은 표본 추출이라 모집단 비율로 가중
    stats = {}
    for name, pred in {
        "regex": lambda r, h: r["regex"],
        "haiku": lambda r, h: h,
        "regex→haiku": lambda r, h: r["regex"] and h,
    }.items():
        tp = fp = fn = tn = 0.0
        for r in sample:
            g = cache.get((r["id"], "gold"), {}).get("ask"); h = cache.get((r["id"], "haiku"), {}).get("ask")
            if g is None or h is None: continue
            p = pred(r, h)
            if p and g: tp += w(r)
            elif p and not g: fp += w(r)
            elif not p and g: fn += w(r)
            else: tn += w(r)
        prec = tp / (tp + fp) if tp + fp else 0; rec = tp / (tp + fn) if tp + fn else 0
        stats[name] = dict(precision=round(prec, 3), recall=round(rec, 3), accuracy=round((tp + tn) / (tp + fp + fn + tn), 3),
                           fp_per_1000=round(1000 * fp / (tp + fp + fn + tn), 1), fn_per_1000=round(1000 * fn / (tp + fp + fn + tn), 1))
    hs = [c for (i, e), c in cache.items() if e == "haiku" and c["ask"] is not None]
    ms = sorted(c["ms"] for c in hs)
    stats["haiku_cost"] = dict(calls=len(hs), mean_usd=round(statistics.mean(c["cost"] or 0 for c in hs), 6),
                               p50_ms=ms[len(ms) // 2], p95_ms=ms[int(len(ms) * .95)])
    stats["gold_positive_rate"] = round(sum(1 for r in sample if cache.get((r["id"], "gold"), {}).get("ask")) / len(sample), 3)
    print(json.dumps(stats, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
