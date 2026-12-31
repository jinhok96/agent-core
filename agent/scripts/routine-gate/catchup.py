#!/usr/bin/env python3
"""catchup.sh 가 부른다. 다시 돌릴 루틴을 골라 `paseo schedule run-once` 한다.

- gate.sh 가 보류 표시를 남긴 루틴
- 마지막 실행이 실패한 루틴(네트워크 끊김·OAuth 갱신 실패 등). 며칠 전 실패여도 성공할 때까지 다시 돌린다.
  사용량 한도 실패는 다시 돌리지 않는다. 다른 루틴이 부르는 「호출 전용」(멈춤 상태) 루틴도, 멈춘 뒤에 불려 실패했으면 다시 돌린다.
  잇달아 실패하면 15분·30분·60분·120분 간격으로 늦추고(연결·로그인 문제가 아니면 하루까지), 4번째부터 한 번 알린다.
- 맥이나 데몬이 꺼져 있어 실행 기록 없이 지나간 루틴. 데몬은 다시 뜰 때 지난 회차를 돌리지 않고 다음 회차로 넘긴다.
  앞서 본 다음 실행 시각(SLOTS)이 지났는데 그 뒤로 시작한 실행이 없으면 놓친 것이다.

같은 일을 두 번 하지 않게:
- 몇 회차가 밀렸든 루틴마다 한 번만 돌린다(밀린 날은 루틴이 스스로 채운다).
- 돌고 있는 루틴은 건너뛰고, 다음 정기 실행이 1시간 안이면 정기 실행에 맡긴다.
- 실패한 실행을 다시 돌릴 때는 RETRY_DIR 에 표시를 남겨, gate.sh 가 앞 실행의 결과를 먼저 확인하라고 알리게 한다.
"""
import json, os, re, subprocess, sys, time
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import host  # noqa: E402
from paseo_data import data_path  # noqa: E402

HOME = os.path.expanduser("~")
PASEO = f"{HOME}/.local/share/agent-core/bin/paseo.exe" if host.WINDOWS else f"{HOME}/.local/bin/paseo"
PENDING_DIR = f"{HOME}/.claude/routine-pending"
NOTIFIED_DIR = f"{HOME}/.claude/state/routine-catchup-notified"
INBOX = data_path("dispatch-board/notify-inbox")
SCHEDULES_DIR = f"{HOME}/.paseo/schedules"
SLOTS = f"{HOME}/.claude/state/routine-catchup-slots.json"
RETRY_DIR = f"{HOME}/.claude/state/routine-retry"
ASKED_DIR = f"{HOME}/.claude/state/routine-asked"  # ask-guard 훅이 남긴다. 일을 끝내고 제안을 묻는 중인 루틴 세션
WAIT_RE = re.compile(r"Scheduled agent (\S+) is waiting for permission")
LIMIT_RE = re.compile(r"hit your .*limit|usage limit|rate limit", re.I)
CONNECT_RE = re.compile(r"API Error|ENOTFOUND|ECONN|ETIMEDOUT|network|connect|authenticate|OAuth|Daemon restarted", re.I)
NEXT_RUN_MARGIN_SEC = 3600


def paseo_json(*args):
    return json.loads(subprocess.run([PASEO, *args, "--json"], capture_output=True, encoding="utf-8", check=True).stdout)


