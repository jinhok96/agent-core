#!/bin/bash
# Windows 작업 스케줄러가 부르는 paseo-debug-guard. 하는 일은 guard.py 머리에 있다. macOS 는 guard.swift 를 쓴다.
export PATH="$HOME/.local/share/agent-core/bin:$PATH" PYTHONUTF8=1  # python3 이 있다
exec python3 "$(dirname "$0")/guard.py" "$@"
