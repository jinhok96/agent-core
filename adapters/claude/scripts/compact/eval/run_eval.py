"""운용 구성(P)을 내장 compact(A)·기계 복원(C)과 같은 질문으로 비교한다. 원본 트랜스크립트는 읽기만 한다.

A: 내장 /compact
C: A + 기계 추출 복원(hook.py restore 와 같은 머리말)
P: 지금 운용 구성 = precise-compact 메모 + `/compact 정밀 compact` + compact-instructions.md
   + 기계 추출(턴별 결론·사용자 결정 저널 포함)·메모 복원 + recall.py 로 compact 전 원문 검색
복원만 바꾼 개선안은 ARMS 에 {"from": "P", ...} 로 더하면 P 의 메모·compact 를 재사용해 답변 호출 하나로 잰다.

사용: python3 run_eval.py <name> <원본 jsonl> <cut_line> [arm,...]
같은 <name> 으로 다시 돌리면 복사본·질문·이미 한 팔의 답을 재사용하고, 새 팔만 돌린 뒤 전체를 다시 블라인드 채점한다.
"""
import json
import os
import random
import re
import string
import subprocess
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "../.."))
from host import TMP  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
D = f"{TMP}/compact-eval"
name, src, cut = sys.argv[1], sys.argv[2], int(sys.argv[3])
want = sys.argv[4].split(",") if len(sys.argv) > 4 else ["A", "C", "P"]
out = f"{D}/out-{name}"
os.makedirs(out, exist_ok=True)
NO_TOOLS = ["--disallowedTools", "Read", "Grep", "Glob", "Bash", "Edit", "Write", "MultiEdit", "NotebookEdit",
            "Agent", "Task", "WebFetch", "WebSearch", "Skill", "ToolSearch"]
RESTORE = ("[compact 뒤 복원] 아래는 compact 직전에 저장한 상태입니다. 믿을 순서: 기계 추출(트랜스크립트·git 원문) > 세션 메모 > 요약. "
           "세션 메모는 모델이 쓴 것이라 틀릴 수 있으니, 기계 추출과 다르면 기계 추출을 따릅니다.\n\n")
NOTES_HEAD = "\n# 세션 메모 (compact 직전 모델이 작성, 틀릴 수 있음. 다음 정밀 compact 때 이 파일을 갱신합니다)\n\n"
# 팔 정의: notes = 메모 프롬프트 파일, compact = /compact 인자 파일, recall = 원문 검색 허용, from = 메모·compact 를 재사용할 팔
ARMS = {"P": {"notes": "prompt_notes.md", "compact": os.path.join(ROOT, "compact-instructions.md"), "recall": True}}
RECALL = os.path.join(ROOT, "recall.py")
MODEL = json.load(open(os.path.join(ROOT, "../config.json"), encoding="utf-8"))["models"]["main"]
state = json.load(open(f"{out}/state.json", encoding="utf-8")) if os.path.exists(f"{out}/state.json") else {"cost": {}, "answers": {}}


