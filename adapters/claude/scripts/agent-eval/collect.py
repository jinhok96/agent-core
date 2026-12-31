"""서브에이전트 실행을 모아 종류별로 집계한다(최근 30일 안의 파일만 읽음).
사용: collect.py <시작일 YYYY-MM-DD>   → ~/.claude/state/agent-eval/runs.jsonl 과 표
이어서 follow.py(보고 뒤 부모 세션이 한 일을 붙임) → adopt.py(코드 리뷰 지적이 반영됐는지 Sonnet 이 판정).
최종 보고는 대개 글이 아니라 SubagentHandback 도구의 message 에 있다."""
import sys,glob,json,os,re,importlib.util,datetime
from cases import FORK
H=os.path.expanduser('~/.claude')
sp=importlib.util.spec_from_file_location('ta',H+'/scripts/token-audit.py');ta=importlib.util.module_from_spec(sp);sp.loader.exec_module(ta)
since=sys.argv[1]
def txt(c):
    if isinstance(c,str): return c
    return '\n'.join(b.get('text','') for b in c or [] if isinstance(b,dict) and b.get('type')=='text')
def ts(s): return datetime.datetime.fromisoformat(s.replace('Z','+00:00'))
def one(m):
    j=m[:-10]+'.jsonl'
    if not os.path.exists(j): return
    try: meta=json.load(open(m, encoding='utf-8'))
    except Exception: return
    use={};first=last=None;prompts=[];tools=[];terr=0;final='';hand='';ctx=0;models={}
    for l in open(j,errors='ignore', encoding='utf-8'):
        try:r=json.loads(l)
        except: continue
        t=r.get('timestamp')
        if t: first=first or t; last=t
        msg=r.get('message') or {}
        if r.get('type')=='user':
            c=msg.get('content')
            tr=[b for b in c if isinstance(b,dict) and b.get('type')=='tool_result'] if isinstance(c,list) else []
            terr+=sum(1 for b in tr if b.get('is_error'))
            if not tr and not r.get('isMeta'):
                x=txt(c)
                if x.strip(): prompts.append(x)
        elif r.get('type')=='assistant':
            u=msg.get('usage') or {};use[msg.get('id')]=(msg.get('model'),u)
            for b in msg.get('content') or []:
                if b.get('type')=='tool_use' and b['name']=='SubagentHandback': hand=(b.get('input') or {}).get('message') or hand
                elif b.get('type')=='tool_use': tools.append((b['name'],json.dumps(b.get('input'),ensure_ascii=False)[:400]))
                if b.get('type')=='text' and b['text'].strip(): final=b['text']
    if not first or first<since: return
    if hand: final=hand
    c=0
    for mo,u in use.values():
        c+=ta.cost(mo,u); models[mo]=models.get(mo,0)+1
        ctx=max(ctx,sum(u.get(k,0) or 0 for k in('input_tokens','cache_read_input_tokens','cache_creation_input_tokens')))
    parts=m.replace(os.sep,'/').split('/projects/')[1].split('/')
    return json.dumps(dict(type=meta.get('agentType'),desc=meta.get('description'),tid=meta.get('toolUseId'),proj=parts[0],sess=parts[1],file=j,first=first,last=last,sec=(ts(last)-ts(first)).total_seconds(),cost=round(c,4),calls=len(use),tools=len(tools),terr=terr,ctx=ctx,models=models,nprompt=len(prompts),prompt=prompts[0] if prompts else '',plen=len(prompts[0]) if prompts else 0,final=final,flen=len(final),tl=tools,finished=meta.get('finished')),ensure_ascii=False)

if __name__=='__main__':
    import multiprocessing as mp,time
    lim=time.time()-86400*30
    ms=[m for m in glob.glob(H+'/projects/*/*/subagents/**/*.meta.json',recursive=True) if os.path.getmtime(m)>lim]
    with mp.get_context(FORK).Pool(8) as p: rows=[x for x in p.imap_unordered(one,ms,8) if x]
    os.makedirs(H+'/state/agent-eval',exist_ok=True);open(H+'/state/agent-eval/runs.jsonl','w', encoding='utf-8').write('\n'.join(rows)+'\n');print(len(rows))
    import collections as C,statistics as S
    g=C.defaultdict(list)
    for x in rows: x=json.loads(x);g[x['type'] or '-'].append(x)
    p9=lambda v:sorted(v)[int(len(v)*.9)] if len(v)>1 else v[0]
    for t,v in sorted(g.items(),key=lambda x:-sum(r['cost'] for r in x[1])):
        print(f"{t:18} {len(v):4}회 ${sum(r['cost'] for r in v):7.1f} 중앙 ${S.median(r['cost'] for r in v):.2f} | 도구 중앙 {S.median(r['tools'] for r in v):.0f} 90% {p9([r['tools'] for r in v])} | {S.median(r['sec'] for r in v):.0f}초 | 최대 컨텍스트 중앙 {S.median(r['ctx'] for r in v)/1000:.0f}k | BLOCKED {sum('BLOCKED' in r['final'][:120] for r in v)} | 이어진 세션 {len({r['sess'] for r in v})}")
