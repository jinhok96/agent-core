"""코드 리뷰 비교용: cases.json 의 실제 커밋을 /tmp/agent-eval/<id> 에 되살리고 버그를 심는다. 이어서 bench.py review 4, score.py 3."""
import subprocess as sp,os,shutil
from cases import WORK,load
def g(d,*a): return sp.run(['git','-C',d,*a],check=True,capture_output=True,text=True, encoding='utf-8').stdout
def pipe(a,b): sp.run(b,input=sp.run(a,check=True,capture_output=True).stdout,check=True)
def writable(f,p,_): os.chmod(p,0o700);f(p)  # Windows 는 읽기 전용 파일(.git/objects)을 지우지 못한다
def clear(d):
    if os.path.isdir(d): shutil.rmtree(d,onerror=writable)
def commit(d,msg): g(d,'add','-A');g(d,'-c','user.name=t','-c','user.email=t@t','-c','core.hooksPath=/dev/null','commit','-q','-m',msg)
for c in load('review'):
    k,src=c['id'],c['repo'];d=f'{WORK}/{k}';clear(d);os.makedirs(d);g(d,'init','-q','-b','main')
    par=g(src,'rev-parse',c['commit']+'^').strip();full=g(src,'rev-parse',c['commit']).strip()
    pipe(['git','-C',src,'archive',par],['tar','-x','-C',d]);commit(d,'base')
    pipe(['git','-C',src,'diff','--binary',par,full],['git','-C',d,'apply','--index'])
    for f,a,b in c['edits']:
        p=f'{d}/{f}';s=open(p, encoding='utf-8').read();assert a in s,(k,f,a);open(p,'w', encoding='utf-8').write(s.replace(a,b,1))
    for f in c.get('remove',[]): os.remove(f'{d}/{f}')
    msg=g(src,'log','-1','--format=%B',full).split('Co-Authored')[0].strip()
    commit(d,msg);open(f'{WORK}/{k}.msg','w', encoding='utf-8').write(msg)
    print(k,g(d,'show','--stat','--format=%s','HEAD').splitlines()[-1])
