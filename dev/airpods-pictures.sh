#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Download Apple's product pictures of the AirPods and Beats that the
# AirPods card shows (lib/airpods.js, MODELS):
#
#   dev/airpods-pictures.sh
#
# They are Apple's, so they are not in this repository: they go to
# ~/.local/share/kelpshell/airpods/, from Apple's store image server. A
# picture that is there already is kept. The pictures of AirPods Max show
# them from the front and from the side; with ImageMagick the side is cut
# off. The card shows a headphones icon for a picture that is missing.
set -euo pipefail

DIR="${XDG_DATA_HOME:-$HOME/.local/share}/kelpshell/airpods"
BASE="https://store.storeimages.cdn-apple.com/1/as-images.apple.com/is"
QUERY="wid=600&hei=600&fmt=png-alpha"
mkdir -p "$DIR"

# name in DIR, name on the server, whether to cut off the side view
pictures=(
    "airpods-2 MV7N2 no"
    "airpods-3 MME73 no"
    "airpods-4 MXP63 no"
    "airpods-4-anc MXP93 no"
    "airpods-5 airpods-5-select-202609 no"
    "airpods-5-wcc airpods-5-wcc-select-202609 no"
    "airpods-pro-1 MWP22 no"
    "airpods-pro-2 MQD83 no"
    "airpods-pro-2-usbc MTJV3 no"
    "airpods-pro-3 airpods-pro-3-hero-select-202509 no"
    "airpods-max-2024-red airpods-max-finish-select-202611-red yes"
    "beats-fit-pro MK2F3 no"
)
for color in midnight starlight blue purple orange; do
    pictures+=("airpods-max-2024-$color airpods-max-select-202409-$color yes")
done
# Beats: the colours by their store part numbers.
add() {
    local name=$1; shift
    while [[ $# -gt 0 ]]; do
        pictures+=("$name-$1 $2 no")
        shift 2
    done
}
add beats-flex black MYMC2 yellow MYMD2 gray MYME2 blue MYMG2
add beats-studio-buds-plus black MQLH3 ivory MQLJ3 transparent MQLK3
add beats-studio-pro black MQTP3 navy MQTQ3 sandstone MQTR3 brown MQTT3
add powerbeats-pro-2 black MX723 sand MX733 orange MX743 purple MX753
add beats-solo-4 black MUW23 pink MUW33 blue MUW43
add beats-solo-buds black MUVW3 purple MUVX3 gray MUVY3 red MUW03
add powerbeats-fit black ME2J4 gray ME2K4 pink ME2L4 orange ME2M4
add beats-360 black MJE14 cloud MJE34 sky MJE44 pink MJE64
for color in spacegray silver skyblue pink green; do
    pictures+=("airpods-max-2020-$color airpods-max-select-$color-202011 yes")
done

for entry in "${pictures[@]}"; do
    read -r name remote cut <<< "$entry"
    out="$DIR/$name.png"
    [[ -s "$out" ]] && continue
    part="$out.part"
    if ! curl -fsSL -o "$part" "$BASE/$remote?$QUERY"; then
        echo "Could not download $name" >&2
        command rm -f "$part"
        continue
    fi
    if [[ "$cut" == yes ]] && command -v magick > /dev/null; then
        # The front view is the left two thirds.
        magick "$part" -gravity West -crop 66%x100%+0+0 +repage -trim +repage "$part"
    fi
    command mv -f "$part" "$out"
    echo "$name"
done
