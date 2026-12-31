#!/usr/bin/env python3
"""Paseo 사용 리뷰 루틴용 사용 기록 집계. 같은 입력이면 같은 출력을 낸다.

사용법:
  python3 ~/.claude/scheduled-tasks/paseo-usage-review/paseo-usage.py <START> <END> <출력 폴더>
  (START·END 는 YYYY-MM-DD. usage-log/events 의 <날짜>.jsonl 중 START <= 날짜 < END 를 읽는다)

입력: usage-log 플러그인이 쌓는 이벤트. 항목 정의는 그 OVERVIEW.md.
출력: <출력 폴더>/paseo-usage.md
  1. 개요: 날짜별 이벤트 수, 앱 실행 수, 활동 시간(30초 단위 activity 이벤트 x 0.5분, 추정)
  2. 화면별: 경로(id 를 :id 로 바꿈)마다 진입 수·활동 분·클릭 수
  3. 클릭 상위: 누른 요소(testid·role·라벨)와 그 화면. testid·라벨이 없으면 testid 칸에 「↑더 위 testid」,
     라벨 칸에 「tab:열린 탭 종류 icon:아이콘 이름」
     testid 의 세션·탭·파일 id 는 :id·탭 종류로, 라벨의 「PR #번호 상태」들은 「PR」 하나로 묶는다
  3-1. 반복 흐름: 같은 앱 실행 안에서 15초 간격 이내로 이어 누른 세 요소, 3회 이상
  4. 단축키 상위, ⌘K 에서 Enter 로 고른 것(명령 이름, 세션·파일은 종류)
  5. 오류 상위: 메시지 앞 120자로 묶음(리소스 로드 실패는 뒤에 srcKind·within·tab)
  6. 세션: 턴 결과 분포, 권한 요청 도구 상위와 응답 분포
  7. 응답 확인 지연: 최상위 세션 턴이 끝난 뒤 그 워크스페이스 화면을 처음 연 때까지(이미 보고 있었으면 0)
  8. 입력: 메시지 보내기 수·글자 수, 질문 선택지에서 권장안을 고른 비율, 복사·붙여넣기·끌어 놓기
  9. 성능: 화면별 200ms 넘는 긴 작업 수·최대
  10. 턴: 사용자가 보낸 턴(보내기 30초 안에 시작)과 자동 턴, 소요 시간, 실패 원인
  11. 플러그인 도구 활용: ~/.claude/projects 트랜스크립트의 플러그인 도구별 호출 수(0회 포함),
      tool-hints 훅(~/.claude/state/tool-hints.jsonl)이 넣은 힌트 수,
      도구가 있는 데이터 파일을 Bash·Edit·Write 로 직접 다룬 수(플러그인 개발 세션은 뺌)
  12. 플러그인 기능 사용: 플러그인 기능(FEATURES)마다 사용자 진입·활동·클릭·키와 에이전트 도구 호출, 그 합.
      측정하지 않는 기능과, 기록에 나왔지만 목록에 없는 플러그인 화면·패널·기능 사용(plugin.use)·설치된 플러그인

라벨 정리: 수집 코드(usage-log client/web.ts)와 같은 규칙으로 「<제목>, <상태>」 라벨의 제목을 떼고, 대화·질문 영역 라벨은 버린다
(수집 규칙이 바뀌기 전 기록도 같은 모양으로 묶이게).
"""
import base64
import bisect
import collections
import glob
import json
import os
import re
import statistics
import sys
import time
from datetime import datetime


def local_day(ts):
    """UTC ISO 시각을 앱 이벤트와 같은 로컬 날짜(YYYY-MM-DD)로 바꾼다. 못 읽으면 빈 문자열."""
    try:
        return datetime.fromisoformat(ts.replace('Z', '+00:00')).astimezone().strftime('%Y-%m-%d')
    except (ValueError, AttributeError):
        return ''

if len(sys.argv) != 4:
    sys.exit('사용법: paseo-usage.py <START> <END> <출력 폴더>')
START, END, OUT = sys.argv[1:]
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../scripts'))
from paseo_data import config, data_path  # noqa: E402
CONFIG = config()
DIR = data_path('usage-log/events')

ID_SEG = re.compile(r'^((srv|wks|prj|agt)_[A-Za-z0-9]+|[0-9a-f]{8}-[0-9a-f-]{27,}|[A-Za-z0-9_-]*\d[A-Za-z0-9_-]{11,})$')


def norm(path):
    path = (path or '').split('?')[0].split('#')[0]
    return '/'.join(':id' if ID_SEG.match(s) else s for s in path.split('/')) or '/'


