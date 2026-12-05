#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Write Apple's glyphs of the AirPods listening modes as icons for
# kelpshell:
#
#   dev/airpods-mode-icons.sh
#
# The modes in the output menu use them in place of the icons in
# data/icons. They are Apple's, so they are not in this repository: they go
# to ~/.local/share/kelpshell/airpods/symbols/, for the user who runs it.
#
# Apple's AirPods pages show Noise Cancellation, Transparency, Adaptive and
# Conversation Awareness as pictures; dev/trace-glyph.py traces them with potracer (in a virtual
# environment in a temporary folder). Off is Noise Cancellation with its
# ring faint, as macOS draws it.
set -euo pipefail

PAGE="https://www.apple.com/v/airpods-5/b/images/overview/contrast"
DIR="${XDG_DATA_HOME:-$HOME/.local/share}/kelpshell/airpods/symbols"
REPO="$(cd "$(dirname "$0")/.." && pwd)"

for tool in curl python3; do
    command -v "$tool" > /dev/null || { echo "$tool is missing." >&2; exit 1; }
done

WORK="$(mktemp -d)"
trap 'rm -r -- "$WORK"' EXIT

for picture in icon_active_noise_cancellation__c088qjvbawqe noise_icon_transparency__d1dhhpawnbe6 \
        noise_icon_adaptive__ct3673vuo3ue noise_icon_conversation__bcpzy5p2tj5e; do
    curl -fsSL -A 'Mozilla/5.0' -o "$WORK/${picture%%__*}.png" "$PAGE/${picture}_large_2x.png"
done

python3 -m venv "$WORK/venv"
"$WORK/venv/bin/pip" -q install potracer pillow numpy
mkdir -p "$DIR"
"$WORK/venv/bin/python" -I "$REPO/dev/trace-glyph.py" "$DIR" \
    kelp-airpods-off-symbolic="$WORK/icon_active_noise_cancellation.png:faint" \
    kelp-airpods-anc-symbolic="$WORK/icon_active_noise_cancellation.png" \
    kelp-airpods-transparency-symbolic="$WORK/noise_icon_transparency.png" \
    kelp-airpods-adaptive-symbolic="$WORK/noise_icon_adaptive.png" \
    kelp-airpods-conversation-symbolic="$WORK/noise_icon_conversation.png" | sed "s|^|Wrote $DIR/|; s|$|.svg|"
