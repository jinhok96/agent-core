#!/bin/sh
# 런처를 ~/Applications/Paseo (브라우저 포트).app 으로 만들고 Paseo 아이콘을 입힌다.
set -e
out="$HOME/Applications/Paseo (브라우저 포트).app"
mkdir -p "$HOME/Applications"
rm -rf "$out"
osacompile -o "$out" "$(dirname "$0")/launcher.applescript"
icon=$(defaults read /Applications/Paseo.app/Contents/Info CFBundleIconFile)
cp "/Applications/Paseo.app/Contents/Resources/${icon%.icns}.icns" "$out/Contents/Resources/applet.icns"
touch "$out"
echo "$out"
