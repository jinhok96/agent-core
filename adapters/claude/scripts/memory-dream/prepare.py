#!/usr/bin/env python3
"""memory-dream 루틴 준비: 지난 실행 뒤 세션이 쌓인 프로젝트를 고르고, 정리에 쓸 입력을 파일로 뽑는다.

사용법: prepare.py <출력 폴더> [--min-sessions N]
  - 기준 시각: ~/.claude/memory-dream/last-run (epoch 초). 없으면 7일 전.
  - 후보: ~/.claude/projects/<프로젝트> 중 기준 시각 뒤 바뀐 세션 .jsonl 이 N개(기본 5) 이상이면서
    메모리 파일이나 사람 입력이 있는 곳, 또는 MEMORY.md 가 20KB 이상인 곳.
    Paseo 워크트리 세션은 메모리가 원본 레포 폴더에 있으므로 ~/.paseo/projects 로 원본 레포에 합쳐 센다.
    임시 폴더(-private-*)·scratch 작업 공간은 뺀다.
  - 참조 기록: PreToolUse 훅(memory-ref)이 메모리 토픽 파일을 다룬 도구 호출을 ~/.claude/memory-dream/refs.jsonl 에
    실시간으로 남기고, 여기서 파일별 첫·마지막 참조와 참조 세션으로 모은다(memory-dream 실행 세션은 뺌).
  - 출력: <출력>/summary.md (후보 표), <출력>/<프로젝트>/prompts.md (사용자가 직접 입력한 메시지, 세션별·최신순),
    <출력>/<프로젝트>/refs.md (메모리 파일별 유형·만든 날·마지막 참조, 오래 안 쓴 순).
결과는 같은 입력에 같은 출력을 낸다(파일 목록·세션은 정렬).
"""
import json
import os
import re
import sqlite3
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from host import TMP_PROJECT  # noqa: E402

HOME = Path.home()
PROJECTS = HOME / ".claude" / "projects"
LAST_RUN = HOME / ".claude" / "memory-dream" / "last-run"
MSG_LIMIT = 1500  # 메시지 하나 최대 글자
PROJECT_LIMIT = 80_000  # 프로젝트당 prompts.md 최대 글자
SESSION_LIMIT = 12_000  # 세션 하나 최대 글자
REFS = HOME / ".claude" / "memory-dream" / "refs.jsonl"  # 훅 memory-ref 가 쓴다
BIG_INDEX = 20_000  # 이 크기 이상 MEMORY.md 는 세션 수와 상관없이 후보
SKIP_PREFIXES = (
    "<", "[session-keeper]", "[auto-resume]", "[scheduled-resume]", "[Image", "[Request interrupted", "Caveat:",
    "Base directory for this skill",
    # 사람이 쓰지 않은 자동 메시지: PR 알림·하위 턴 보고·compact 복원·분배 브리프·루틴 호출·스킬 본문
    "Paseo change request update", "[하위 턴 종료]", "This session is being continued", "[compact 뒤",
    "이 세션은 분배 에이전트", "[분배 세션 브리프", "먼저 Bash 로 `~/.claude/scripts/routine-gate", "# /",
    "[usage-window-anchor]", "[Your previous response had no visible output", "확인 한 단어만 답하세요",
    "Stop hook feedback:",  # ask-guard·korean-guard·compact·목표 판정 같은 훅 출력(목표 문구 자체는 사용자 입력에 따로 있음)
)
AGENT_REPORT = re.compile(r"^Agent [0-9a-f-]{36}\b")  # 하위 세션 보고가 sdk 입력으로 들어온 것


def enc(path: str) -> str:
    return re.sub(r"[^a-zA-Z0-9]", "-", path)


