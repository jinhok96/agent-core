#!/bin/sh
# 가드를 ~/.local/bin 에 빌드하고 launchd 에 올린다(로그인할 때 자동 시작, 죽으면 다시 뜸).
set -e
cd "$(dirname "$0")"
mkdir -p "$HOME/.local/bin"
swiftc -O -o "$HOME/.local/bin/paseo-debug-guard" guard.swift
# apply 가 이 기기의 홈과 라벨을 채워 만든 정의
src=$(ls "$HOME"/.local/share/agent-core/launchd/*.paseo-debug-guard.plist)
plist="$HOME/Library/LaunchAgents/$(basename "$src")"
cp "$src" "$plist"
launchctl bootout "gui/$(id -u)" "$plist" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$plist"
echo "설치됨: 로그 ~/Library/Logs/paseo-debug-guard.log"
