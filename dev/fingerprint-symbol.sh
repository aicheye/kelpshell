#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Write Apple's touchid symbol as the fingerprint of the lock screen and the
# authentication prompt:
#
#   dev/fingerprint-symbol.sh [FONT]
#
# lib/fingerprint.js fills it in place of the ridges it draws itself. It is
# Apple's, and the SF Symbols licence allows it only in apps for Apple's
# systems, so it is not in this repository and install.sh does not run
# this: it goes to ~/.local/share/kelpshell/symbols/touchid.json, for the
# user who runs it.
#
# FONT: SFSymbolsFallback.otf, if it is at hand. Without it the SF Symbols
# installer (about 490 MB) is downloaded to a temporary folder, as
# dev/airpods-symbols.sh does. The font has no names for its glyphs:
# touchid is U+1007D2 in SF Symbols 7, found by sight.
set -euo pipefail

URL="https://devimages-cdn.apple.com/design/resources/download/SF-Symbols-7.dmg"
DIR="${XDG_DATA_HOME:-$HOME/.local/share}/kelpshell/symbols"
REPO="$(cd "$(dirname "$0")/.." && pwd)"

for tool in curl 7z gzip cpio python3; do
    command -v "$tool" > /dev/null || { echo "$tool is missing." >&2; exit 1; }
done

WORK="$(mktemp -d)"
trap 'rm -r -- "$WORK"' EXIT

FONT="${1:-}"
if [[ -z "$FONT" ]]; then
    curl -fsSL -o "$WORK/symbols.dmg" "$URL"
    7z x -y -o"$WORK" "$WORK/symbols.dmg" "SFSymbols/SF Symbols.pkg" > /dev/null
    7z x -y -o"$WORK/pkg" "$WORK/SFSymbols/SF Symbols.pkg" > /dev/null
    mkdir "$WORK/app"
    (cd "$WORK/app" && gzip -dc "$WORK/pkg/SFSymbols.pkg/Payload" |
        cpio -idm --quiet "./Applications/SF Symbols.app/Contents/Resources/Fonts/SFSymbolsFallback.otf")
    FONT="$WORK/app/Applications/SF Symbols.app/Contents/Resources/Fonts/SFSymbolsFallback.otf"
fi

python3 -m venv "$WORK/venv"
"$WORK/venv/bin/pip" -q install fonttools
mkdir -p "$DIR"
"$WORK/venv/bin/python" -I "$REPO/dev/sf-path.py" "$FONT" 7D2 "$DIR/touchid.json"
echo "Wrote $DIR/touchid.json"
