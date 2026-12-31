"""python3 bench.py <review|locate|ui> <동시 수> : 표본은 cases.json(형식은 cases.py), 결과는 /tmp/agent-eval/out/<id>.json. 이미 있으면 건너뜀."""
import subprocess as sp,os,re,json,sys,time,concurrent.futures as F
from cases import WORK,load
H=os.path.expanduser('~/.claude');os.makedirs(f'{WORK}/out',exist_ok=True)
def body(n): return re.sub(r'^---\n.*?\n---\n','',open(f'{H}/agents/{n}.md', encoding='utf-8').read(),count=1,flags=re.S)
G='\n\n# 전역 CLAUDE.md\n'+open(H+'/CLAUDE.md', encoding='utf-8').read()
def run(id,cwd,system,prompt,model,effort,tools='Read,Bash',agent=None):
    f=f'{WORK}/out/{id}.json'
    if os.path.exists(f): return
    c=['claude','-p','--output-format','json','--no-session-persistence','--setting-sources','project','--strict-mcp-config','--permission-mode','bypassPermissions']
    if agent: c+=['--agent',agent]
    else: c+=['--system-prompt',system,'--tools',tools]
    if model: c+=['--model',model]
    if effort: c+=['--effort',effort]
    t=time.time();x=sp.run(c,input=prompt,capture_output=True,text=True,cwd=cwd,timeout=1500, encoding='utf-8')
    try: j=json.loads(x.stdout)
    except Exception: print('실패',id,x.stdout[:300],x.stderr[:300],flush=True);return
    json.dump(dict(id=id,sec=time.time()-t,usd=j.get('total_cost_usd'),turns=j.get('num_turns'),models=list((j.get('modelUsage') or {}).keys()),result=j.get('result')),open(f,'w', encoding='utf-8'),ensure_ascii=False);print(id,round(time.time()-t),j.get('num_turns'),round(j.get('total_cost_usd') or 0,2),flush=True)
J=[];w=sys.argv[1];S=load(w)
if w=='review':
    for rep in(1,2):
        for d in (c['id'] for c in S):
            for m,e in(('sonnet','medium'),('opus','medium'),('opus','high'),('sonnet','high')):
                p=f"방금 끝난 변경 한 건을 독립 리뷰해 주세요. 고치지 말고 실제 문제만 `파일:줄` 근거와 함께 보고합니다.\n\n작업 폴더: {WORK}/{d} (의존성은 설치돼 있지 않아 타입 검사·테스트는 돌릴 수 없습니다)\n변경 범위: `git diff HEAD~1..HEAD`\n요구사항(커밋 메시지):\n{open(f'{WORK}/{d}.msg', encoding='utf-8').read()}"
                J.append((f'review-{d}-{m}-{e}-{rep}',f'{WORK}/{d}',body('code-reviewer')+G,p,m,e))
if w=='locate':
    for rep in(1,2):
        for t,cwd,p in ((c['id'],c['cwd'],c['prompt']) for c in S):
            J.append((f'locate-{t}-haiku-{rep}',cwd,body('code-locator'),p,'haiku','medium'))
            J.append((f'locate-{t}-sonnet-{rep}',cwd,body('code-locator'),p,'sonnet','low'))
            J.append((f'locate-{t}-explore-{rep}',cwd,None,p,None,None,None,'Explore'))
if w=='ui':
    for rep in(1,2):
        for pg,url,vp,spec in ((c['id'],c['url'],c['viewport'],c['spec']) for c in S):
            for m,e in(('opus','medium'),('sonnet','medium'),('sonnet','high')):
                s=f'ev-{pg}-{m}-{e}-{rep}'
                p=f"{url} 화면이 보기에 어색하거나 깨진 곳이 있는지 {vp} 폭에서 육안 판정해 주세요. {spec}\n브라우저는 `agent-browser --config ~/.agent-browser/config.json --session {s}` 로 따로 띄워 쓰고(사용자 탭을 쓰지 않습니다), 끝나면 그 세션만 close 합니다. 시안은 없습니다. 찾은 문제를 번호로 모두 적어 주세요. 소스 HTML 파일은 읽지 않습니다."
                J.append((f'ui-{pg}-{m}-{e}-{rep}',WORK,body('ui-verifier')+G,p,m,e))
with F.ThreadPoolExecutor(int(sys.argv[2])) as ex: list(ex.map(lambda a:run(*a),J))
print('끝',w)
