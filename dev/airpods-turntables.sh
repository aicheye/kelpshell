#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Render the arrival of the AirPods for the AirPods card, as the iOS card
# plays it, from the AR models on Apple's product pages:
#
#   dev/airpods-turntables.sh [NAME...]
#
# NAME is a picture name of lib/airpods.js (airpods-pro-3,
# airpods-max-2024-midnight, ...); without one, all of them. They are
# Apple's models, so neither they nor the pictures are in this repository:
# the pictures go to ~/.local/share/kelpshell/airpods/NAME-turn.png, one
# sheet of FRAMES pictures of SIZE px, COLUMNS a row, played at 60 a second
# (AirPods Pro: the closed case turns in, the lid opens, the buds rise;
# AirPods Max: they turn in). The card shows the still picture where no
# sheet is. Needs Blender from Flathub (org.blender.Blender) and
# ImageMagick; dev/airpods-turntable.py does the rendering.
set -euo pipefail

FRAMES=100     # also AIRPODS_TURN_FRAMES in lib/sidebar.js
COLUMNS=10     # also AIRPODS_TURN_COLUMNS
SIZE=128       # 64 logical px at a display scale of 2

DIR="${XDG_DATA_HOME:-$HOME/.local/share}/kelpshell/airpods"
WORK="${XDG_CACHE_HOME:-$HOME/.cache}/kelpshell-turntable"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
MAX="https://www.apple.com/105/media/us/airpods-max/2024/e8f376d6-82b2-40ca-8a22-5f87de755d6b/ar"
PRO="https://www.apple.com/105/media/us/airpods-pro/2025/7acffb13-4adb-40b1-9393-8f1c99bc6c90/ar"
mkdir -p "$DIR" "$WORK/models" "$WORK/scripts"

declare -A models=(
    [airpods-pro-3]="$PRO/airpods-pro.usdz"
)
for color in midnight starlight blue purple orange; do
    models[airpods-max-2024-$color]="$MAX/airpods-max-$color-variant.usdz"
done

names=("$@")
[ ${#names[@]} -gt 0 ] || names=("${!models[@]}")

# Blender runs in its sandbox: the script and the models are copied where it
# can read them.
cp -f "$REPO/dev/airpods-turntable.py" "$WORK/scripts/"
for name in "${names[@]}"; do
    url="${models[$name]:-}"
    [ -n "$url" ] || { echo "no model for $name" >&2; exit 1; }
    model="$WORK/models/$name.usdz"
    [ -s "$model" ] || curl -sfL -A "Mozilla/5.0" -o "$model" "$url"
    # A new folder each time, so no pictures of an earlier render are left in it.
    mkdir -p "$WORK/frames"
    frames="$(mktemp -d "$WORK/frames/$name.XXXXXX")"
    kind=pro
    [[ $name == airpods-max-* ]] && kind=max
    flatpak run --user --filesystem="$WORK" org.blender.Blender -b \
        --python "$WORK/scripts/airpods-turntable.py" -- "$model" "$frames" "$SIZE" "$FRAMES" "$kind" \
        >"$WORK/$name.log" 2>&1
    montage "$frames"/*.png -tile "${COLUMNS}x" -geometry "${SIZE}x${SIZE}+0+0" \
        -background none "$DIR/$name-turn.png"
    echo "$DIR/$name-turn.png"
done