def ts(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() if s else None


def log(msg):
    print(f"{datetime.now():%F %T} {msg}", flush=True)


def notify_once(key, title, body):
    os.makedirs(NOTIFIED_DIR, exist_ok=True)
    mark = f"{NOTIFIED_DIR}/{key}"
    if os.path.exists(mark):
        return
    open(mark, "w", encoding="utf-8").close()
    os.makedirs(INBOX, exist_ok=True)
    tmp = f"{INBOX}/.routine-catchup-{key}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"title": title, "body": body}, f, ensure_ascii=False)
    os.replace(tmp, f"{INBOX}/routine-catchup-{key}.json")


def paused_at(sid):
    """멈춘 시각. `schedule ls` 에는 없어 정의 파일에서 읽는다."""
    with open(f"{SCHEDULES_DIR}/{sid}.json", encoding="utf-8") as f:
        return ts(json.load(f).get("pausedAt"))


def load_slots():
    try:
        with open(SLOTS, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, ValueError):
        return {}


def save_slots(slots):
    with open(f"{SLOTS}.tmp", "w", encoding="utf-8") as f:
        json.dump(slots, f)
    os.replace(f"{SLOTS}.tmp", SLOTS)


def asked_proposal(run):
    """일을 끝낸 루틴이 제안을 묻느라 실패로 적힌 실행인가."""
    m = WAIT_RE.search(run.get("error") or "")
    return bool(m) and os.path.exists(f"{ASKED_DIR}/{m[1]}")


def pick(schedules, runs_of, slots, pending, now):
    """다시 돌릴 루틴 {id: (이유, 실패한 실행 또는 None)}. slots 는 제자리에서 고친다. pending 은 {id: 보류한 시각}."""
    targets = {}
    for s in schedules:
        sid, status = s["id"], s.get("status")
        if status not in ("active", "paused"):
            continue
        runs = sorted(runs_of(sid), key=lambda r: r.get("startedAt") or "")
        nxt = ts(s.get("nextRunAt"))
        since = 0
        if status == "paused":
            slots.pop(sid, None)
            since = paused_at(sid) or now  # 멈추기 전의 실패는 사용자가 멈춘 것이라 두고, 멈춘 뒤에 불린 실행만 본다
        slot = slots.get(sid)
        missed = bool(slot and nxt and slot <= now and nxt > slot and not any((ts(r.get("startedAt")) or 0) >= slot - 5 for r in runs))
        if nxt and not missed:
            slots[sid] = nxt
        if runs and runs[-1].get("status") == "running":
            continue
        if nxt and nxt - now < NEXT_RUN_MARGIN_SEC:
            continue
        if pending.get(sid, 0) > since:
            targets[sid] = ("보류분", None)
            continue
        tail = []
        for r in reversed(runs):
            if r.get("status") != "failed" or LIMIT_RE.search(r.get("error") or "") or asked_proposal(r) or (ts(r.get("startedAt")) or 0) < since:
                break
            tail.append(r)
        if tail:
            n, error = len(tail), tail[0].get("error") or ""
            last_end = ts(tail[0].get("endedAt") or tail[0].get("startedAt")) or 0
            cap = 120 if CONNECT_RE.search(error) else 24 * 60
            if now - last_end < min(15 * 2 ** min(n - 1, 10), cap) * 60 - 60:
                continue
            if n >= 4:
                notify_once(tail[-1]["id"], f"루틴 {s['name']} 이 계속 실패합니다",
                            f"{n}번 실패했습니다: {error}. 로그인 상태를 확인해 주세요. 성공할 때까지 간격을 두고 다시 시도합니다.")
            targets[sid] = (f"실패 재시도 {n}회째 ({error[:80]})", tail[0])
        elif missed:
            targets[sid] = (f"놓친 회차 {datetime.fromtimestamp(slot):%m-%d %H:%M}", None)
    return targets


def agent_running(agent_id):
    """실패로 적힌 실행을 사용자가 그 세션에서 이어 하고 있는가."""
    if not agent_id:
        return False
    try:
        return paseo_json("inspect", agent_id).get("Status") in ("running", "initializing")
    except Exception:
        return False


def mark_retry(sid, run):
    os.makedirs(RETRY_DIR, exist_ok=True)
    with open(f"{RETRY_DIR}/{sid}", "w", encoding="utf-8") as f:
        f.write(f"{datetime.fromtimestamp(ts(run.get('startedAt')) or time.time()):%m-%d %H:%M} 시작, 세션 {run.get('agentId') or '기록 없음'}")


def started_since(sid, t):
    try:
        return any((ts(r.get("startedAt")) or 0) >= t - 5 for r in paseo_json("schedule", "logs", sid))
    except Exception:
        return False


def main():
    now = time.time()
    try:
        schedules = paseo_json("schedule", "ls")
        logs = {s["id"]: paseo_json("schedule", "logs", s["id"]) for s in schedules if s.get("status") in ("active", "paused")}
    except Exception as e:  # 데몬이 꺼져 있으면 다음 주기에 다시 본다
        log(f"루틴 목록 조회 오류: {e}")
        return
    pending = {}
    for name in os.listdir(PENDING_DIR) if os.path.isdir(PENDING_DIR) else []:
        marker = f"{PENDING_DIR}/{name}"
        at = os.path.getmtime(marker)
        # 지운 루틴, 보류 뒤 이미 한 번 돈 루틴(보류한 그 실행은 표시보다 먼저 시작했으므로 1초 여유로 뺀다)은 다시 돌리지 않고 표시만 지운다.
        if name not in logs or any((ts(r.get("startedAt")) or 0) >= at + 1 for r in logs[name]):
            os.remove(marker)
            log(f"보류 표시 정리 {name}")
            continue
        pending[name] = at
    slots = load_slots()
    targets = pick(schedules, logs.__getitem__, slots, pending, now)
    save_slots(slots)
    for sid, (why, failed) in targets.items():
        # 앞 루틴을 돌리는 동안(최대 1분씩) 정기 실행이나 다른 루틴의 호출로 이미 시작했으면 겹쳐 돌리지 않는다.
        if started_since(sid, now + 5):
            log(f"건너뜀 {sid}: 그 사이 이미 시작함")
            continue
        if failed and agent_running(failed.get("agentId")):
            log(f"건너뜀 {sid}: 앞 실행 세션이 이어서 돌고 있음")
            continue
        if failed:
            mark_retry(sid, failed)
        called = time.time()
        r = subprocess.run([PASEO, "schedule", "run-once", sid], capture_output=True, encoding="utf-8")
        if r.returncode == 0 or started_since(sid, called):  # 데몬이 바쁘면 시작하고도 응답 시간 초과를 낸다
            try:
                os.remove(f"{PENDING_DIR}/{sid}")
            except FileNotFoundError:
                pass
            log(f"run-once {sid} ({why})")
        else:
            log(f"run-once {sid} 실패: {r.stderr.strip()[:200]}")


if __name__ == "__main__":
    sys.exit(main())