CONTENT_AREA = re.compile(r'^(assistant-message|user-message|question-form-card|question-form-option)')


URL = re.compile(r'(https?://|localhost:|127\.0\.0\.1:)\S+')
PR_PART = re.compile(r'^(PR )?#\d*')


def clean_label(tg):
    label = tg.get('label') or ''
    ids = [tg.get('testid') or ''] + list(tg.get('within') or [])
    if tg.get('input') or tg.get('role') in ('radio', 'radiogroup', 'option', 'checkbox') or any(CONTENT_AREA.match(i) for i in ids):
        return ''
    label = URL.sub('…', label)
    if ', ' in label:
        label = ', '.join(['…'] + [p.split(':')[0].strip() for p in label.split(', ')[1:]])
    # 「PR #882 초안, #65 머지됨」처럼 번호가 붙은 PR 부분은 「PR」 하나로 묶는다(같은 행이 PR 마다 쪼개지지 않게).
    # 앱이 40자에서 자른 꼬리(빈 조각)는 버린다.
    parts = []
    for p in label.split(', '):
        p = 'PR' if PR_PART.match(p) else p.strip(' ,')
        if p and not (p == 'PR' and parts and parts[-1] == 'PR'):
            parts.append(p)
    return ', '.join(parts)[:40]


TAB_KIND = re.compile(r'^(agent|terminal|browser|file|setup|commit_diff|provider_subagent|working_diff|changes_tree|files|pull_request)(_|$)')
ANY_ID = re.compile(r'(pane_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(srv|wks|prj|agt)_[A-Za-z0-9]+')


def tab_kind(tab_id):
    """탭 id 를 종류로. 플러그인 패널은 「플러그인/패널」(usage-log client/web.ts tabKind 와 같음)."""
    m = re.match(r'^plugin_(?:workspace|agent)_(\d+)_', tab_id)
    if m:
        rest = tab_id[m.end():]
        plugin = rest[:int(m.group(1))]
        p = re.match(r'^_(\d+)_', rest[len(plugin):])
        return f'{plugin}/{rest[len(plugin) + p.end():][:int(p.group(1))]}' if p else plugin
    m = TAB_KIND.match(tab_id)
    return m.group(1) if m else 'draft'


def norm_testid(testid):
    """testid 의 세션·탭·파일 id 를 묶어 같은 요소가 한 줄로 모이게 한다."""
    m = re.match(r'^(workspace-tab-(?:modified-)?)(.+)$', testid)
    if m:
        return m.group(1) + tab_kind(m.group(2))
    m = re.match(r'^workspace-plugin-close-(.+)$', testid)
    if m:
        try:
            return 'workspace-plugin-close-' + tab_kind(base64.urlsafe_b64decode(m.group(1) + '=' * (-len(m.group(1)) % 4)).decode())
        except ValueError:
            return 'workspace-plugin-close'
    m = re.match(r'^workspace-(\w+)-close-', testid)
    if m:
        return f'workspace-{m.group(1)}-close'
    return ANY_ID.sub(':id', testid)


def target_key(tg):
    tg = tg or {}
    label = clean_label(tg)
    testid = norm_testid(tg.get('testid') or '')
    # testid·라벨이 없는 요소는 앱이 더 위의 testid(within)·열린 탭 종류(tab)·아이콘(icon)을 남긴다.
    if not testid and not label:
        testid = '↑' + norm_testid(tg['within'][0]) if tg.get('within') else ''
        label = ' '.join(f'{k}:{tg[k]}' for k in ('tab', 'icon') if tg.get(k))
    parts = [testid, tg.get('role') or tg.get('tag') or '', label]
    return ' | '.join(parts)


def interactive(tg):
    """반복 흐름에 넣을 클릭: 버튼·메뉴·탭처럼 누를 대상이 분명한 것(대화 글 클릭은 뺀다)."""
    tg = tg or {}
    return bool(tg.get('role') or tg.get('tag') in ('button', 'a') or clean_label(tg))


events = []
files = sorted(f for f in glob.glob(os.path.join(DIR, '*.jsonl')) if START <= os.path.basename(f)[:10] < END)
for f in files:
    with open(f, encoding='utf-8') as fh:
        for line in fh:
            try:
                events.append(json.loads(line))
            except ValueError:
                pass
events.sort(key=lambda e: (e.get('t', 0), e.get('type', '')))
app = [e for e in events if e.get('src') == 'app']
daemon = [e for e in events if e.get('src') == 'daemon']

