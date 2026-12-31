"""sync.sh 가 JSON 을 읽고 쓸 때 부른다. ID 는 opus sonnet haiku fable 순서로 받는다.

  models.py core <config.json>                 agent-core 레포 경로
  models.py init < claude 의 stream-json       시작 정보에 적힌 모델 ID
  models.py change <상태 파일> <ID>...         적힌 모델과 다르면 「옛것 → 새것」, 같으면 아무것도 내지 않는다
  models.py state <시각> <ID>...               상태 파일에 쓸 내용
  models.py label <ID> < paseo 의 모델 목록    그 모델의 이름
  models.py paseo <config.json> <ID> <이름>    최신 Opus 로 바꾼 프로필과 표시 모델 한 줄씩, 바꿀 것이 없으면 아무것도 내지 않는다
"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import host  # noqa: E402,F401

FAMILIES = ("opus", "sonnet", "haiku", "fable")


def load(path):
    with open(path, encoding="utf-8") as file:
        return json.load(file)


def compact(value, **options):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), **options)


def core(config):
    print(load(config).get("core"))


def init():
    for line in sys.stdin:
        event = json.loads(line) if line.strip() else {}
        if event.get("type") == "system" and event.get("subtype") == "init":
            print(event.get("model"))
            sys.stdin.read()  # 먼저 닫으면 claude 가 쓰다가 실패한다


def change(state, *ids):
    try:
        old = load(state).get("models")
    except (OSError, ValueError):
        old = None
    new = dict(zip(FAMILIES, ids))
    if old != new:
        print(f"{compact(old, sort_keys=True)} → {compact(new)}")


def state(at, *ids):
    print(json.dumps({"models": dict(zip(FAMILIES, ids)), "changedAt": at}, ensure_ascii=False, indent=2))


def label(model):
    for item in json.load(sys.stdin):
        if item.get("id") == model:
            print(item.get("model"))


def paseo(path, model, name):
    config = load(path)
    old = (config.get("daemon") or {}).get("agentProfiles") or []
    profiles = []
    for profile in old:
        if profile.get("provider") == "claude" and re.search("^claude-opus-", profile.get("model") or "") and profile["model"] != model:
            # 프로필 이름은 옛 모델 이름 그대로일 때만 바꾼다(사용자가 붙인 이름은 둔다).
            profile = {**profile, "model": model, "name": name if re.search("^Opus [0-9.]+$", profile["name"]) else profile["name"]}
        profiles.append(profile)
    claude = ((config.get("agents") or {}).get("providers") or {}).get("claude") or {}
    before = claude.get("shownModels") or []
    shown = sorted({model if re.search("^claude-opus-", item) else item for item in before})
    if profiles != old or shown != sorted(set(before)):
        print(compact(profiles))
        print(compact(shown))


{"core": core, "init": init, "change": change, "state": state, "label": label, "paseo": paseo}[sys.argv[1]](*sys.argv[2:])
