#!/usr/bin/env python3
"""dispatch-board 의 턴 끝 판정 프롬프트를 채점한다. 정답은 Opus(high), 후보는 Haiku. 표본은 extract_judges.py 가 만든다.
사용: eval_judges.py <progress|asks|routine>[/<표본 이름>] <이름>=<effort>[:<서버 폴더>] ...
  서버 폴더는 고친 프롬프트가 든 dispatch-board/server 사본(기본은 agent-core 레포의 것). 정답은 기본 폴더의 프롬프트로 만든다.
  정의 자체를 고쳤으면 gold=<서버 폴더> 를 더해 정답도 그 프롬프트로 만든다.
결과는 judges/cache.jsonl 에 쌓아 다시 돌리면 이어 한다(프롬프트가 바뀌면 새로 부른다). 어긋난 것은 judges/<판정>-<이름>.miss.txt 에 적는다."""
import collections, hashlib, json, os, re, subprocess, sys, threading, time
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from host import TMP  # noqa: E402

DIR = os.path.expanduser("~/.claude/state/decide/judges")
CORE = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../config.json"), encoding="utf-8"))["core"]
SERVER = f"{CORE}/paseo/dispatch-board/server"
CALLER = f"{CORE}/adapters/claude/paseo/small-model.ts"
FILES = {"progress": "progress.ts", "asks": "asks.ts", "routine": "routine-result.ts"}
CACHE = f"{DIR}/cache.jsonl"
lock = threading.Lock()

LOAD = r"""
const fs=require('fs');const [dir,file,caller]=process.argv.slice(1);
const src=fs.readFileSync(dir+'/'+file,'utf8');const call=fs.readFileSync(caller,'utf8');
const states=/ASK_STATES\s*=\s*(\[[^\]]*\])/.exec(fs.readFileSync(dir+'/../shared/asks.ts','utf8'))[1];
const at=(name)=>{const m=new RegExp('const '+name+' = ([\\s\\S]*?);\\n(?=\\n|const|export|interface|/)').exec(src);return m[1]};
const pre='const ASK_STATES='+states+';const state={enum:ASK_STATES};';
const data=/const DATA_ONLY = (".*");/.exec(call)[1];
console.log(JSON.stringify({system:eval(pre+at('SYSTEM_PROMPT'))+'\n\n'+JSON.parse(data),schema:eval(pre+'('+at('SCHEMA')+')')}));
"""


def prompts(kind, server):
    out = subprocess.run(["node", "-e", LOAD, server, FILES[kind], CALLER], capture_output=True, text=True, check=True, encoding="utf-8").stdout
    return json.loads(out)


def load_cache():
    if not os.path.exists(CACHE):
        return {}
    return {r["key"]: r for r in map(json.loads, open(CACHE, encoding="utf-8"))}


cache = load_cache()


def ask(p, text, model, effort):
    key = hashlib.sha1(json.dumps([p, text, model, effort], ensure_ascii=False).encode()).hexdigest()
    if key in cache:
        return cache[key]
    cmd = ["claude", "-p", "--model", model, "--effort", effort, "--setting-sources", "", "--no-session-persistence", "--tools", "",
           "--strict-mcp-config", "--output-format", "json", "--json-schema", json.dumps(p["schema"], ensure_ascii=False), "--system-prompt", p["system"]]
    for _ in range(2):
        t0 = time.time()
        try:
            d = json.loads(subprocess.run(cmd, input=f"<자료>\n{text}\n</자료>", capture_output=True, text=True, timeout=120, cwd=TMP, encoding="utf-8").stdout)
        except (ValueError, subprocess.TimeoutExpired):
            continue
        if d.get("structured_output"):
            r = {"key": key, "out": d["structured_output"], "ms": int((time.time() - t0) * 1000), "cost": d.get("total_cost_usd") or 0}
            with lock:
                cache[key] = r
                with open(CACHE, "a", encoding="utf-8") as f:
                    f.write(json.dumps(r, ensure_ascii=False) + "\n")
            return r
    return {"out": None, "ms": 0, "cost": 0}


def clip_ends(t):
    return t if len(t) <= 2000 else f"{t[:1300]}\n…\n{t[-700:]}"


def progress_input(r):
    who = "(없음. 자동으로 이어진 턴)" if r["auto"] else r["request"]
    return f"사용자 요청: {who}\n마지막 답변: {clip_ends(r['answer'])}\n이전 진행 한 줄: (없음)"


def routine_input(r):
    return f"루틴: {r['title']}\n\n마지막 답변:\n{r['answer']}"