def worktree_map() -> dict:
    """Paseo 워크트리 세션 폴더 이름 -> 원본 레포 세션 폴더 이름."""
    base = HOME / ".paseo" / "projects"
    try:
        roots = {p["projectId"]: p["rootPath"] for p in json.loads((base / "projects.json").read_text(encoding="utf-8"))}
        # 워크스페이스 기록은 Paseo 0.23 부터 paseo.db 에 있다.
        db = sqlite3.connect(f"{(HOME / '.paseo' / 'paseo.db').as_uri()}?mode=ro", uri=True)
        try:
            spaces = [json.loads(r) for (r,) in db.execute("SELECT record_json FROM workspaces ORDER BY workspace_id")]
        finally:
            db.close()
    except (FileNotFoundError, json.JSONDecodeError, KeyError, sqlite3.Error):
        return {}
    out = {}
    for w in spaces:
        main = w.get("mainRepoRoot") or roots.get(w.get("projectId"))
        if main and w.get("cwd") and w["cwd"] != main:
            out[enc(w["cwd"])] = enc(main)
    return out


def last_run() -> float:
    try:
        return float(LAST_RUN.read_text(encoding="utf-8").strip())
    except (FileNotFoundError, ValueError):
        return time.time() - 7 * 86400


def typed_texts(path: Path):
    """세션 기록에서 사람이 입력한 텍스트만 돌려준다(도구 결과·하위 에이전트·자동 메시지 제외)."""
    out = []
    with path.open(encoding="utf-8", errors="replace") as f:
        for line in f:
            try:
                o = json.loads(line)
            except json.JSONDecodeError:
                continue
            if o.get("type") != "user" or o.get("isSidechain") or "toolUseResult" in o:
                continue
            if o.get("promptSource") not in (None, "sdk", "user"):  # system: 다른 세션 메시지·작업 알림
                continue
            c = (o.get("message") or {}).get("content")
            parts = [c] if isinstance(c, str) else [x.get("text", "") for x in c or [] if x.get("type") == "text"]
            for t in parts:
                t = t.strip()
                if t and not t.startswith(SKIP_PREFIXES) and not AGENT_REPORT.match(t):
                    out.append((o.get("timestamp", ""), t[:MSG_LIMIT]))
    seen = set()
    return [x for x in out if not (x[1] in seen or seen.add(x[1]))]  # 같은 세션에서 되풀이된 메시지는 한 번만


def load_refs() -> dict:
    """refs.jsonl(PreToolUse 훅 memory-ref 가 실시간으로 남김)을 파일별 첫·마지막 참조와 참조 세션으로 모은다.
    memory-dream 실행 세션(dream 표식)은 정리하느라 전부 읽으므로 뺀다."""
    events, dream = [], set()
    try:
        with REFS.open(encoding="utf-8") as f:
            for line in f:
                try:
                    o = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if o.get("dream"):
                    dream.add(o.get("session"))
                elif o.get("file"):
                    events.append(o)
    except FileNotFoundError:
        pass
    files: dict = {}
    for o in events:
        if o.get("session") in dream:
            continue
        ts = o.get("ts", "")
        e = files.setdefault(o["file"], {"first": ts, "last": ts, "sessions": set()})
        e["first"], e["last"] = min(e["first"], ts), max(e["last"], ts)
        e["sessions"].add(o.get("session"))
    return {"files": files, "since": min((o.get("ts", "") for o in events), default="")[:10]}


def created(mem: Path, f: Path) -> str:
    """메모리 git 기록이 처음 본 날, 없으면 파일 수정 시각(git 시작 전 파일은 첫 참조가 더 이를 수 있다)."""
    import subprocess
    if (mem / ".git").is_dir():
        r = subprocess.run(["git", "-C", str(mem), "log", "--diff-filter=A", "--format=%cs", "--", f.name],
                           capture_output=True, text=True, encoding="utf-8")
        days = r.stdout.split()
        if days:
            return days[-1]
    return time.strftime("%Y-%m-%d", time.localtime(f.stat().st_mtime))


