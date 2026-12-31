"""표본 파일(이 폴더의 cases.json, 프로필이 scripts/agent-eval/ 에 둔다)을 읽는다. 실제 레포의 커밋이라 core 에는 없다.
{"review": [{"id": "A", "repo": "~/repos/앱", "commit": "sha", "edits": [["파일", "앞", "뒤"]], "remove": ["파일"], "bugs": ["심은 버그 설명"]}],
 "locate": [{"id": "T1", "cwd": "~/repos/앱", "prompt": "찾을 것"}],
 "ui": [{"id": "orders", "url": "http://127.0.0.1:8931/orders.html", "viewport": "1280x800", "spec": "화면이 지켜야 할 것"}]}
id 에는 - 를 쓰지 않는다(결과 파일 이름을 - 로 나눈다)."""
import json,os,sys
sys.path.insert(0,os.path.join(os.path.dirname(os.path.abspath(__file__)),".."))
from host import TMP,WINDOWS
WORK=f"{TMP}/agent-eval"
FORK="spawn" if WINDOWS else "fork"  # Windows 에는 fork 가 없다. spawn 은 자식이 모듈을 다시 읽는다
def load(kind):
    f=os.path.join(os.path.dirname(os.path.abspath(__file__)),'cases.json')
    if not os.path.exists(f): sys.exit(f'{f} 이 없습니다. 형식:\n{__doc__}')
    S=json.load(open(f, encoding="utf-8")).get(kind) or sys.exit(f'{f} 에 {kind} 표본이 없습니다. 형식:\n{__doc__}')
    for s in S:
        if '-' in s['id']: sys.exit(f"표본 id 에 - 를 쓸 수 없습니다: {s['id']}")
        for k in('repo','cwd'):
            if k in s: s[k]=os.path.expanduser(s[k])
    return S
