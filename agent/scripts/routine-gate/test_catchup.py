"""python3 test_catchup.py — catchup.py 가 밀린 루틴을 빠뜨리지 않고, 두 번 돌리지도 않는지 가상 기록으로 확인한다(실제 루틴은 돌리지 않는다)."""
import os, subprocess, sys, tempfile, unittest
from datetime import datetime

sys.dont_write_bytecode = True
import catchup as c
import host

HERE = os.path.dirname(os.path.abspath(__file__))
OFFLINE = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"
D = lambda day, hour, minute=0: datetime(2026, 12, day, hour, minute).timestamp()
iso = lambda t: datetime.fromtimestamp(t).astimezone().isoformat()


def run(start, status="failed", error=OFFLINE, minutes=5):
    return {"id": str(start), "status": status, "error": error if status == "failed" else None, "agentId": "a",
            "startedAt": iso(start), "endedAt": None if status == "running" else iso(start + minutes * 60)}


class Pick(unittest.TestCase):
    def setUp(self):
        self.notified = []
        c.notify_once = lambda *a: self.notified.append(a)
        c.paused_at = lambda sid: D(1, 0)

    def pick(self, now, runs, nxt, slots=None, pending=None, status="active"):
        self.slots = {} if slots is None else slots
        s = {"id": "x", "name": "x", "status": status, "nextRunAt": iso(nxt) if nxt else None}
        return c.pick([s], lambda _: runs, self.slots, pending or {}, now)

    def test_실패는_연결된_뒤_다시_돈다(self):
        self.assertIn("x", self.pick(D(28, 9, 5), [run(D(28, 1))], D(29, 1)))

    def test_12시간이_지나도_다시_돈다(self):
        self.assertIn("x", self.pick(D(28, 20), [run(D(28, 1))], D(29, 1)))

    def test_며칠_밀려도_한_번만_돈다(self):
        runs = [run(D(d, 1)) for d in (25, 26, 27, 28)]
        self.assertEqual(len(self.pick(D(28, 9, 5), runs, D(29, 1))), 1)
        runs.append(run(D(28, 9, 5), "succeeded"))
        self.assertEqual(self.pick(D(28, 9, 20), runs, D(29, 1)), {})

    def test_도는_중이면_건너뛴다(self):
        self.assertEqual(self.pick(D(28, 9, 20), [run(D(28, 1)), run(D(28, 9, 5), "running")], D(29, 1)), {})

    def test_정기_실행이_곧이면_맡긴다(self):
        self.assertEqual(self.pick(D(29, 0, 30), [run(D(28, 1))], D(29, 1)), {})
        self.assertEqual(self.pick(D(29, 0, 30), [], D(29, 1), pending={"x": D(28, 1)}), {})

    def test_한도_실패는_다시_돌리지_않는다(self):
        self.assertEqual(self.pick(D(28, 9), [run(D(28, 1), error="You've hit your weekly limit")], D(29, 1)), {})

    def test_제안을_묻는_중인_실행은_다시_돌리지_않는다(self):
        waiting = "Scheduled agent abc is waiting for permission"
        with tempfile.TemporaryDirectory() as d:
            c.ASKED_DIR = d
            self.assertIn("x", self.pick(D(28, 9, 5), [run(D(28, 1), error=waiting)], D(29, 1)))
            open(os.path.join(d, "abc"), "w", encoding="utf-8").close()
            self.assertEqual(self.pick(D(28, 9, 5), [run(D(28, 1), error=waiting)], D(29, 1)), {})

    def test_꺼져_있어_기록_없이_지난_회차를_한_번_돌린다(self):
        slots = {"x": D(28, 1)}
        runs = [run(D(27, 1), "succeeded")]
        self.assertIn("x", self.pick(D(28, 9, 5), runs, D(29, 1), slots))
        self.assertEqual(slots["x"], D(28, 1))  # 돌 때까지 잊지 않는다
        runs.append(run(D(28, 9, 5), "succeeded"))
        self.assertEqual(self.pick(D(28, 9, 20), runs, D(29, 1), slots), {})
        self.assertEqual(slots["x"], D(29, 1))

    def test_제때_돈_회차는_놓친_것이_아니다(self):
        self.assertEqual(self.pick(D(28, 9), [run(D(28, 1), "succeeded")], D(29, 1), {"x": D(28, 1)}), {})

    def test_데몬이_아직_시작하지_않은_회차는_기다린다(self):
        self.assertEqual(self.pick(D(28, 1, 0) + 3, [], D(28, 1), {"x": D(28, 1)}), {})

    def test_호출_전용은_멈춘_뒤_실패만_다시_돈다(self):
        self.assertIn("x", self.pick(D(28, 9), [run(D(28, 1))], None, status="paused"))
        c.paused_at = lambda sid: D(28, 2)
        self.assertEqual(self.pick(D(28, 9), [run(D(28, 1))], None, status="paused"), {})

    def test_연결_문제가_아닌_실패는_간격이_계속_는다(self):
        runs = [run(D(27, h), error="script failed") for h in range(1, 7)]
        self.assertEqual(self.pick(D(27, 10), runs, D(29, 1)), {})
        self.assertIn("x", self.pick(D(27, 15), runs, D(29, 1)))
        self.assertEqual(len(self.notified), 1)


class Gate(unittest.TestCase):
    def test_재실행_안내는_한_번만_나온다(self):
        with tempfile.TemporaryDirectory() as home:
            c.RETRY_DIR = f"{home}/.claude/state/routine-retry"
            c.mark_retry("x", run(D(28, 1)))
            out = [subprocess.run([*([host.sh()] if host.WINDOWS else []), f"{HERE}/gate.sh", "x"], env={**os.environ, "HOME": home}, capture_output=True, encoding="utf-8") for _ in range(2)]
            if out[0].returncode == 3:
                self.skipTest("배터리 전원이고 덮개가 닫혀 있음")
            self.assertIn("12-28 01:00 시작, 세션 a", out[0].stdout)
            self.assertEqual(out[1].stdout, "")


if __name__ == "__main__":
    unittest.main()
