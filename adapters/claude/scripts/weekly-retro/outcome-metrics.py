#!/usr/bin/env python3
"""결과·효율 지표(결정론). 모델은 숫자를 세지 않고 이 출력만 읽는다.

사용법:
    python3 ~/.claude/scripts/weekly-retro/outcome-metrics.py <시작 YYYY-MM-DD> <끝 YYYY-MM-DD(제외)> <출력 폴더> [--no-gh]

출력: <출력 폴더>/outcome-metrics.md, outcome-metrics.json, gh/<owner>__<repo>.json(gh 응답 스냅샷).
스냅샷이 이미 있으면 gh 를 다시 부르지 않고 그 파일로 계산한다(같은 입력이면 같은 출력). 다시 받으려면 gh/ 를 지운다.

정의(바꾸면 과거 주차도 다시 계산한다):
- 세션: ~/.claude/projects/*/*.jsonl 중 첫 timestamp(UTC)가 [시작, 끝) 이고 cwd 가 /private/tmp 밖인 메인 세션. 서브에이전트는 비용에만 더한다.
- 호출: assistant 기록을 message.id 로 한 번만 센다. 비용은 token-audit.py 의 cost().
- 컨텍스트: 호출의 input + cache_creation + cache_read 토큰.
- 350K 초과 비용: 컨텍스트가 350,000 을 넘은 호출의 비용 합.
- 첫 턴 캐시 쓰기: 세션 첫 호출의 cache_creation_input_tokens 평균.
- 큰 도구 결과: tool_result 의 글자 수 30,000 초과(이미지 블록은 세지 않음). 도구별 건수.
- 훅 실패: ~/.claude/state/hook-failures.jsonl 중 구간 안 줄 수(hooks/bin/claude-hooks 가 남김).
- 머지 PR: board-projects.json 레포 중 GitHub remote 가 있는 레포에서 author=@me, mergedAt 이 구간 안. base 브랜치별로 센다.
- 리드타임: PR createdAt → mergedAt 시간. 중앙값·p90.
- 재작업: PR 커밋 중 committedDate 가 PR createdAt 이후인 수. PR당 평균.
"""
import glob
import importlib.util
import json
import os
import statistics
import subprocess
import sys
from datetime import datetime, timezone

HOME = os.path.expanduser("~")
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
_spec = importlib.util.spec_from_file_location("token_audit", os.path.join(os.path.dirname(os.path.abspath(__file__)), "../token-audit.py"))
token_audit = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(token_audit)

from host import TMP_CWD  # noqa: E402
from paseo_data import data_path  # noqa: E402

BIG_RESULT = 30_000
CTX_LIMIT = 350_000


def read_jsonl(path):
    out = []
    with open(path, errors="replace", encoding="utf-8") as f:
        for line in f:
            try:
                out.append(json.loads(line))
            except ValueError:
                pass
    return out


def text_len(content):
    """tool_result 의 글자 수. 이미지(스크린샷 base64)는 읽기 범위로 줄일 수 없어 세지 않는다."""
    if isinstance(content, str):
        return len(content)
    if isinstance(content, list):
        return sum(len(b.get("text", "")) for b in content if isinstance(b, dict) and b.get("type") == "text")
    return len(json.dumps(content, ensure_ascii=False))


def session_stats(records):
    """세션 기록 하나 → 지표 dict. 서브에이전트 기록에도 쓴다."""
    seen, calls = set(), []
    names, big, models = {}, {}, {}
    for r in records:
        if r.get("forkedFrom"):  # fork 세션이 부모 기록을 복사한 줄
            continue
        m = r.get("message") or {}
        if r.get("type") == "assistant":
            for c in m.get("content") or []:
                if isinstance(c, dict) and c.get("type") == "tool_use":
                    names[c.get("id")] = c.get("name", "?")
            mid, usage = m.get("id"), m.get("usage")
            if usage and mid not in seen:
                seen.add(mid)
                if not str(m.get("model")).startswith("<"):  # <synthetic>(API 호출 아님)은 빼고 센다
                    models[m.get("model")] = models.get(m.get("model"), 0) + 1
                ctx = usage.get("input_tokens", 0) + usage.get("cache_creation_input_tokens", 0) + usage.get("cache_read_input_tokens", 0)
                calls.append((ctx, token_audit.cost(m.get("model"), usage), usage.get("cache_creation_input_tokens", 0)))
        elif r.get("type") == "user" and isinstance(m.get("content"), list):
            for c in m["content"]:
                if isinstance(c, dict) and c.get("type") == "tool_result" and text_len(c.get("content")) > BIG_RESULT:
                    n = names.get(c.get("tool_use_id"), "?")
                    n = n.split("__")[-1] if n.startswith("mcp__") else n
                    big[n] = big.get(n, 0) + 1
    return {
        "cost": sum(c for _, c, _ in calls),
        "cost_over": sum(c for x, c, _ in calls if x > CTX_LIMIT),
        "max_ctx": max((x for x, _, _ in calls), default=0),
        "first_write": calls[0][2] if calls else None,
        "big": big,
        "model": max(models, key=models.get) if models else None,
    }


