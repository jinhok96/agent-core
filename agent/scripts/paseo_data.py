#!/usr/bin/env python3
"""Paseo 플러그인 데이터의 자리. 플러그인의 dataPath 와 같은 규칙으로 찾는다.

python3 ~/.claude/scripts/paseo_data.py <플러그인 id>/<이름>    예: dispatch-board/notify-inbox
프로필·기기 설정의 paseo.data 가 정한 자리(설치 때 config.json 의 paseoData 로 들어온다)이고, 없으면 <PASEO_HOME>/plugin-data/<이름> 이다.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import host  # noqa: E402,F401


def config():
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json"), encoding="utf-8") as f:
            return json.load(f)
    except OSError:
        return {}


def data_path(name):
    home = os.environ.get("PASEO_HOME") or "~/.paseo"
    return os.path.expanduser(config().get("paseoData", {}).get(name) or f"{home}/plugin-data/{name}").replace(os.sep, "/")


if __name__ == "__main__":
    print(data_path(sys.argv[1]))
