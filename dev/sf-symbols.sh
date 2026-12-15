#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Write Apple's SF Symbols of the AirPods and of Personal Hotspot as icons
# for kelpshell:
#
#   dev/sf-symbols.sh
#
# The output list, the volume icon and the rings of the AirPods card use
# the AirPods ones in place of the icons in data/icons; a Wi-Fi network
# that is a phone's hotspot uses personalhotspot (lib/hotspot.js). They are
# Apple's, and the SF Symbols licence allows them only in apps for Apple's
# systems, so they are not in this repository and install.sh does not run
# this: they go to ~/.local/share/kelpshell/airpods/symbols/ and
# ~/.local/share/icons/hicolor/scalable/status/, for the user who runs it.
#
# It downloads the SF Symbols installer (about 490 MB) to a temporary
# folder, takes SFSymbolsFallback.otf out of it with 7z, gzip and cpio, and
# writes the glyphs as SVGs with fontTools (in a virtual environment there).
# The font has no names for its glyphs, so they are taken by code point,
# as found in SF Symbols 27 by sight.
set -euo pipefail

URL="https://devimages-cdn.apple.com/design/resources/download/SF-Symbols-27.dmg"
DIR="${XDG_DATA_HOME:-$HOME/.local/share}/kelpshell/airpods/symbols"
ICONS="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/scalable/status"
REPO="$(cd "$(dirname "$0")/.." && pwd)"

for tool in curl 7z gzip cpio python3; do
    command -v "$tool" > /dev/null || { echo "$tool is missing." >&2; exit 1; }
done

WORK="$(mktemp -d)"
trap 'rm -r -- "$WORK"' EXIT

curl -fsSL -A 'Mozilla/5.0' -o "$WORK/symbols.dmg" "$URL"
7z x -y -o"$WORK" "$WORK/symbols.dmg" SFSymbols.pkg > /dev/null
7z x -y -o"$WORK/pkg" "$WORK/SFSymbols.pkg" > /dev/null
mkdir "$WORK/app"
(cd "$WORK/app" && gzip -dc "$WORK/pkg/SFSymbolsPackage.pkg/Payload" |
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
# personalhotspot, at weight 900: its lines are then 2 px wide at 16 px,
# as in the Adwaita icons beside it in the status row (1.25 px at 400).
# The font is cut to the one glyph first, so the weight is set in a second.
"$WORK/venv/bin/pyftsubset" "$FONT" --unicodes=U+100264 --layout-features='' \
    --output-file="$WORK/hotspot.otf" 2> /dev/null
"$WORK/venv/bin/fonttools" varLib.instancer -q -o "$WORK/hotspot-900.otf" "$WORK/hotspot.otf" wght=900
mkdir -p "$ICONS"
"$WORK/venv/bin/python" -I "$REPO/dev/sf-glyphs.py" "$WORK/hotspot-900.otf" "$ICONS" \
    kelp-hotspot-symbolic=264 | sed "s|^|Wrote $ICONS/|; s|$|.svg|"
