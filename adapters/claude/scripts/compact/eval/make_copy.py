"""원본 트랜스크립트의 앞 cut 줄을 새 세션 id 로 별도 프로젝트 폴더에 복사한다. 원본은 읽기만 한다."""
import json, os, sys, uuid
src, cut, name = sys.argv[1], int(sys.argv[2]), sys.argv[3]
cwd = f'/private/tmp/compact-eval/run-{name}'
os.makedirs(cwd, exist_ok=True)
proj = os.path.expanduser('~/.claude/projects/' + cwd.replace('/', '-').replace('.', '-'))
os.makedirs(proj, exist_ok=True)
sid = str(uuid.uuid4())
with open(src, errors='ignore') as f, open(f'{proj}/{sid}.jsonl', 'w') as o:
    for i, l in enumerate(f):
        if i >= cut: break
        try: d = json.loads(l)
        except Exception: continue
        if 'sessionId' in d: d['sessionId'] = sid
        if 'cwd' in d: d['cwd'] = cwd
        o.write(json.dumps(d, ensure_ascii=False) + '\n')
print(sid, cwd)
