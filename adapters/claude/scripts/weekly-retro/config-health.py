#!/usr/bin/env python3
"""주간 회고용 개인 설정 점검(정적). 같은 입력이면 같은 출력을 낸다.

사용법:
  python3 ~/.claude/scripts/weekly-retro/config-health.py <출력 폴더>
  (같은 폴더의 signals.json 이 있으면 이번 주 사용 횟수를 붙인다 — signals.mjs 다음에 돌린다)

출력: <출력 폴더>/config-health.md
  1. 정의 오류: 개인 스킬·에이전트·루틴 SKILL.md 의 frontmatter 파싱 실패, name·description 누락, 에이전트 name 충돌.
     frontmatter 가 깨진 스킬은 경고 없이 모든 필드를 잃고 로드된다.
  2. 상시 로드 추정: 스킬·에이전트 목록의 name+description, 전역 CLAUDE.md, 메모리 MEMORY.md(글자 수/4, 추정).
     파일 하나가 40,000자를 넘으면 Claude Code 가 경고한다.
  3. 이번 주 미사용: 개인 스킬·에이전트·사용자 플러그인 중 이번 주 호출 0회. 누적 횟수는 ~/.claude.json 카운터(설치 후 누적).
  4. 없는 경로: 개인 지침 파일에 적힌 ~/.claude/… · /Users/… 경로 중 존재하지 않는 것(파일:줄).

설정 파일은 필요한 키만 읽는다(값에 시크릿이 있을 수 있다). 파일 본문은 출력하지 않는다.
"""
import glob
import json
import os
import re
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import host  # noqa: E402,F401

try:
    import yaml
except ImportError:
    sys.exit('PyYAML 이 필요합니다: python3 -m pip install --user pyyaml')

HOME = os.path.expanduser('~')
CL = os.path.join(HOME, '.claude')
out_dir = sys.argv[1] if len(sys.argv) > 1 else sys.exit('사용법: config-health.py <출력 폴더>')
est = lambda n: round(n / 4)
rel = lambda p: p.replace(HOME, '~')


def frontmatter(fp):
    """(dict | None, 오류 문자열 | None)"""
    text = open(fp, encoding='utf-8').read()
    m = re.match(r'---\n(.*?)\n---\n', text, re.S)
    if not m:
        return None, 'frontmatter 없음'
    try:
        fm = yaml.safe_load(m.group(1))
    except yaml.YAMLError as e:
        mark = getattr(e, 'problem_mark', None)
        where = f'{mark.line + 2}줄 ' if mark else ''
        return None, f'{where}YAML 파싱 실패 — 따옴표 없는 값 안의 `: ` 등. Claude Code 가 필드를 잃는지는 세션 스킬 목록의 설명으로 확인'
    return (fm if isinstance(fm, dict) else None), (None if isinstance(fm, dict) else 'frontmatter 가 매핑이 아님')


def load_json(fp):
    try:
        return json.load(open(fp, encoding='utf-8'))
    except (OSError, ValueError):
        return {}


signals = load_json(os.path.join(out_dir, 'signals.json'))
use = signals.get('usage', {})
used_skills = {**use.get('skill', {})}
for k, v in use.get('slash', {}).items():
    used_skills[k] = used_skills.get(k, 0) + v
used_agents = signals.get('agents', {})
claude_json = load_json(os.path.join(HOME, '.claude.json'))
skill_life = {k: v.get('usageCount', 0) for k, v in (claude_json.get('skillUsage') or {}).items()}
plugin_life = {k: v.get('usageCount', 0) for k, v in (claude_json.get('pluginUsage') or {}).items()}
enabled = {k for k, v in (load_json(os.path.join(CL, 'settings.json')).get('enabledPlugins') or {}).items() if v is True}
installed = load_json(os.path.join(CL, 'plugins/installed_plugins.json')).get('plugins', {})

problems, resident, unused, missing = [], [], [], []


def scan_defs(pattern, kind):
    """정의 파일을 읽어 (이름, 설명 글자 수) 목록을 돌려준다."""
    defs = []
    for fp in sorted(glob.glob(pattern)):
        fm, err = frontmatter(fp)
        if err:
            if kind == 'agent' and err == 'frontmatter 없음':
                continue  # 에이전트 폴더의 README 같은 문서
            problems.append(f'{rel(fp)}: {err}')
            continue
        if kind == 'agent' and 'name' not in fm:
            continue
        lack = [k for k in ('name', 'description') if not fm.get(k)]
        if lack and kind != 'skill':  # 스킬 name 은 폴더 이름으로 대신한다
            problems.append(f'{rel(fp)}: {", ".join(lack)} 없음')
        elif kind == 'skill' and not fm.get('description'):
            problems.append(f'{rel(fp)}: description 없음')
        name = str(fm.get('name') or os.path.basename(os.path.dirname(fp)))
        defs.append((name, len(name) + len(str(fm.get('description') or '')), fp))
    return defs


