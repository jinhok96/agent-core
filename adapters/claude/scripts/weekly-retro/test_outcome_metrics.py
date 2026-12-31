"""outcome-metrics.py 알려진 값 대조 테스트. 실행: python3 -m unittest ~/.claude/scripts/weekly-retro/test_outcome_metrics.py"""
import importlib.util
import json
import os
import tempfile
import unittest

_spec = importlib.util.spec_from_file_location("om", os.path.join(os.path.dirname(__file__), "outcome-metrics.py"))
om = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(om)

OPUS = "claude-opus-5-5"


def call(mid, read, write, out=0, tools=()):
    return {"type": "assistant", "message": {"id": mid, "model": OPUS, "content": [{"type": "tool_use", "id": t, "name": n} for t, n in tools],
            "usage": {"input_tokens": 0, "cache_read_input_tokens": read, "cache_creation_input_tokens": write,
                      "cache_creation": {"ephemeral_1h_input_tokens": write}, "output_tokens": out}}}


def result(tid, size):
    return {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": tid, "content": "x" * size}]}}


class TranscriptTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        proj = os.path.join(self.root, "p")
        os.makedirs(os.path.join(proj, "s1", "subagents"))
        s1 = [
            {"timestamp": "2026-12-01T00:00:00Z", "cwd": "/repo"},
            call("m1", 0, 50_000, tools=[("t1", "Read")]),
            call("m1", 0, 50_000),  # 같은 message.id 는 한 번만
            result("t1", 40_000),
            call("m2", 400_000, 0, tools=[("t2", "Bash")]),
            result("t2", 100),
        ]
        s2 = [{"timestamp": "2026-12-02T00:00:00Z", "cwd": "/private/tmp/x"}, call("m3", 0, 10_000)]  # 시험 공간 제외
        s3 = [{"timestamp": "2026-11-20T00:00:00Z", "cwd": "/repo"}, call("m4", 0, 10_000)]  # 구간 밖
        for name, recs in (("s1", s1), ("s2", s2), ("s3", s3)):
            with open(os.path.join(proj, f"{name}.jsonl"), "w", encoding="utf-8") as f:
                f.write("\n".join(json.dumps(r) for r in recs))
        with open(os.path.join(proj, "s1", "subagents", "a.jsonl"), "w", encoding="utf-8") as f:
            f.write(json.dumps(call("m5", 0, 1_000_000)))

    def test_known_values(self):
        t = om.transcript_metrics("2026-11-29T00:00:00", "2026-12-07T00:00:00", root=self.root)
        self.assertEqual(t["sessions"], 1)
        # m1: 50K 쓰기 × $8/M = 0.40, m2: 400K 읽기 × $0.2/M = 0.08
        self.assertEqual(t["cost_main"], 0.48)
        self.assertEqual(t["cost_over_350k"], 0.08)
        self.assertEqual(t["sessions_over_350k"], 1)
        self.assertEqual(t["first_turn_cache_write_avg"], 50_000)
        self.assertEqual(t["big_results"], {"Read": 1})
        self.assertEqual(t["cost_sub"], 8.0)
        self.assertEqual(t["by_model"], {OPUS: [1, 0.48]})

    def test_deterministic(self):
        a = om.transcript_metrics("2026-11-29T00:00:00", "2026-12-07T00:00:00", root=self.root)
        b = om.transcript_metrics("2026-11-29T00:00:00", "2026-12-07T00:00:00", root=self.root)
        self.assertEqual(a, b)


class PrTest(unittest.TestCase):
    def test_known_values(self):
        prs = {
            "o/r": [
                {"number": 1, "createdAt": "2026-12-01T00:00:00Z", "mergedAt": "2026-12-01T10:00:00Z", "baseRefName": "main",
                 "commits": [{"committedDate": "2026-11-30T23:00:00Z"}, {"committedDate": "2026-12-01T05:00:00Z"}]},
                {"number": 2, "createdAt": "2026-12-02T00:00:00Z", "mergedAt": "2026-12-03T00:00:00Z", "baseRefName": "dev", "commits": []},
                {"number": 3, "createdAt": "2026-11-01T00:00:00Z", "mergedAt": "2026-11-10T00:00:00Z", "baseRefName": "main", "commits": []},
            ],
            "o/bad": {"error": "HTTP 404"},
        }
        p = om.pr_metrics(prs, "2026-11-29T00:00:00", "2026-12-07T00:00:00")
        self.assertEqual(p["merged_total"], 2)
        self.assertEqual(p["merged_by_base"], {"o/r→dev": 1, "o/r→main": 1})
        self.assertEqual(p["lead_hours_median"], 17.0)
        self.assertEqual(p["lead_hours_p90"], 24.0)
        self.assertEqual(p["rework_commits_per_pr"], 0.5)
        self.assertEqual(p["gh_errors"], {"o/bad": "HTTP 404"})


if __name__ == "__main__":
    unittest.main()