def write_refs(pdir: Path, name: str, mem: Path, files: list, db: dict, since_all: str):
    rows = []
    for f in files:
        if f.name == "MEMORY.md":
            continue
        m = re.search(r"^\s*type:\s*(\w+)", f.read_text(encoding="utf-8", errors="replace"), re.M)
        e = db["files"].get(f"{name}/{f.name}", {})
        born = min(filter(None, [created(mem, f), e.get("first", "")[:10]]))
        rows.append((e.get("last", "")[:10] or "없음", f.name, m.group(1) if m else "?", born, len(e.get("sessions", []))))
    rows.sort(key=lambda r: (r[0] != "없음", r[0], r[1]))
    lines = [
        f"# 메모리 참조 ({name})",
        "",
        f"참조 = 세션이 도구로 토픽 파일을 읽거나 고친 것(memory-dream 실행 제외). 기록은 {since_all} 부터 있습니다.",
        "세션은 색인 줄을 근거로 행동하기 전에 토픽 파일을 Read 하므로(전역 CLAUDE.md 「메모리」) 색인으로 쓴 것도 여기 잡힙니다.",
        "",
        "| 마지막 참조 | 파일 | 유형 | 만든 날 | 참조 세션 수 |",
        "|---|---|---|---|---|",
    ] + [f"| {r[0]} | {r[1]} | {r[2]} | {r[3]} | {r[4]} |" for r in rows]
    (pdir / "refs.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    out = Path(sys.argv[1]).expanduser()
    min_sessions = int(sys.argv[sys.argv.index("--min-sessions") + 1]) if "--min-sessions" in sys.argv else 5
    since = last_run()
    out.mkdir(parents=True, exist_ok=True)
    db = load_refs()
    since_all = db["since"] or "없음"

    wt = worktree_map()
    groups: dict = {}
    for proj in sorted(p for p in PROJECTS.iterdir() if p.is_dir()):
        name = wt.get(proj.name, proj.name)
        if name.startswith(("-private-", *TMP_PROJECT)) or "scratch" in name or "paseo-worktrees" in name:
            continue
        groups.setdefault(name, []).extend(s for s in proj.glob("*.jsonl") if s.stat().st_mtime > since)

    for idx in PROJECTS.glob("*/memory/MEMORY.md"):  # 색인이 큰 프로젝트는 세션이 적어도 후보
        if idx.stat().st_size >= BIG_INDEX:
            groups.setdefault(idx.parent.parent.name, [])

    rows = []
    for name, sessions in sorted(groups.items()):
        mem = PROJECTS / name / "memory"
        index = mem / "MEMORY.md"
        idx_bytes = index.stat().st_size if index.exists() else 0
        if len(sessions) < min_sessions and idx_bytes < BIG_INDEX:
            continue
        sessions.sort(key=lambda s: (s.stat().st_mtime, s.name), reverse=True)
        files = sorted(mem.glob("*.md")) if mem.is_dir() else []
        idx_lines = len(index.read_text(encoding="utf-8").splitlines()) if index.exists() else 0

        chunks, total, prompts = [], 0, 0
        for s in sessions:
            texts = typed_texts(s)
            if not texts:
                continue
            block = f"## 세션 {s.stem} ({texts[0][0][:16]})\n\n" + "\n\n".join(f"- {t}" for _, t in texts)
            block = block[:SESSION_LIMIT] + "\n"
            if total + len(block) > PROJECT_LIMIT:
                break
            chunks.append(block)
            total += len(block)
            prompts += len(texts)
        if not files and not prompts:  # 메모리도 사람 입력도 없으면(루틴만 돈 곳) 볼 것이 없다
            continue
        pdir = out / name
        pdir.mkdir(exist_ok=True)
        (pdir / "prompts.md").write_text("\n".join(chunks), encoding="utf-8")
        write_refs(pdir, name, mem, files, db, since_all)
        rows.append((name, len(sessions), prompts, len(files), idx_lines, idx_bytes, (mem / ".git").is_dir()))

    since_s = time.strftime("%Y-%m-%d %H:%M", time.localtime(since))
    lines = [
        f"# memory-dream 후보 (기준 {since_s} 이후, 세션 {min_sessions}개 이상)",
        "",
        "| 프로젝트 | 세션 | 입력 메시지 | 메모리 파일 | MEMORY.md 줄 | MEMORY.md 바이트 | git |",
        "|---|---|---|---|---|---|---|",
    ]
    lines += [f"| {r[0]} | {r[1]} | {r[2]} | {r[3]} | {r[4]} | {r[5]} | {'있음' if r[6] else '없음'} |" for r in rows]
    if not rows:
        lines.append("\n후보 없음")
    (out / "summary.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"후보 {len(rows)}개: {out / 'summary.md'}")


if __name__ == "__main__":
    main()