# 앱 실행(sid)마다 창이 보이는지·포커스가 있는지를 이벤트에 붙인다(응답 확인 지연용).
_state = {}
for a in app:
    st = _state.setdefault(a.get('sid'), {'vis': True, 'focus': True})
    if a['type'] == 'session.start':
        st['vis'] = a.get('visibility', 'visible') == 'visible'
        st['focus'] = a.get('focused', True) is not False
    elif a['type'] == 'visibility':
        st['vis'] = a.get('state') == 'visible'
    elif a['type'] == 'window.focus':
        st['focus'] = True
    elif a['type'] == 'window.blur':
        st['focus'] = False
    a['_seen'] = st['vis'] and st['focus']


def answer_wait():
    asked = {e.get('requestId'): e['t'] for e in daemon if e['type'] == 'agent.permission.ask'}
    waits = sorted((e['t'] - asked[e.get('requestId')]) / 60000 for e in daemon
                   if e['type'] == 'agent.permission.answer' and e.get('requestId') in asked)
    if not waits:
        return '측정할 요청 없음'
    return f'{len(waits)}건 중앙값 {statistics.median(waits):.1f}분, p90 {waits[min(len(waits) - 1, int(len(waits) * 0.9))]:.1f}분'


def visible_at(a):
    return a.get('_seen', False)

out = [f'# Paseo 사용 기록 {START} ~ {END}', '']
if not events:
    out.append(f'기록 없음(파일 {len(files)}개). usage-log 플러그인이 꺼져 있거나 설치 전 구간입니다.')
