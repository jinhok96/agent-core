#!/usr/bin/env python3
"""PostToolUse 훅: 분배 작업 세션의 변경을 검증 전에 분배 세션 쪽 dev 서버에 HMR 로 보이게 한다. 사람·분배 세션이 할 일은 없다.

대상: Paseo 라벨 dispatch·task·paseo.parent-agent-id 가 달린 세션(create_agent 로 띄운 분배 작업 세션, 서브에이전트 제외).
- 확인 워크트리: 분배 세션 cwd 가 같은 레포의 링크된 워크트리면 그곳, 메인 체크아웃이거나 다른 레포면
  <레포>/.claude/worktrees/dispatch-<계획> 을 만들어 쓴다(paseo.json worktree.setup 도 돌린다).
- Edit·Write·Bash 뒤: preview-sync.sh apply (같은 변경이면 아무것도 하지 않는다)
- git push 뒤: preview-sync.sh pushed (미리보기를 걷고 푸시한 커밋을 합친다)
- 서버: 바뀐 앱(apps/<앱>)의 paseo.json service 스크립트가 그 워크트리에서 돌고 있지 않으면 빈 포트로 띄우고 주소를 알린다.
  알림에 openBrowser 를 붙여, 떠 있는 맥 앱이 분배 세션 워크스페이스 오른쪽 칸에 그 주소를 브라우저 탭으로 연다.
- 정리: 분배 세션이 보관되면(목록에서 사라지면) 다음 훅 실행 때 띄운 서버를 끄고 만든 워크트리를 지운다.
훅은 백그라운드 작업만 띄우고 바로 끝난다. 얹기·병합이 실패하면 Paseo 알림으로 한 번 알린다.
"""
import fcntl
import glob
import json
import os
import re
import signal
import socket
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paseo_data import data_path  # noqa: E402

HOME = os.path.expanduser("~")
STATE = f"{HOME}/.claude/state/preview-sync"
SCRIPT = f"{HOME}/.claude/scripts/preview-sync.sh"
INBOX = data_path("dispatch-board/notify-inbox")
PUSH_RE = re.compile(r"\bgit\s+(?:-C\s+\S+\s+)?push\b")
EDIT_TOOLS = {"Edit", "Write", "MultiEdit", "NotebookEdit"}
FIRST_PORT = 3100
GC_EVERY = 600
REASONS = {
    2: "확인 워크트리에 깨끗이 얹히지 않았습니다(같은 파일이 그쪽에서 바뀜)",
    3: "package.json·lockfile 이 바뀌어 미리 얹지 않습니다(푸시 뒤 반영)",
    4: "확인 워크트리에 푸시한 커밋을 합치지 못했습니다(미리보기는 남겨 둠)",
}


def git(cwd, *args):
    r = subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else None


def common_dir(d):
    return git(d, "rev-parse", "--path-format=absolute", "--git-common-dir")


def agents(strict=False):
    r = subprocess.run(["paseo", "ls", "-g", "--background", "--json"], capture_output=True, text=True, timeout=5)
    # strict 면 조회 실패(데몬 재시작 중 등)를 빈 목록과 구분한다. gc 가 살아 있는 세션 자원을 지우지 않게.
    if strict and (r.returncode != 0 or not r.stdout.strip()):
        raise RuntimeError(f"paseo ls 실패: {r.stderr.strip()[:200]}")
    return {a.get("id"): a for a in json.loads(r.stdout or "[]")}


def labels(agent):
    path = f"{STATE}/agents/{agent}.json"
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        pass
    me = agents().get(agent)
    if me is None:
        return {}
    keep = {k: v for k, v in (me.get("labels") or {}).items() if k in ("dispatch", "task", "paseo.parent-agent-id")}
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        json.dump(keep, f)
    return keep


def notify(name, title, body, agent, open_browser=None):
    os.makedirs(INBOX, exist_ok=True)
    tmp = f"{INBOX}/.{name}.tmp"
    item = {"title": title, "body": body, "agentId": agent}
    if open_browser:
        item["openBrowser"] = open_browser
    with open(tmp, "w") as f:
        json.dump(item, f, ensure_ascii=False)
    os.rename(tmp, f"{INBOX}/{name}.json")


