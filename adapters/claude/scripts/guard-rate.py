# Stop 훅 차단률: 최근 N일 최상위 세션의 사용자 프롬프트 100개당 ask-guard·korean-guard 차단 수. 사용법: python3 guard-rate.py [일수]
import glob,os,json,time,sys,collections
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import host
days=int(sys.argv[1]) if len(sys.argv)>1 else 14
since=time.time()-days*86400
ask=set();kor=set();prompts=set()
for f in glob.glob(os.path.expanduser('~/.claude/projects/*/*.jsonl')):  # 최상위 세션만
    if os.path.getmtime(f)<since: continue
    for line in open(f,errors='ignore', encoding='utf-8'):
        try:d=json.loads(line)
        except:continue
        ts=d.get('timestamp','')
        if not ts or time.mktime(time.strptime(ts[:19],'%Y-%m-%dT%H:%M:%S'))<since: continue
        s=line
        u=d.get('uuid')
        if '[ask-guard]' in s and d.get('type')!='assistant': ask.add(u)
        if '[korean-guard]' in s and d.get('type')!='assistant': kor.add(u)
        m=d.get('message')
        if d.get('type')=='user' and isinstance(m,dict) and isinstance(m.get('content'),str) and not d.get('isMeta') and 'hook' not in m['content'][:40]:
            prompts.add(u)
print(f'{days}일: 사용자 프롬프트 {len(prompts)}, ask-guard {len(ask)} ({len(ask)/max(1,len(prompts))*100:.1f}/100), korean-guard {len(kor)} ({len(kor)/max(1,len(prompts))*100:.1f}/100)')