def save():
    json.dump(state, open(f"{out}/state.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)


def log(msg):
    print(f"[{name}] {msg}", flush=True)
    with open(f"{out}/log.txt", "a", encoding="utf-8") as f:
        f.write(msg + "\n")


def claude(label, prompt, resume=None, fork=False, extra=()):
    cmd = ["claude", "-p", "--model", MODEL, "--output-format", "json",
           "--settings", '{"disableAllHooks":true}', *extra]
    if resume:
        cmd += ["--resume", resume]
    if fork:
        cmd += ["--fork-session"]
    cmd += ["--", prompt]
    r = subprocess.run(cmd, cwd=state["cwd"], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=1800, encoding="utf-8")
    i = r.stdout.find("{")
    d = json.loads(r.stdout[i:]) if i >= 0 else {}
    state["cost"][label] = d.get("total_cost_usd", 0)
    save()
    log(f"{label}: ${state['cost'][label]:.2f} session={d.get('session_id')} err={d.get('is_error')} {r.stderr[-200:] if r.returncode else ''}")
    return d.get("session_id"), d.get("result") or ""


def parse_json_array(t):
    return json.loads(t[t.find("["): t.rfind("]") + 1])


def read(p):
    return open(p if os.path.isabs(p) else f"{HERE}/{p}", encoding="utf-8").read()


if "base" not in state:
    state["base"], state["cwd"] = subprocess.check_output(["python3", f"{HERE}/make_copy.py", src, str(cut), name], text=True, encoding="utf-8").strip().split(" ", 1)
    save()
mech = subprocess.check_output(["python3", f"{ROOT}/extract.py", src, str(cut)], text=True, encoding="utf-8")
open(f"{out}/mechanical.md", "w", encoding="utf-8").write(mech)
if "probes" not in state:
    condensed = subprocess.check_output(["python3", f"{HERE}/condense.py", src, str(cut)], text=True, encoding="utf-8")
    _, txt = claude("probes", read("prompt_probes.md") + "\n\n" + condensed, extra=NO_TOOLS)
    state["probes"] = parse_json_array(txt)
    save()
probes = state["probes"]
q = read("prompt_answer.md") + "\n\n" + "\n".join(f"{p['id']}. {p['question']}" for p in probes)


def answer(arm, sid, prefix, recall=False):
    if recall:
        qq = q.replace("도구를 쓰지 말고 지금 가진 맥락만으로", "recall.py 검색 말고 다른 도구는 쓰지 말고")
        extra = [t for t in NO_TOOLS if t != "Bash"] + ["--allowedTools", f"Bash(python3 {RECALL}:*)"]
        _, t = claude(f"{arm}_answer", prefix + qq, resume=sid, fork=True, extra=extra)
    else:
        _, t = claude(f"{arm}_answer", prefix + q, resume=sid, fork=True, extra=NO_TOOLS)
    state["answers"][arm] = {str(a["id"]): a["answer"] for a in parse_json_array(t)}
    save()


for arm in want:
    if arm in state["answers"]:
        continue
    if arm in ("A", "C"):
        if "A_sid" not in state:
            state["A_sid"], _ = claude("A_compact", "/compact", resume=state["base"], fork=True)
            save()
        answer(arm, state["A_sid"], "" if arm == "A" else RESTORE + mech + "\n\n")
        continue
    spec = ARMS[arm]
    if spec.get("from"):
        sid, notes = state[f"{spec['from']}_sid"], open(f"{out}/{spec['from']}_notes.md", encoding="utf-8").read()
    else:
        sid, notes = claude(f"{arm}_notes", read(spec["notes"]) + "\n\n" + mech, resume=state["base"], fork=True, extra=NO_TOOLS)
        open(f"{out}/{arm}_notes.md", "w", encoding="utf-8").write(notes)
        claude(f"{arm}_compact", "/compact 정밀 compact\n" + read(spec["compact"]), resume=sid)
        state[f"{arm}_sid"] = sid
        save()
    copy = os.path.expanduser("~/.claude/projects/" + re.sub(r"[/.:~\\]", "-", state["cwd"]) + f"/{state['base']}.jsonl")
    # hook.py on_restore 와 같은 안내
    hint = (f"\n\n## compact 전 원문 검색\ncompact 전 대화·도구 결과 원문은 `{copy}` 에 그대로 있습니다. 요약·메모에 없는 세부"
            f"(경로·값·에러 원문·결정 이유·사용자 발언)가 필요하면 추측하지 말고 `python3 {RECALL} {copy} <검색어...>` 로 찾고, "
            "`--show <번호>` 로 기록 전체를 봅니다.") if spec.get("recall") else ""
    answer(arm, sid, RESTORE + mech + hint + NOTES_HEAD + notes + "\n\n", recall=spec.get("recall"))

# 블라인드 채점: 팔 이름을 섞은 글자로 가린다
arms = sorted(state["answers"])
random.shuffle(arms)
label = dict(zip(string.ascii_uppercase[23:] + string.ascii_uppercase, arms))  # X, Y, Z, A, B, …
items = [{"id": p["id"], "category": p["category"], "question": p["question"], "reference": p["reference"],
          **{k: state["answers"][v].get(str(p["id"]), "(답 없음)") for k, v in label.items()}} for p in probes]
judge = read("prompt_judge.md").replace("세 답(X, Y, Z)", f"답 {len(label)}개({', '.join(label)})")
judge = judge.replace('"X":0,"Y":0,"Z":0', ",".join(f'"{k}":0' for k in label))
_, t = claude("judge", judge + "\n\n" + json.dumps(items, ensure_ascii=False, indent=1), extra=NO_TOOLS)
scores = parse_json_array(t)
cat = {str(p["id"]): p["category"] for p in probes}
tot = {a: 0 for a in arms}
by_cat = {}
for s in scores:
    for k, a in label.items():
        tot[a] += s.get(k, 0)
        by_cat.setdefault(cat.get(str(s["id"]), "?"), {}).setdefault(a, 0)
        by_cat[cat.get(str(s["id"]), "?")][a] += s.get(k, 0)
json.dump({"label": label, "scores": scores, "total": tot, "by_category": by_cat, "cost": state["cost"], "probes": probes},
          open(f"{out}/result.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
log("총점(만점 %d): %s, 누적 비용 $%.2f" % (5 * len(scores), tot, sum(state["cost"].values())))