else:
    day_counts = collections.Counter()
    for e in events:
        day_counts[time.strftime('%Y-%m-%d', time.localtime(e['t'] / 1000))] += 1
    sessions = {e.get('sid') for e in app if e.get('type') == 'session.start'}
    activity = sum(1 for e in app if e.get('type') == 'activity')
    out += ['## 개요', '',
            f'- 이벤트 {len(events)}개(앱 {len(app)}, 데몬 {len(daemon)}), 앱 실행 {len(sessions)}회, 활동 약 {activity * 0.5:.0f}분',
            '- 날짜별: ' + ', '.join(f'{d} {n}' for d, n in sorted(day_counts.items())), '']

    screens = collections.defaultdict(lambda: [0, 0, 0])  # 진입, 활동, 클릭
    for e in app:
        p = norm(e.get('path'))
        if e['type'] in ('route', 'session.start'):
            screens[p][0] += 1
        elif e['type'] == 'activity':
            screens[p][1] += 1
        elif e['type'] == 'click':
            screens[p][2] += 1
    out += ['## 화면별', '', '| 화면 | 진입 | 활동(분) | 클릭 |', '|---|---|---|---|']
    for p, (n, a, c) in sorted(screens.items(), key=lambda kv: (-kv[1][1], -kv[1][0], kv[0]))[:25]:
        out.append(f'| `{p}` | {n} | {a * 0.5:.1f} | {c} |')
    out.append('')

    clicks = collections.Counter((target_key(e.get('target')), norm(e.get('path'))) for e in app if e['type'] == 'click')
    out += ['## 클릭 상위', '', '| 요소(testid \\| role \\| 라벨) | 화면 | 수 |', '|---|---|---|']
    for (k, p), n in sorted(clicks.items(), key=lambda kv: (-kv[1], kv[0]))[:30]:
        cell = k.replace('|', '\\|')
        out.append(f'| {cell} | `{p}` | {n} |')
    out.append('')

    flows = collections.Counter()
    by_sid = collections.defaultdict(list)
    for e in app:
        if e['type'] == 'click' and interactive(e.get('target')):
            by_sid[e.get('sid')].append(e)
    for seq in by_sid.values():
        for a, b, c in zip(seq, seq[1:], seq[2:]):
            if b['t'] - a['t'] <= 15_000 and c['t'] - b['t'] <= 15_000:
                flows[' → '.join(target_key(x.get('target')) for x in (a, b, c))] += 1
    out += ['## 반복 흐름(이어 누른 세 요소, 3회 이상)', '']
    out += [f'- {n}회 {k}' for k, n in sorted(flows.items(), key=lambda kv: (-kv[1], kv[0])) if n >= 3][:15] or ['- 없음']
    out.append('')

    keys = collections.Counter(
        '+'.join([m for m in ('meta', 'ctrl', 'alt', 'shift') if e.get(m)] + [e.get('key', '')]) + (' (입력칸)' if e.get('inInput') else '')
        for e in app if e['type'] == 'key')
    out += ['## 단축키 상위', '']
    out += [f'- `{k}` {n}' for k, n in sorted(keys.items(), key=lambda kv: (-kv[1], kv[0]))[:20]] or ['- 없음']
    out.append('')

    picks = [e['pick'] for e in app if e['type'] == 'key' and e.get('pick')]
    picked = collections.Counter((p.get('kind') or '모름') + (f" {p['label']}" if p.get('label') else '') for p in picks)
    out += ['## ⌘K 에서 Enter 로 고른 것', '']
    out += [f'- {n}회 {k}' for k, n in sorted(picked.items(), key=lambda kv: (-kv[1], kv[0]))[:20]] or ['- 없음']
    if picks:
        first = sum(1 for p in picks if p.get('index') == 0)
        out.append(f'- 첫 행을 고른 비율 {first}/{len(picks)}')
    out.append('')

    # 리소스 로드 실패는 앱이 주소 종류·가장 가까운 testid·열린 탭 종류를 남긴다(2026-12-14~).
    def err_key(e):
        extra = ' '.join(f'{k}:{e[k]}' for k in ('srcKind', 'within', 'tab') if e.get(k))
        return (e['type'], (e.get('message') or '')[:120] + (f' ({extra})' if extra else ''))
    errs = collections.Counter(err_key(e) for e in app if e['type'].startswith('error'))
    out += ['## 오류 상위', '']
    out += [f'- {n}회 `{t}` {m}' for (t, m), n in sorted(errs.items(), key=lambda kv: (-kv[1], kv[0]))[:15]] or ['- 없음']
    out.append('')

    turns = collections.Counter(e.get('outcome') for e in daemon if e['type'] == 'agent.turn.end')
    asks = collections.Counter(e.get('tool') for e in daemon if e['type'] == 'agent.permission.ask')
    answers = collections.Counter(str(e.get('behavior')) for e in daemon if e['type'] == 'agent.permission.answer')
    created = collections.Counter('하위' if e.get('parentAgentId') else '최상위' for e in daemon if e['type'] == 'agent.create')
    out += ['## 세션', '',
            '- 세션 생성: ' + (', '.join(f'{k} {n}' for k, n in sorted(created.items())) or '없음'),
            '- 턴 결과: ' + (', '.join(f'{k} {n}' for k, n in sorted(turns.items())) or '없음'),
            '- 권한 요청 도구: ' + (', '.join(f'{k} {n}' for k, n in sorted(asks.items(), key=lambda kv: (-kv[1], kv[0]))[:10]) or '없음'),
            '- 권한 응답: ' + (', '.join(f'{k} {n}' for k, n in sorted(answers.items())) or '없음'),
            '- 질문·권한 요청에 답하기까지: ' + answer_wait(), '']

    # 턴이 끝난 뒤 그 워크스페이스 화면을 처음 본 때까지. 끝난 순간 창이 보이고 그 화면에 있었으면 0 이다.
    app_t = [a['t'] for a in app]
    lat, unseen = [], 0
    for e in daemon:
        if e['type'] != 'agent.turn.end' or e.get('parentAgentId') or e.get('background') or not e.get('workspaceId'):
            continue
        w, t0 = e['workspaceId'], e['t']
        i = bisect.bisect_left(app_t, t0)
        prev = app[i - 1] if i > 0 else None
        if prev and w in (prev.get('path') or '') and visible_at(prev):
            lat.append(0.0)
            continue
        hit = next((a['t'] for a in app[i:] if w in (a.get('path') or '') and a['type'] != 'visibility'), None)
        if hit is None or hit - t0 > 86_400_000:
            unseen += 1
        else:
            lat.append((hit - t0) / 60000)
    out += ['## 응답 확인 지연(최상위 세션)', '']
    if lat:
        lat.sort()
        p90 = lat[min(len(lat) - 1, int(len(lat) * 0.9))]
        out.append(f'- {len(lat)}턴: 중앙값 {statistics.median(lat):.1f}분, p90 {p90:.1f}분, 24시간 안 열지 않음 {unseen}턴')
    else:
        out.append(f'- 측정할 턴 없음(24시간 안 열지 않음 {unseen}턴)')
    out.append('')