def notify_once(pid, key, agent, body):
    mark = f"{STATE}/{pid}.warn"
    try:
        with open(mark) as f:
            if f.read() == key:
                return
    except OSError:
        pass
    with open(mark, "w") as f:
        f.write(key)
    notify(f"preview-sync-{pid}-{int(time.time())}", f"미리 반영 안 됨 · {pid}", body, agent)


def load(path, default):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def save(path, data):
    with open(path, "w") as f:
        json.dump(data, f)


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def free_port(skip=()):
    port = FIRST_PORT
    while True:
        if port in skip:  # 이미 배정했지만 서버가 아직 잡지 않은 포트
            port += 1
            continue
        with socket.socket() as s:
            try:
                s.bind(("0.0.0.0", port))
                return port
            except OSError:
                port += 1


def node_cwds():
    out = subprocess.run(["lsof", "-a", "-c", "node", "-d", "cwd", "-Fn"], capture_output=True, text=True).stdout
    return {os.path.realpath(l[1:]) for l in out.splitlines() if l.startswith("n")}


def resolve_target(top, plan, parent):
    """분배 세션 워크트리. 메인 체크아웃·다른 레포면 전용 워크트리를 만든다. (경로, 새로 만들었는지)"""
    pcwd = os.path.expanduser((parent or {}).get("cwd") or "")
    ptop = git(pcwd, "rev-parse", "--show-toplevel") if os.path.isdir(pcwd) else None
    common = common_dir(top)
    if ptop and common_dir(ptop) == common and git(ptop, "rev-parse", "--path-format=absolute", "--git-dir") != common:
        return os.path.realpath(ptop), False
    target = os.path.realpath(f"{os.path.dirname(common)}/.claude/worktrees/dispatch-{plan}")
    if os.path.isdir(target):
        return target, False
    if git(top, "worktree", "add", "-q", "--detach", target, "HEAD") is None:
        return None, False
    setup = load(f"{target}/paseo.json", {}).get("worktree", {}).get("setup")
    if setup:
        subprocess.run(["sh", "-c", setup], cwd=target, capture_output=True)
    return target, True


