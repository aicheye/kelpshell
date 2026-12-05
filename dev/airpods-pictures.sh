#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Download Apple's product pictures of the AirPods that the AirPods card
# shows (lib/airpods.js, MODELS):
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
    "airpods-pro-3 airpods-pro-3-hero-select-202509 no"
)
for color in midnight starlight blue purple orange; do
    pictures+=("airpods-max-2024-$color airpods-max-select-202409-$color yes")
done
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
