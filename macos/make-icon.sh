#!/bin/bash
# Regenera macos/AppIcon.icns a partir de macos/make-icon.swift (AppKit + iconutil, nada de rede).
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
xcrun swiftc -O macos/make-icon.swift -o "$work/make-icon"
"$work/make-icon" "$work/AppIcon.iconset"
iconutil -c icns "$work/AppIcon.iconset" -o macos/AppIcon.icns
