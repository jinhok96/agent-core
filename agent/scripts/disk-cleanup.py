"""disk-cleanup.sh 가 JSON 을 읽을 때 부른다. 읽지 못하면 아무것도 내지 않고 실패하고, 부른 쪽은 그때 지우지 않는다.

  disk-cleanup.py skip-owners <config.json>    gh 로 조회하지 않을 소유자, 한 줄에 하나
  disk-cleanup.py busy < win-procs 의 출력     프로세스의 작업 폴더와 명령줄, 한 줄에 하나
  disk-cleanup.py orphans < win-procs 의 출력  버려진 헤드리스 크롬의 번호·떠 있던 시간·프로필 폴더(탭으로 나눔), 한 줄에 하나
  disk-cleanup.py sessions <워크트리 경로>... < `paseo ls` 의 출력    그 안에서 돈 세션 수와 그중 살아 있는 수
"""
import json
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from host import WINDOWS, slash  # noqa: E402


def load(stream):
    return json.loads(stream.buffer.read().decode("utf-8", "replace"), strict=False)


def skip_owners(config):
    with open(config, encoding="utf-8") as file:
        return json.load(file).get("cleanupSkipOwners") or []


def busy():
    return [re.sub(r"\\+", "/", text) for proc in load(sys.stdin) for text in (proc["cwd"], proc["command"]) if text]


def orphans():
    """macOS 쪽(disk-cleanup.sh)과 같은 판정이다. 값을 읽지 못한 프로세스는 버려졌다고 보지 않는다."""
    procs = {proc["pid"]: proc for proc in load(sys.stdin)}
    lines = []
    for proc in procs.values():
        started, command = proc["started"], (proc["command"] or "").lower()
        if not started or not proc["ports"] or proc["connections"]:
            continue
        if "--remote-debugging-port=" not in command or "agent-browser" in command:
            continue
        if "chrome-headless-shell" not in command and "--headless" not in command:
            continue
        # Windows 는 부모가 끝나도 그 번호를 남기고, 번호는 다시 쓰인다. 자식보다 늦게 시작한 것은 번호만 물려받은 다른 프로세스다.
        parent = procs.get(proc["ppid"])
        if parent and (parent["started"] or 0) <= started:
            continue
        minutes, seconds = divmod(int(time.time() - started / 1000), 60)
        hours, minutes = divmod(minutes, 60)
        days, hours = divmod(hours, 24)
        if days >= 1:
            # Windows 의 Chrome 은 작업 폴더를 설치 폴더로 바꿔, 누가 띄웠는지는 프로필 폴더로 알아본다.
            profile = re.search(r'"--user-data-dir=([^"]+)"|--user-data-dir="([^"]+)"|--user-data-dir=(\S+)', proc["command"])
            folder = next(filter(None, profile.groups())) if profile else proc["cwd"] or ""
            lines.append(f"{proc['pid']}\t{days:02}-{hours:02}:{minutes:02}:{seconds:02}\t{slash(folder)}")
    return lines


def fold(path):
    """Windows 는 경로의 대소문자를 가리지 않는다."""
    return slash(path).encode().lower() if WINDOWS else path.encode()


def sessions(*worktrees):
    agents = load(sys.stdin)
    by_id = {agent["id"]: agent for agent in agents}

    # 세션이 보관됐어도 상위 세션(분배 세션 등)이 살아 있으면 그 상위가 워크트리를 계속 쓴다. 상위를 따라 올라가 하나라도 살아 있으면 살아 있는 것으로 센다.
    def live(agent):
        if agent.get("archivedAt") is None:
            return True
        parent = by_id.get((agent.get("labels") or {}).get("paseo.parent-agent-id"))
        return parent is not None and live(parent)

    roots = [fold(path) for path in worktrees]
    inside = [agent for agent in agents if any(fold(agent["cwd"]) == root or fold(agent["cwd"]).startswith(root + b"/") for root in roots)]
    return [f"{len(inside)} {sum(map(live, inside))}"]


try:
    lines = {"skip-owners": skip_owners, "busy": busy, "orphans": orphans, "sessions": sessions}[sys.argv[1]](*sys.argv[2:])
except (OSError, ValueError, LookupError, TypeError, AttributeError, RecursionError) as error:
    sys.exit(f"{sys.argv[1]} 의 JSON 을 읽지 못함: {type(error).__name__}")
if lines:
    print("\n".join(lines))