skills = scan_defs(os.path.join(CL, 'skills/*/SKILL.md'), 'skill')
agents = scan_defs(os.path.join(CL, 'agents/*.md'), 'agent')
scan_defs(os.path.join(CL, 'scheduled-tasks/*/SKILL.md'), 'routine')
seen = {}
for name, _, fp in agents:
    seen.setdefault(name, []).append(rel(fp))
problems += [f'에이전트 name 충돌 `{n}`: {", ".join(fps)}' for n, fps in sorted(seen.items()) if len(fps) > 1]

plugin_skills = []
for key in sorted(enabled):
    path = (installed.get(key) or [{}])[0].get('installPath')
    if not path:
        continue
    pname = key.split('@')[0]
    dirs = load_json(os.path.join(path, '.claude-plugin/plugin.json')).get('skills') or ['skills']
    dirs = [dirs] if isinstance(dirs, str) else dirs
    defs = [(f'{pname}:{n}', c, fp) for d in dirs for n, c, fp in scan_defs(os.path.join(path, d, '*/SKILL.md'), 'skill')]
    plugin_skills += defs
    hits = sum(v for k, v in used_skills.items() if k.startswith(f'{pname}:')) + sum(
        v for k, v in use.get('mcp', {}).items() if k.startswith(f'plugin_{pname}_'))
    if signals and hits == 0:
        unused.append(f'플러그인 `{key}` (스킬 {len(defs)}개, 설명 약 {est(sum(c for _, c, _ in defs))} 토큰, 누적 {plugin_life.get(key, 0)}회)')

resident.append(('개인 스킬 목록(name+description)', sum(c for _, c, _ in skills)))
resident.append(('플러그인 스킬 목록(name+description)', sum(c for _, c, _ in plugin_skills)))
resident.append(('에이전트 목록(name+description)', sum(c for _, c, _ in agents)))
always = [os.path.join(CL, 'CLAUDE.md')] + sorted(glob.glob(os.path.join(CL, 'projects/*/memory/MEMORY.md')))
for fp in always:
    resident.append((rel(fp), len(open(fp, encoding='utf-8').read())))

if signals:
    for name, c, _ in skills:
        if used_skills.get(name, 0) == 0:
            unused.append(f'스킬 `{name}` (설명 약 {est(c)} 토큰, 누적 {skill_life.get(name, 0)}회)')
    for name, c, _ in agents:
        if used_agents.get(name, 0) == 0:
            unused.append(f'에이전트 `{name}` (설명 약 {est(c)} 토큰)')

PATH_RE = re.compile(r'(~/\.claude/[^\s`\'")\]>,|]+|/Users/[^\s`\'")\]>,|]+)')
docs = [os.path.join(CL, 'CLAUDE.md'), os.path.join(CL, 'scheduled-tasks/weekly-retro/METHOD.md')] + [fp for _, _, fp in skills + agents] + sorted(
    glob.glob(os.path.join(CL, 'scheduled-tasks/*/SKILL.md')))
for fp in filter(os.path.exists, docs):
    for i, line in enumerate(open(fp, encoding='utf-8'), 1):
        for p in PATH_RE.findall(line):
            p = p.rstrip('.:;')
            if re.search(r'[<>*${}]|\.\.\.|…|YYYY|MMDD', p):
                continue  # 자리표시자(<이름>·YYYY·MMDD)·glob·변수
            if not os.path.lexists(os.path.expanduser(p)):
                missing.append(f'{rel(fp)}:{i} `{p}`')

L = ['# 개인 설정 점검', '', f'이번 주 사용 횟수: {"signals.json 기준" if signals else "signals.json 없음 — 미사용 판정 생략"}', '']
L += ['## 정의 오류', ''] + ([f'- {p}' for p in problems] or ['- 없음'])
L += ['', '## 상시 로드 추정(글자 수/4, 추정)', '', '| 항목 | 글자 | 토큰(추정) | 40,000자 초과 |', '| --- | --- | --- | --- |']
L += [f'| {n} | {c} | {est(c)} | {"예" if c > 40000 else ""} |' for n, c in resident]
L += ['', '## 이번 주 미사용(한 주만으로는 판정하지 않는다 — 지난주 보고서와 함께 본다)', ''] + ([f'- {u}' for u in unused] or [f'- {"없음" if signals else "판정 생략"}'])
L += ['', '## 지침 파일의 없는 경로', ''] + ([f'- {m}' for m in missing] or ['- 없음'])
os.makedirs(out_dir, exist_ok=True)
open(os.path.join(out_dir, 'config-health.md'), 'w', encoding='utf-8').write('\n'.join(L) + '\n')
print(f'정의 오류 {len(problems)}, 미사용 {len(unused)}, 없는 경로 {len(missing)}: {out_dir}/config-health.md')