if events:
    sends = [e for e in app if e['type'] == 'key' and e.get('key') == 'Enter' and e.get('inInput') and not e.get('shift')
             and (e.get('target') or {}).get('testid') == 'message-input-root']
    chars = sorted(e['chars'] for e in sends if isinstance(e.get('chars'), int))
    radios = [e for e in app if e['type'] == 'click' and (e.get('target') or {}).get('role') == 'radio' and 'recommended' in (e.get('target') or {})]
    rec = sum(1 for e in radios if e['target']['recommended'])
    clip = collections.Counter(e['type'] for e in app if e['type'] in ('copy', 'paste', 'drop'))
    out += ['## 입력', '',
            f'- 메시지 보내기(입력칸 Enter) {len(sends)}회' + (f', 글자 수 중앙값 {statistics.median(chars):.0f}, p90 {chars[min(len(chars) - 1, int(len(chars) * 0.9))]}' if chars else ''),
            f'- 질문 선택지 클릭 {len(radios)}회 중 권장안 {rec}회' + (f'({rec / len(radios):.0%})' if radios else ''),
            '- 복사·붙여넣기·끌어 놓기: ' + (', '.join(f'{k} {n}' for k, n in sorted(clip.items())) or '없음'), '']

    lt = collections.defaultdict(list)
    for e in app:
        if e['type'] == 'longtask':
            lt[norm(e.get('path'))].append(e.get('ms', 0))
    out += ['## 성능(200ms 넘는 긴 작업)', '']
    out += [f'- `{p}` {len(v)}회, 최대 {max(v)}ms, 합 {sum(v) / 1000:.1f}초' for p, v in sorted(lt.items(), key=lambda kv: -sum(kv[1]))[:10]] or ['- 없음']
    out.append('')

    # 턴: 시작 30초 안에 그 워크스페이스에서 메시지를 보냈으면 사용자 턴, 아니면 자동(루틴·핑·재개·하위 보고).
    send_by_w = collections.defaultdict(list)
    for e in sends:
        m = re.search(r'/workspace/([^/?#]+)', e.get('path') or '')
        if m:
            send_by_w[m.group(1)].append(e['t'])
    starts = {}
    durations, kinds, fails = [], collections.Counter(), collections.Counter()
    for e in daemon:
        if e['type'] == 'agent.turn.start':
            starts[(e.get('agentId'), e.get('turnId'))] = e['t']
            if not e.get('parentAgentId') and not e.get('background'):
                ts = send_by_w.get(e.get('workspaceId'), [])
                j = bisect.bisect_right(ts, e['t'])
                kinds['사용자' if j and e['t'] - ts[j - 1] <= 30_000 else '자동'] += 1
            else:
                kinds['하위·백그라운드'] += 1
        elif e['type'] == 'agent.turn.end':
            t0 = starts.pop((e.get('agentId'), e.get('turnId')), None)
            if t0 is not None:
                durations.append((e['t'] - t0) / 60000)
            if e.get('outcome') == 'failed':
                err = e.get('error') or {}
                fails[(err.get('code') or '') + ' ' + (err.get('message') or '')[:100]] += 1
    durations.sort()
    out += ['## 턴', '',
            '- 시작: ' + (', '.join(f'{k} {n}' for k, n in sorted(kinds.items())) or '없음'),
            (f'- 소요 시간 중앙값 {statistics.median(durations):.1f}분, p90 {durations[min(len(durations) - 1, int(len(durations) * 0.9))]:.1f}분 ({len(durations)}턴)' if durations else '- 소요 시간: 측정할 턴 없음')]
    out += [f'- 실패 {n}회: {k.strip()}' for k, n in sorted(fails.items(), key=lambda kv: (-kv[1], kv[0]))[:10]]
    out.append('')

