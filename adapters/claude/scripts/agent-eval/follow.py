"""실행마다 부모가 보고를 받은 뒤 한 일(다음 사용자 말 또는 60개 행동까지)을 붙인다."""
import json,glob,os,collections as C
from cases import FORK
H=os.path.expanduser('~/.claude');os.chdir(H+'/state/agent-eval')
R=[json.loads(l) for l in open('runs.jsonl', encoding='utf-8')]
by=C.defaultdict(list)
for r in R: by[(r['proj'],r['sess'])].append(r)
def one(k):
    p=f"{H}/projects/{k[0]}/{k[1]}.jsonl"
    if not os.path.exists(p): return []
    ev=[]
    for l in open(p,errors='ignore', encoding='utf-8'):
        if '"type":"api-request"' in l[:40]: continue
        try:r=json.loads(l)
        except: continue
        if r.get('type') in('user','assistant') and not r.get('isSidechain'): ev.append(r)
    out=[]
    for r in by[k]:
        acts=[]
        for e in ev:
            if e.get('timestamp','')<=r['last']: continue
            c=(e.get('message') or {}).get('content')
            if e['type']=='user':
                if isinstance(c,str) and c.strip() and not e.get('isMeta') and '<task-notification' not in c and acts and len(acts)>3:
                    acts.append(['사용자',c[:600]]);break
                continue
            for b in c or []:
                if b.get('type')=='text' and b['text'].strip(): acts.append(['글',b['text'][:2500]])
                elif b.get('type')=='tool_use':
                    i=b['input'];n=b['name']
                    if n in('Edit','Write'): acts.append([n,i.get('file_path','')+'\n-'+str(i.get('old_string',''))[:300]+'\n+'+str(i.get('new_string',i.get('content','')))[:500]])
                    elif n=='Bash': acts.append([n,i.get('command','')[:700]])
                    elif n!='Read': acts.append([n,json.dumps(i,ensure_ascii=False)[:300]])
            if len(acts)>=60: break
        r['after']=acts;out.append(r)
    return out
if __name__=='__main__':
    import multiprocessing as mp
    with mp.get_context(FORK).Pool(8) as p: rows=[r for v in p.imap_unordered(one,list(by)) for r in v]
    open('follow.jsonl','w', encoding='utf-8').write('\n'.join(json.dumps(r,ensure_ascii=False) for r in rows)+'\n')
    print(len(rows),C.Counter(bool(r['after']) for r in rows))