def session_meta(records):
    ts = next((r["timestamp"] for r in records if r.get("timestamp")), None)
    cwd = next((r["cwd"] for r in records if r.get("cwd")), "")
    return ts, cwd


def transcript_metrics(start, end, root=f"{HOME}/.claude/projects"):
    sessions, sub_cost, big = [], 0.0, {}
    for path in glob.glob(f"{root}/*/*.jsonl"):
        recs = read_jsonl(path)
        ts, cwd = session_meta(recs)
        if not ts or not (start <= ts < end) or cwd.startswith(TMP_CWD):
            continue
        s = session_stats(recs)
        s["where"] = "(worktree)" if "/worktrees/" in cwd.replace(os.sep, "/") else cwd.replace(HOME, "~")
        sessions.append(s)
        for k, v in s["big"].items():
            big[k] = big.get(k, 0) + v
        sid = os.path.basename(path)[:-6]
        for sub in glob.glob(f"{os.path.dirname(path)}/{sid}/subagents/*.jsonl"):
            sub_cost += session_stats(read_jsonl(sub))["cost"]
    costs = sorted(s["cost"] for s in sessions)
    writes = [s["first_write"] for s in sessions if s["first_write"] is not None]
    return {
        "sessions": len(sessions),
        "cost_main": round(sum(costs), 2),
        "cost_sub": round(sub_cost, 2),
        "cost_per_session_median": round(statistics.median(costs), 2) if costs else 0,
        "cost_over_350k": round(sum(s["cost_over"] for s in sessions), 2),
        "sessions_over_350k": sum(1 for s in sessions if s["max_ctx"] > CTX_LIMIT),
        "first_turn_cache_write_avg": round(sum(writes) / len(writes)) if writes else 0,
        "big_results": dict(sorted(big.items(), key=lambda kv: -kv[1])),
        "first_turn_cache_write_by_where": by_where(sessions),
        "by_model": by_model(sessions),
    }


def by_model(sessions):
    """세션 주 모델(호출이 가장 많은 모델)별 세션 수·세션당 비용 중앙값. 메인 모델 비교에 쓴다."""
    groups = {}
    for s in sessions:
        groups.setdefault(s["model"] or "?", []).append(s["cost"])
    return {k: [len(v), round(statistics.median(v), 2)] for k, v in sorted(groups.items(), key=lambda kv: -len(kv[1]))}


def by_where(sessions):
    """작업 위치별 첫 턴 캐시 쓰기 평균(세션 3개 이상만). 상시 로드가 큰 레포를 찾는 데 쓴다."""
    groups = {}
    for s in sessions:
        if s["first_write"] is not None:
            groups.setdefault(s["where"], []).append(s["first_write"])
    return {k: [len(v), round(sum(v) / len(v))] for k, v in sorted(groups.items(), key=lambda kv: -len(kv[1])) if len(v) >= 3}


def hook_failures(start, end, path=f"{HOME}/.claude/state/hook-failures.jsonl"):
    if not os.path.exists(path):
        return {}
    out = {}
    for r in read_jsonl(path):
        ts = datetime.strptime(r["ts"], "%Y-%m-%dT%H:%M:%S%z").astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")
        if start <= ts < end:
            out[r["hook"]] = out.get(r["hook"], 0) + 1
    return out


def github_repos(projects=None):
    projects = projects or data_path("dispatch-board/board-projects.json")
    if not os.path.exists(projects):
        return []
    paths = []
    for p in json.load(open(projects, encoding="utf-8"))["projects"]:
        paths += [p["main"], *p.get("subs", [])]
    repos = []
    for path in dict.fromkeys(paths):
        try:
            url = subprocess.run(["git", "-C", path, "remote", "get-url", "origin"], capture_output=True, text=True, encoding="utf-8").stdout.strip()
        except OSError:
            continue
        if "github.com" in url:
            slug = url.split("github.com")[1].lstrip(":/").removesuffix(".git")
            repos.append(slug)
    return sorted(set(repos))