# 플러그인 도구 활용. 힌트 이름은 훅 tool-hints(agent/hooks/src/prompt.rs HINTS 와 프로필 hooks.hints)의 이름과 같다.
# 프로필에만 있는 화면·도구는 profile.json 의 scripts.usageTools·usageFeatures 로 더한다(이름이 같으면 바꾼다).
PLUGIN_TOOLS = {
    '메모장': ['notes_list', 'notes_search', 'notes_read', 'notes_write', 'notes_move', 'notes_delete'],
    '작업 보드': ['board_list', 'board_add', 'board_update', 'board_start'],
    'Paseo 사용 리뷰': ['usage_review_list', 'usage_review_decide', 'usage_review_comment'],
    '리뷰 결정·코멘트': ['usage_review_decide', 'usage_review_comment'],
    '시크릿': ['secrets_list', 'secrets_run', 'secrets_save'],
    '시안 고르기(HTML 2~6개를 나란히)': ['design_pick'],
    '선택지로 담기 어려운 입력(폼)': ['ask_form'],
    '루틴': ['routine_runs', 'list_schedules', 'run_schedule_once'],
    '자동 작업': ['automations_list'],
    '나중에 이어 하기': ['session_schedule_resume'],
    '세션 보관': ['session_archive'],
    **CONFIG.get('usageTools', {}),
}
# 플러그인을 개발하는 세션의 기록 폴더 이름. 데이터 파일을 직접 다루는 것이 정상이라 뺀다.
DEV = re.compile(CONFIG.get('usageDevSessions') or r'-agent-core($|-)|^-Users-[^-]+--claude')
DATA_FILES = ['board.json', '.paseo-notes', 'comments.jsonl', 'ledger']
PROJ = os.path.expanduser('~/.claude/projects')
calls, direct = collections.Counter(), collections.Counter()
start_ts = time.mktime(time.strptime(START, '%Y-%m-%d'))
for f in sorted(glob.glob(os.path.join(PROJ, '*', '*.jsonl'))):
    if os.path.getmtime(f) < start_ts:
        continue
    dev = DEV.search(os.path.basename(os.path.dirname(f)))
    with open(f, encoding='utf-8', errors='ignore') as fh:
        for line in fh:
            if '"tool_use"' not in line:
                continue
            try:
                o = json.loads(line)
            except ValueError:
                continue
            if not START <= local_day(o.get('timestamp') or '') < END:
                continue
            for b in (o.get('message') or {}).get('content') or []:
                if not isinstance(b, dict) or b.get('type') != 'tool_use':
                    continue
                n = b.get('name', '')
                if n.startswith('mcp__paseo__'):
                    calls[n[len('mcp__paseo__'):]] += 1
                elif n in ('Bash', 'Edit', 'Write') and not dev:
                    s_in = json.dumps(b.get('input'), ensure_ascii=False)
                    for k in DATA_FILES:
                        if k in s_in:
                            direct[(n, k)] += 1
hints = collections.Counter()
hint_path = os.path.expanduser('~/.claude/state/tool-hints.jsonl')
if os.path.exists(hint_path):
    with open(hint_path, encoding='utf-8') as fh:
        for line in fh:
            try:
                h = json.loads(line)
            except ValueError:
                continue
            if START <= local_day(h.get('ts') or '') < END:
                hints.update(h.get('hints') or [])
out += ['## 플러그인 도구 활용', '', '| 화면 | 힌트 | 도구별 호출 |', '| --- | --- | --- |']
for what, tools in PLUGIN_TOOLS.items():
    out.append(f'| {what} | {hints[what]} | ' + ', '.join(f'{t} {calls[t]}' for t in tools) + ' |')
out += ['', '- 데이터 파일 직접 접근(플러그인 개발 세션 제외, 루틴 세션 포함): '
        + (', '.join(f'{n} {k} {c}' for (n, k), c in sorted(direct.items(), key=lambda kv: (-kv[1], kv[0]))) or '없음'), '']

