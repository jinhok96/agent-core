#!/usr/bin/env python3
"""web-researcher 하위 에이전트 1회당 비용을 기준일 앞뒤로 나눠 집계한다.

조사 절차(agents/web-researcher.md)나 src.mjs 를 바꾼 뒤 효과를 같은 잣대로 재려고 쓴다.
모델 호출 수·누적 입력 토큰(캐시 포함)·마지막 컨텍스트·도구별 호출 수의 중앙값과 p90 을 낸다.

Usage: research-stats.py <기준일 YYYY-MM-DD> [--agent web-researcher]
"""
import glob, json, os, statistics, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import host  # noqa: E402,F401

if len(sys.argv) < 2:
    sys.exit(__doc__)
cut = sys.argv[1]
agent = sys.argv[sys.argv.index('--agent') + 1] if '--agent' in sys.argv else 'web-researcher'
KEYS = ['calls', 'ctx', 'last', 'WebSearch', 'extended', 'WebFetch', 'Bash', 'src.mjs']

groups = {'before': [], 'after': []}
for meta in glob.glob(os.path.expanduser('~/.claude/projects/**/subagents/*.meta.json'), recursive=True):
    try:
        if json.load(open(meta, encoding='utf-8')).get('agentType') != agent:
            continue
    except Exception:
        continue
    path = meta[: -len('.meta.json')] + '.jsonl'
    if not os.path.exists(path):
        continue
    run = dict.fromkeys(KEYS, 0)
    seen, start = set(), None
    for line in open(path, errors='ignore', encoding='utf-8'):
        try:
            d = json.loads(line)
        except Exception:
            continue
        start = start or d.get('timestamp')
        m = d.get('message') or {}
        if d.get('type') != 'assistant':
            continue
        for b in m.get('content') or []:
            if not isinstance(b, dict) or b.get('type') != 'tool_use':
                continue
            name, inp = b.get('name'), b.get('input') or {}
            if name in run:
                run[name] += 1
            if name == 'WebSearch' and inp.get('mode') == 'extended':
                run['extended'] += 1
            if name == 'Bash' and 'scripts/web/src.mjs' in inp.get('command', ''):
                run['src.mjs'] += 1
        if m.get('id') in seen:  # 스트리밍으로 같은 응답이 여러 줄에 나뉘어 있다
            continue
        seen.add(m.get('id'))
        u = m.get('usage') or {}
        c = u.get('input_tokens', 0) + u.get('cache_read_input_tokens', 0) + u.get('cache_creation_input_tokens', 0)
        run['calls'] += 1
        run['ctx'] += c
        run['last'] = c
    if start and run['calls']:
        groups['after' if start[:10] >= cut else 'before'].append(run)

for g, runs in groups.items():
    print(f'{g} {cut}: {len(runs)}회')
    for k in KEYS:
        v = sorted(r[k] for r in runs)
        if v:
            print(f'  {k:10} median {statistics.median(v):>10,.0f}  p90 {v[int(len(v) * .9)]:>10,}')