def fetch_prs(slug, start, end, snap_dir):
    path = f"{snap_dir}/{slug.replace('/', '__')}.json"
    if os.path.exists(path):
        return json.load(open(path, encoding="utf-8"))
    p = subprocess.run(
        ["gh", "pr", "list", "--repo", slug, "--state", "merged", "--author", "@me", "--limit", "500",
         "--search", f"merged:{start[:10]}..{end[:10]}", "--json", "number,createdAt,mergedAt,baseRefName"],
        capture_output=True, text=True, encoding="utf-8",
    )
    if p.returncode != 0:
        return {"error": p.stderr.strip()[:200]}
    prs = json.loads(p.stdout)
    for pr in prs:  # 목록 쿼리에 commits 를 넣으면 GraphQL 노드 한도를 넘는다
        c = subprocess.run(["gh", "api", f"repos/{slug}/pulls/{pr['number']}/commits", "--paginate",
                            "--jq", ".[].commit.committer.date"], capture_output=True, text=True, encoding="utf-8")
        if c.returncode != 0:
            return {"error": c.stderr.strip()[:200]}
        pr["commits"] = [{"committedDate": d} for d in c.stdout.split()]
    os.makedirs(snap_dir, exist_ok=True)
    json.dump(prs, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    return prs


def _t(s):
    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ")


def pr_metrics(prs_by_repo, start, end):
    """gh 응답 → 머지 PR·리드타임·재작업. 구간은 UTC [start, end)."""
    merged, leads, rework, errors = {}, [], [], {}
    for slug, prs in prs_by_repo.items():
        if isinstance(prs, dict):
            errors[slug] = prs.get("error")
            continue
        for pr in prs:
            if not (start <= pr["mergedAt"][:19] < end):
                continue
            key = f"{slug}→{pr['baseRefName']}"
            merged[key] = merged.get(key, 0) + 1
            created = _t(pr["createdAt"])
            leads.append((_t(pr["mergedAt"]) - created).total_seconds() / 3600)
            rework.append(sum(1 for c in pr.get("commits") or [] if _t(c["committedDate"]) > created))
    leads.sort()
    return {
        "merged_total": sum(merged.values()),
        "merged_by_base": dict(sorted(merged.items())),
        "lead_hours_median": round(statistics.median(leads), 1) if leads else None,
        "lead_hours_p90": round(leads[min(len(leads) - 1, int(len(leads) * 0.9))], 1) if leads else None,
        "rework_commits_per_pr": round(sum(rework) / len(rework), 2) if rework else None,
        "gh_errors": errors,
    }


def render(m):
    t, p = m["transcripts"], m["prs"]
    lines = [
        f"# 결과·효율 지표 {m['start'][:10]} ~ {m['end'][:10]} (UTC, 끝 제외)",
        "",
        "| 지표 | 값 |",
        "| --- | --- |",
        f"| 세션 | {t['sessions']} |",
        f"| 비용 메인 / 서브에이전트 | ${t['cost_main']} / ${t['cost_sub']} |",
        f"| 세션당 비용 중앙값 | ${t['cost_per_session_median']} |",
        f"| 350K 초과 비용 / 세션 | ${t['cost_over_350k']} / {t['sessions_over_350k']} |",
        f"| 첫 턴 캐시 쓰기 평균 | {t['first_turn_cache_write_avg']} |",
        f"| 첫 턴 캐시 쓰기(위치별 세션 수·평균) | {', '.join(f'{k} {n}·{w}' for k, (n, w) in t['first_turn_cache_write_by_where'].items()) or '-'} |",
        f"| 모델별 세션 수·세션당 비용 중앙값 | {', '.join(f'{k} {n}·${c}' for k, (n, c) in t['by_model'].items()) or '-'} |",
        f"| 큰 도구 결과(30K자 초과) | {', '.join(f'{k} {v}' for k, v in t['big_results'].items()) or '0'} |",
        f"| 훅 실패 | {', '.join(f'{k} {v}' for k, v in m['hook_failures'].items()) or '0'} |",
    ]
    if p is not None:
        lines += [
            f"| 머지 PR | {p['merged_total']} ({', '.join(f'{k} {v}' for k, v in p['merged_by_base'].items()) or '-'}) |",
            f"| 리드타임 중앙값 / p90(시간) | {p['lead_hours_median']} / {p['lead_hours_p90']} |",
            f"| PR당 재작업 커밋 | {p['rework_commits_per_pr']} |",
        ]
        if p["gh_errors"]:
            lines.append(f"| gh 오류 | {p['gh_errors']} |")
    return "\n".join(lines) + "\n"


def main(argv):
    start, end, out = argv[1] + "T00:00:00", argv[2] + "T00:00:00", argv[3]
    os.makedirs(out, exist_ok=True)
    m = {"start": start, "end": end, "transcripts": transcript_metrics(start, end), "hook_failures": hook_failures(start, end), "prs": None}
    if "--no-gh" not in argv:
        m["prs"] = pr_metrics({s: fetch_prs(s, start, end, f"{out}/gh") for s in github_repos()}, start, end)
    json.dump(m, open(f"{out}/outcome-metrics.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    open(f"{out}/outcome-metrics.md", "w", encoding="utf-8").write(render(m))
    print(render(m))


if __name__ == "__main__":
    main(sys.argv)