# 플러그인 기능 사용: 사용자(화면 진입·클릭·키·⌘K)와 에이전트(도구 호출)가 기능을 쓴 횟수.
# 신호: surface 「플러그인/화면 id」(진입·활동·그 화면 안 클릭), panel 「플러그인/패널 id」(탭 클릭·닫기·새 탭 메뉴·그 패널 안 클릭),
# testid 접두, label 정규식(testid 없는 버튼), pick ⌘K 명령 이름, send_key 입력칸 밖 ⌘/Ctrl+Enter,
# use 플러그인이 알린 「플러그인/기능」(plugin.use 이벤트. 끝이 * 면 접두), tools 에이전트 도구.
# 「-shown」 으로 끝나는 use 는 플러그인이 스스로 띄운 것이라 세지 않는다.
FEATURES = [
    ('dispatch-board', '작업 보드', {'surface': 'dispatch-board/work', 'pick': ['작업 보드 열기'], 'use': ['dispatch-board/slash-todo']}, ['board_list', 'board_add', 'board_update', 'board_start']),
    ('dispatch-board', '작업 사이드바', {'testid': ['plugin-sidebar-view'], 'pick': ['작업 사이드바 켜기/끄기']}, []),
    ('dispatch-board', '카드 메뉴(입력칸 pill)', {'testid': ['plugin-composer-pill-dispatch-board-card-menu']}, []),
    ('dispatch-board', '자동 이어하기', {'testid': ['plugin-composer-pill-dispatch-board-auto-resume'], 'label': r'자동 이어하기|작업 이어하기'}, ['session_schedule_resume']),
    ('dispatch-board', '채팅 하단(세션 요약·수정 승인)', {'testid': ['plugin-chat-footer-items']}, []),
    ('dispatch-board', '세션 보관·작업 완료', {'pick': ['세션 보관', '작업 완료하기'], 'use': ['dispatch-board/finish-open']}, ['session_archive']),
    ('dispatch-board', '루틴 보드', {'surface': 'dispatch-board/routines'}, ['routine_runs']),
    ('dispatch-board', '자동 작업', {'surface': 'dispatch-board/automations'}, ['automations_list']),
    ('dispatch-board', '프로젝트', {'surface': 'dispatch-board/projects', 'pick': ['프로젝트 관리 열기']}, []),
    ('dispatch-board', 'Paseo 사용 리뷰', {'surface': 'dispatch-board/usage-review'}, ['usage_review_list', 'usage_review_decide', 'usage_review_comment']),
    ('dispatch-board', '브라우저 바로가기', {'panel': 'dispatch-board/browser', 'label': r'^브라우저 열기$', 'pick': ['브라우저 열기'], 'use': ['dispatch-board/slash-browser']}, []),
    ('dispatch-board', 'PR 헤더 팝오버', {'use': ['dispatch-board/pr-*']}, []),
    ('dispatch-board', '화면 비교(ui-diff)', {'panel': 'dispatch-board/ui-diff'}, []),
    ('dispatch-board', '상위 세션 패널', {'panel': 'dispatch-board/parent-chat', 'label': r'상위 세션 대화'}, []),
    ('dispatch-board', '시안 고르기', {'use': ['dispatch-board/ask-design']}, ['design_pick']),
    ('dispatch-board', '폼 입력', {'use': ['dispatch-board/ask-form']}, ['ask_form']),
    ('dispatch-board', '컴포넌트 플레이그라운드', {}, ['component_playground']),
    ('dispatch-board', '내 차례', {'surface': 'dispatch-board/desk', 'use': ['dispatch-board/desk-*']}, []),
    ('dispatch-board', '부탁 목록', {'use': ['dispatch-board/asks-*']}, ['asks_list']),
    ('dispatch-board', '답할 판·답 못 한 질문', {'use': ['dispatch-board/ask-send*', 'dispatch-board/ask-skip', 'dispatch-board/ask-collapse',
                                               'dispatch-board/ask-expand', 'dispatch-board/left-open', 'dispatch-board/question-keys']}, []),
    ('dispatch-board', '다음 차례', {'use': ['dispatch-board/next-turn']}, []),
    ('dispatch-board', '지나온 일', {'use': ['dispatch-board/story-open']}, []),
    ('dispatch-board', '채팅 HTML 카드', {'use': ['dispatch-board/html-page']}, []),
    ('dispatch-board', '이미지 넘겨 보기', {'use': ['dispatch-board/image-nav']}, []),
    ('dispatch-board', '대화 인용', {'use': ['dispatch-board/quote-*']}, []),
    ('dispatch-board', '앱 서버', {'use': ['dispatch-board/app-server*']}, []),
    ('ab-browser', '브라우저(ab) 탭', {'panel': 'ab-browser/browser', 'use': ['ab-browser/*']}, ['browser', 'page_looks']),
    ('notes', '메모장', {'surface': 'notes/notes'}, ['notes_list', 'notes_search', 'notes_read', 'notes_write', 'notes_move', 'notes_delete']),
    ('secret-manager', '시크릿', {'surface': 'secret-manager/secrets'}, ['secrets_list', 'secrets_run', 'secrets_save']),
    ('file-preview', '미리보기(상대경로) 패널', {'use': ['file-preview/preview']}, []),
    ('usage-log', '사용 통계', {'surface': 'usage-log/stats'}, []),
    ('composer-send', '어디서나 전송', {'send_key': True}, []),
    ('claude-usage-labels', '사용량 창', {'testid': ['usage-modal', 'usage-options-menu']}, []),
] + CONFIG.get('usageFeatures', [])
# 사용 횟수로 판단하지 않는 기능(사용자 조작 없이 도는 배경 기능이거나 기록에 신호가 없음).
UNMEASURED = ('session-keeper(캐시 유지 핑), usage-log 수집, '
              'dispatch-board 의 워크스페이스 줄 배지·제목 한국어화·카드 메시지와 질문 답변 타임라인')
SURFACE = re.compile(r'/plugin/([^/?#]+)/surface/([^/?#]+)')


def use_in(used, names):
    return any(used == n or (n.endswith('*') and used.startswith(n[:-1])) for n in names)


def panel_of(testid):
    """플러그인 패널 탭·닫기·새 탭 메뉴 testid 를 「플러그인/패널」로. 아니면 None."""
    m = re.match(r'^workspace-new-tab-menu-plugin:([^:]+):(.+)$', testid)
    if m:
        return f'{m.group(1)}/{m.group(2)}'
    m = re.match(r'^workspace-tab-(?:modified-)?(plugin_.+)$', testid)
    raw = m.group(1) if m else None
    m = re.match(r'^workspace-plugin-close-(.+)$', testid)
    if m:
        try:
            raw = base64.urlsafe_b64decode(m.group(1) + '=' * (-len(m.group(1)) % 4)).decode()
        except ValueError:
            return None
    if not raw:
        return None
    kind = tab_kind(re.sub(r'^plugin_key_', 'plugin_', raw))
    return kind if '/' in kind else None