def asks_inputs(r, gold):
    """묶음의 턴마다 입력을 만든다. 앞 턴까지의 목록은 정답으로 채워, 한 턴의 잘못이 다음 턴 채점에 번지지 않게 한다."""
    items, out = [], []
    for i, t in enumerate(r["turns"]):
        if not items and not t["request"]:
            continue
        listed = "\n".join(f"{x['id']}. [{x['state']}] {x['text']} — {x['note']}" for x in items) or "(없음)"
        text = f"지금 목록:\n{listed}\n\n사용자 메시지:\n{t['request'] or '(없음. 자동으로 이어진 턴)'}\n\n답변:\n{t['answer']}"
        res = ask(gold, text, "opus", "high")
        out.append((f"{r['id']}.{i}", text, res))
        v = res["out"] or {}
        for u in v.get("update", []):
            for x in items:
                if x["id"] == u["id"]:
                    x.update(state=u["state"], note=u["note"])
        for a in v.get("add", []):
            items.append({"id": len(items) + 1, **a})
    return out


def compare(kind, g, h, text):
    """항목마다 (이름, 정답, 후보)."""
    if kind == "routine":
        return [("kind", g["kind"], h["kind"])]
    if kind == "progress":
        # see·done 은 자동으로 이어진 턴을 조용히 넘길지에만 쓰인다(progress.ts 의 quiet).
        quiet = lambda v: "자동으로 이어진 턴" in text[:40] and not v["see"] and not v["done"].strip()
        return [("waiting", g["waiting"], h["waiting"]), ("quiet", quiet(g), quiet(h))]
    # 사용자가 보는 것은 끝나지 않은 부탁과 물음의 수다. 상태가 그대로인 update 나, 새로 적지 않고 앞 일에 합친 끝난 일은 어긋남으로 치지 않는다.
    def after(v):
        left = {int(m[1]): m[2] for m in re.finditer(r"^(\d+)\. \[(\w+)\]", text.split("\n\n사용자 메시지:")[0], re.M)}
        left.update({u["id"]: u["state"] for u in v["update"] if u["id"] in left})
        states = list(left.values()) + [a["state"] for a in v["add"]]
        return sum(x in ("open", "missing") for x in states), states.count("ask")
    (gl, ga), (hl, ha) = after(g), after(h)
    return [("남은 일", gl, hl), ("물음", ga, ha), ("새 부탁 수", len(g["add"]), len(h["add"]))]


def main():
    (kind, _, part), specs = sys.argv[1].partition("/"), sys.argv[2:]
    rows = [json.loads(l) for l in open(f"{DIR}/{part}/{kind}.jsonl", encoding="utf-8")]
    golds = [s for s in specs if s.startswith("gold=")]
    specs = [s for s in specs if s not in golds]
    base = prompts(kind, os.path.expanduser(golds[0][5:]) if golds else SERVER)
    with ThreadPoolExecutor(6) as ex:
        if kind == "asks":
            cases = [c for group in ex.map(lambda r: asks_inputs(r, base), rows) for c in group]
        else:
            make = progress_input if kind == "progress" else routine_input
            texts = [(r["id"], make(r)) for r in rows]
            cases = [(i, t, g) for (i, t), g in zip(texts, ex.map(lambda x: ask(base, x[1], "opus", "high"), texts))]
        cases = [c for c in cases if c[2]["out"]]
        print(f"{kind}: 표본 {len(cases)}, 정답 비용 ${sum(c[2]['cost'] for c in cases):.2f}")
        for spec in specs:
            name, _, how = spec.partition("=")
            effort, _, server = how.partition(":")
            p = prompts(kind, os.path.expanduser(server) if server else SERVER)
            got = list(ex.map(lambda c: ask(p, c[1], "haiku", effort), cases))
            diff, total, table = collections.Counter(), 0, collections.Counter()
            with open(f"{DIR}/{part}/{kind}-{name}.miss.txt", "w", encoding="utf-8") as f:
                for (i, text, g), h in zip(cases, got):
                    if not h["out"]:
                        diff["실패"] += 1
                        continue
                    total += 1
                    bad = [x for x in compare(kind, g["out"], h["out"], text) if x[1] != x[2]]
                    for n, a, b in bad:
                        diff[n] += 1
                        table[f"{n}: {a}→{b}"] += 1
                    if bad:
                        f.write(f"=== {i} {bad}\n[정답] {json.dumps(g['out'], ensure_ascii=False)}\n[후보] {json.dumps(h['out'], ensure_ascii=False)}\n{text}\n\n")
            ms = sorted(h["ms"] for h in got if h["out"])
            print(f"  {name} ({how}): 어긋남 " + ", ".join(f"{k} {v}/{total} ({v / max(total, 1):.1%})" for k, v in diff.items())
                  + f" · p50 {ms[len(ms) // 2]}ms p95 {ms[int(len(ms) * .95)]}ms · 회당 ${sum(h['cost'] for h in got) / len(got):.5f}")
            for k, v in table.most_common(8):
                print("     ", v, k)


main()