def ensure_servers(plan, target, top, agent, parent_id, created, parent_ws):
    path = f"{STATE}/{plan}.servers.json"
    st = load(path, {"parent": parent_id, "target": target, "created": created, "servers": {}})
    st["created"] = st.get("created") or created
    base = git(top, "merge-base", "HEAD", git(target, "rev-parse", "HEAD") or "HEAD") or "HEAD"
    names = (git(top, "diff", "--name-only", base) or "").split() + (git(top, "ls-files", "--others", "--exclude-standard") or "").split()
    apps = {n.split("/")[1] for n in names if n.startswith("apps/") and n.count("/") >= 2}
    scripts = load(f"{target}/paseo.json", {}).get("scripts", {})
    running = None
    for name, sc in scripts.items():
        cmd = sc.get("command", "")
        app = next((a for a in apps if re.search(rf"\bapps/{re.escape(a)}\b", cmd)), None)
        if sc.get("type") != "service" or app is None:
            continue
        cur = st["servers"].get(name)
        if cur and alive(cur["pid"]):
            continue
        if running is None:
            running = node_cwds()
        if any(c == f"{target}/apps/{app}" or c.startswith(f"{target}/apps/{app}/") for c in running):
            continue  # 그 워크트리에서 이미 누가 띄웠다
        port = free_port({sv.get("port") for sv in st["servers"].values()})
        log = open(f"{STATE}/{plan}-{name}.log", "a")
        p = subprocess.Popen(["sh", "-c", cmd], cwd=target, env={**os.environ, "PASEO_PORT": str(port)},
                             stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
        st["servers"][name] = {"pid": p.pid, "port": port}
        notify(f"preview-server-{plan}-{name}-{int(time.time())}", f"미리보기 서버 · {plan} {name}",
               f"http://localhost:{port} 에서 작업 세션 변경이 검증 전에 보입니다. 워크트리 {target}", agent,
               {"url": f"http://localhost:{port}", "workspaceId": parent_ws} if parent_ws else None)
    save(path, st)


def gc():
    live = None
    for path in glob.glob(f"{STATE}/*.servers.json"):
        st = load(path, {})
        if live is None:
            try:
                live = agents(strict=True)
            except (RuntimeError, subprocess.TimeoutExpired, ValueError):
                return
        if st.get("parent") in live:
            continue
        for sv in st.get("servers", {}).values():
            try:
                os.killpg(sv["pid"], signal.SIGTERM)
            except OSError:
                pass
        t = st.get("target")
        if st.get("created") and t and os.path.isdir(t):
            main = os.path.dirname(common_dir(t) or "")
            subprocess.run(["git", "-C", main, "worktree", "remove", "--force", t], capture_output=True)
        os.remove(path)


def worker(mode, top, plan, task, agent, parent_id, seq):
    pid = f"{plan}-{task}"
    with open(f"{STATE}/{plan}.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if mode == "gc":
            gc()
            return
        if mode == "apply" and load(f"{STATE}/{pid}.seq", None) != int(seq):
            return  # 뒤에 온 호출이 최신 상태로 다시 얹는다
        parent = agents().get(parent_id)
        if parent is None:
            return  # 분배 세션이 보관됐다
        target, created = resolve_target(top, plan, parent)
        if not target or os.path.realpath(top) == target:
            return
        if mode == "apply":
            r = subprocess.run([SCRIPT, "apply", target, pid], cwd=top, capture_output=True, text=True)
        else:
            sha = git(top, "rev-parse", "HEAD")
            if not sha or not git(top, "branch", "-r", "--contains", sha):
                return  # 푸시가 실패했거나 HEAD 가 아닌 것을 푸시했다
            r = subprocess.run([SCRIPT, "pushed", target, pid, sha], cwd=top, capture_output=True, text=True)
        if r.returncode == 0:
            try:
                os.remove(f"{STATE}/{pid}.warn")
            except OSError:
                pass
        else:
            reason = REASONS.get(r.returncode, f"preview-sync 실패(exit {r.returncode})")
            notify_once(pid, f"{mode}:{r.returncode}", agent, f"{reason}. {target}\n{r.stderr.strip()[-300:]}")
        ensure_servers(plan, target, top, agent, parent_id, created, parent.get("workspaceId"))


def spawn(*args):
    log = open(f"{STATE}/worker.log", "a")
    subprocess.Popen([sys.executable, __file__, "--worker", *args],
                     stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)


def main():
    ev = json.load(sys.stdin)
    os.makedirs(STATE, exist_ok=True)
    mark = f"{STATE}/gc.at"
    if glob.glob(f"{STATE}/*.servers.json") and time.time() - (os.path.getmtime(mark) if os.path.exists(mark) else 0) > GC_EVERY:
        open(mark, "w").close()
        spawn("gc", "", "gc", "", "", "", "")
    agent = os.environ.get("PASEO_AGENT_ID")
    if ev.get("agent_id") or not agent:
        return
    tool, ti = ev.get("tool_name", ""), ev.get("tool_input") or {}
    if tool in EDIT_TOOLS:
        cwd, mode = os.path.dirname(ti.get("file_path") or ti.get("notebook_path") or ""), "apply"
    elif tool == "Bash":
        cwd, mode = ev.get("cwd") or os.getcwd(), "push" if PUSH_RE.search(ti.get("command", "")) else "apply"
    else:
        return
    lb = labels(agent)
    plan, task, parent = lb.get("dispatch"), lb.get("task"), lb.get("paseo.parent-agent-id")
    if not (plan and task and parent) or not os.path.isdir(cwd):
        return
    plan, task = (re.sub(r"[^\w.-]+", "-", v).strip("-") or "x" for v in (plan, task))  # 파일·워크트리 이름에 / 와 공백이 못 들어간다
    top = git(cwd, "rev-parse", "--show-toplevel")
    if not top:
        return
    seq = time.time_ns()
    save(f"{STATE}/{plan}-{task}.seq", seq)
    spawn(mode, top, plan, task, agent, parent, str(seq))


if __name__ == "__main__":
    if sys.argv[1:2] == ["--worker"]:
        worker(*sys.argv[2:9])
    else:
        main()
