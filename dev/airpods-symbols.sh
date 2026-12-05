#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Write Apple's SF Symbols of the AirPods as icons for kelpshell:
#
#   dev/airpods-symbols.sh
#
# The output list, the volume icon and the rings of the AirPods card use
# them in place of the icons in data/icons. They are Apple's, and the SF
# Symbols licence allows them only in apps for Apple's systems, so they are
# not in this repository and install.sh does not run this: they go to
# ~/.local/share/kelpshell/airpods/symbols/, for the user who runs it.
#
# It downloads the SF Symbols installer (about 490 MB) to a temporary
# folder, takes SFSymbolsFallback.otf out of it with 7z, gzip and cpio, and
# writes the glyphs as SVGs with fontTools (in a virtual environment there).
# The font has no names for its glyphs, so they are taken by code point,
# as found in SF Symbols 7 by sight.
set -euo pipefail

URL="https://devimages-cdn.apple.com/design/resources/download/SF-Symbols-7.dmg"
DIR="${XDG_DATA_HOME:-$HOME/.local/share}/kelpshell/airpods/symbols"
REPO="$(cd "$(dirname "$0")/.." && pwd)"

for tool in curl 7z gzip cpio python3; do
    command -v "$tool" > /dev/null || { echo "$tool is missing." >&2; exit 1; }
done

WORK="$(mktemp -d)"
trap 'rm -r -- "$WORK"' EXIT

curl -fsSL -o "$WORK/symbols.dmg" "$URL"
7z x -y -o"$WORK" "$WORK/symbols.dmg" "SFSymbols/SF Symbols.pkg" > /dev/null
7z x -y -o"$WORK/pkg" "$WORK/SFSymbols/SF Symbols.pkg" > /dev/null
mkdir "$WORK/app"
(cd "$WORK/app" && gzip -dc "$WORK/pkg/SFSymbols.pkg/Payload" |
    cpio -idm --quiet "./Applications/SF Symbols.app/Contents/Resources/Fonts/SFSymbolsFallback.otf")
FONT="$WORK/app/Applications/SF Symbols.app/Contents/Resources/Fonts/SFSymbolsFallback.otf"

python3 -m venv "$WORK/venv"
"$WORK/venv/bin/pip" -q install fonttools
mkdir -p "$DIR"
# name = code point after U+100000: airpods.pro, airpods.pro.left and
# .right, airpods.pro.chargingcase.wireless.fill, airpods.max.
"$WORK/venv/bin/python" -I "$REPO/dev/sf-glyphs.py" "$FONT" "$DIR" \
    kelp-airpods-symbolic=AB7 \
    kelp-airpods-left-symbolic=C8D \
    kelp-airpods-right-symbolic=C8E \
    kelp-airpods-case-symbolic=E6C \
    kelp-airpods-max-symbolic=EB9 | sed "s|^|Wrote $DIR/|; s|$|.svg|"