use = collections.defaultdict(lambda: [0, 0, 0])  # 기능별 진입, 활동(30초 수), 클릭·키
seen_surfaces, seen_panels, seen_uses = collections.Counter(), collections.Counter(), collections.Counter()
for e in app:
    s = SURFACE.search(e.get('path') or '')
    surface = f'{s.group(1)}/{s.group(2)}' if s else None
    tg = e.get('target') or {}
    testid, label = tg.get('testid') or '', tg.get('label') or ''
    panel = (panel_of(testid) or (tg.get('tab') if '/' in (tg.get('tab') or '') else None)) if e['type'] == 'click' else None
    used = f"{e.get('plugin')}/{e.get('feature')}" if e['type'] == 'plugin.use' else None
    if surface and e['type'] in ('route', 'session.start'):
        seen_surfaces[surface] += 1
    if panel:
        seen_panels[panel] += 1
    if used:
        seen_uses[used] += 1
    pick = (e.get('pick') or {}).get('label') if e['type'] == 'key' else None
    send = (e['type'] == 'key' and e.get('key') == 'Enter' and (e.get('meta') or e.get('ctrl'))
            and not e.get('inInput') and not e.get('shift'))
    for _, name, sig, _ in FEATURES:
        u = use[name]
        if surface and sig.get('surface') == surface:
            if e['type'] in ('route', 'session.start'):
                u[0] += 1
            elif e['type'] == 'activity':
                u[1] += 1
            elif e['type'] == 'click':
                u[2] += 1
                continue
        if e['type'] == 'click' and (
                (panel and panel == sig.get('panel'))
                or any(testid.startswith(p) for p in sig.get('testid', []))
                or (not testid and sig.get('label') and re.search(sig['label'], label))):
            u[2] += 1
        elif (pick and pick in sig.get('pick', [])) or (send and sig.get('send_key')) or (used and not used.endswith('-shown') and use_in(used, sig.get('use', []))):
            u[2] += 1
out += ['## 플러그인 기능 사용', '',
        '합 = 진입 + 클릭·키 + 에이전트 호출(활동 분은 빼고). 에이전트 호출은 모든 세션(플러그인 개발 세션 포함)의 도구 호출 수다.', '',
        '| 플러그인 | 기능 | 진입 | 활동(분) | 클릭·키 | 에이전트 호출 | 합 |', '| --- | --- | --- | --- | --- | --- | --- |']
for plugin, name, sig, tools in FEATURES:
    n, a, c = use[name]
    agent = sum(calls[t] for t in tools)
    out.append(f'| {plugin} | {name} | {n} | {a * 0.5:.1f} | {c} | {agent} | {n + c + agent} |')
known_surfaces = {sig['surface'] for _, _, sig, _ in FEATURES if 'surface' in sig}
known_panels = {sig['panel'] for _, _, sig, _ in FEATURES if 'panel' in sig}
known_uses = {u for _, _, sig, _ in FEATURES for u in sig.get('use', [])}
installed = sorted(os.path.basename(os.path.dirname(p)) for p in glob.glob(os.path.expanduser('~/.local/share/agent-core/paseo/*/paseo-plugin.json')))
listed = {p for p, *_ in FEATURES} | {p for p in installed if p in UNMEASURED}
extra = ([f'화면 {k} {v}' for k, v in sorted(seen_surfaces.items()) if k not in known_surfaces]
         + [f'패널 {k} {v}' for k, v in sorted(seen_panels.items()) if k not in known_panels]
         + [f'기능 사용 {k} {v}' for k, v in sorted(seen_uses.items()) if not use_in(k, known_uses)]
         + [f'플러그인 {p}' for p in installed if p not in listed])
out += ['', f'- 측정하지 않음: {UNMEASURED}',
        '- 목록에 없는 플러그인 신호(집계 스크립트 FEATURES 에 넣을 것): ' + (', '.join(extra) or '없음'), '']

os.makedirs(OUT, exist_ok=True)
with open(os.path.join(OUT, 'paseo-usage.md'), 'w', encoding='utf-8') as fh:
    fh.write('\n'.join(out) + '\n')
print(os.path.join(OUT, 'paseo-usage.md'))
