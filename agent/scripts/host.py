"""운영체제마다 다른 것을 Python 스크립트에 준다. Windows 가 아니면 값은 늘 쓰던 그대로다.

import 하면 Windows 에서 표준 입출력이 UTF-8·LF 가 된다. 그대로 두면 한국어 Windows 는 cp949 로 쓰다 죽고, Git Bash 의 $(…) 에 CR 이 남는다.
"""
import json
import os
import re
import subprocess
import sys
import tempfile

WINDOWS = sys.platform == "win32"
TMP = tempfile.gettempdir().replace("\\", "/") if WINDOWS else "/tmp"
# 시험 공간에서 돈 세션의 작업 폴더와, 그 기록 폴더(~/.claude/projects/<이름>)의 이름은 이것으로 시작한다.
TMP_CWD = ("/private/tmp", tempfile.gettempdir()) if WINDOWS else ("/private/tmp",)
TMP_PROJECT = ("-private-tmp", re.sub(r"[^a-zA-Z0-9]", "-", tempfile.gettempdir())) if WINDOWS else ("-private-tmp",)
# 화면 없이 띄우는 자식이 콘솔 창을 열지 않게 한다(Popen 의 creationflags).
NO_WINDOW = subprocess.CREATE_NO_WINDOW if WINDOWS else 0

if WINDOWS:
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", newline="\n")


def slash(path):
    """셸 명령이나 안내에 적는 경로. Git Bash 는 따옴표 밖의 백슬래시를 지운다."""
    return path.replace("\\", "/") if WINDOWS else path


def sh():
    """sh 문법의 스크립트를 돌릴 셸. Windows 의 PATH 에 있는 bash 는 WSL 것일 수 있어 git 이 설치된 자리에서 찾는다."""
    if not WINDOWS:
        return "sh"
    given = os.environ.get("CLAUDE_CODE_GIT_BASH_PATH")
    if given and os.path.isfile(given):
        return given
    core = subprocess.run(["git", "--exec-path"], capture_output=True, encoding="utf-8").stdout.strip()
    return os.path.normpath(f"{core}/../../../bin/bash.exe")


def win_procs(*args):
    """Windows 의 프로세스 목록. 인자와 결과는 agent-core 의 bin/win-procs.rs 머리에 있다."""
    exe = os.path.expanduser("~/.local/share/agent-core/bin/win-procs.exe")
    return json.loads(subprocess.run([exe, *args], capture_output=True, encoding="utf-8", check=True).stdout)
