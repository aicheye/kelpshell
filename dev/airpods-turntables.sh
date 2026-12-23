#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Render the arrival of the AirPods and Beats for the AirPods card, as the
# iOS card plays it, from the AR models on Apple's and Beats' product pages:
#
#   dev/airpods-turntables.sh [NAME...]
#
# NAME is a picture name of lib/airpods.js (airpods-pro-3,
# airpods-max-2024-midnight, ...); without one, all of them. They are
# Apple's models, so neither they nor the pictures are in this repository:
# the pictures go to ~/.local/share/kelpshell/airpods/NAME-turn.png, one
# sheet of FRAMES pictures of SIZE px, COLUMNS a row, played at 60 a second
# (AirPods with a case: the closed case turns in, the lid opens, the buds
# rise; headphones and the other Beats: they turn in). The card shows the
# still picture where no sheet is: AirPods 1 and 2, and the Beats and
# colours with no model. Needs Blender from Flathub (org.blender.Blender), ImageMagick,
# unzip and ffmpeg; dev/airpods-turntable.py does the rendering.
set -euo pipefail

FRAMES=100     # also AIRPODS_TURN_FRAMES in lib/sidebar.js
COLUMNS=10     # also AIRPODS_TURN_COLUMNS
SIZE=128       # 64 logical px at a display scale of 2

DIR="${XDG_DATA_HOME:-$HOME/.local/share}/kelpshell/airpods"
WORK="${XDG_CACHE_HOME:-$HOME/.cache}/kelpshell-turntable"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
# The models of the product pages, also of earlier years: Apple keeps them
# after the page is gone (found in the Internet Archive's copies).
MEDIA="https://www.apple.com/105/media/us"
MAX="$MEDIA/airpods-max/2024/e8f376d6-82b2-40ca-8a22-5f87de755d6b/ar"
MAX_2020="$MEDIA/airpods-max/2020/996b980b-3131-44f1-af6c-fe72f9b3bfb5/quick-look"
PRO="$MEDIA/airpods-pro/2025/7acffb13-4adb-40b1-9393-8f1c99bc6c90/ar"
mkdir -p "$DIR" "$WORK/models" "$WORK/scripts"

declare -A models=(
    [airpods-pro-3]="$PRO/airpods-pro.usdz"
    [airpods-pro-1]="$MEDIA/airpods-pro/2021/8d0b339b-f0f9-4522-aaa5-e047097ea8ec/ar/airpods_pro_ios15.usdz"
    [airpods-pro-2]="$MEDIA/airpods-pro/2022/d2deeb8e-83eb-48ea-9721-f567cf0fffa8/ar/airpods_pro_with_magsafe_charging_case_ios15.usdz"
    [airpods-3]="$MEDIA/airpods-3rd-generation/2021/3c0b27aa-a5fe-4365-a9ae-83c28d10fa21/ar/airpods_magsafe_charging_ios15.usdz"
    [airpods-4]="$MEDIA/airpods-4/2024/62a51629-9227-413a-98ae-ba9e09984c00/ar/airpods-entry.usdz"
    [airpods-4-anc]="$MEDIA/airpods-4/2024/62a51629-9227-413a-98ae-ba9e09984c00/ar/airpods-mid.usdz"
    [airpods-5]="$MEDIA/airpods-5/2026/1bae77a6-82ef-46c2-875f-571e880dbfe2/ar/airpods-mid.usdz"
)
# Models that look as another does.
models[airpods-pro-2-usbc]="${models[airpods-pro-2]}"
models[airpods-5-wcc]="${models[airpods-5]}"
for color in midnight starlight blue purple orange; do
    models[airpods-max-2024-$color]="$MAX/airpods-max-$color-variant.usdz"
done
# The Lightning ones: the picture name, then the name in the model's file.
for pair in spacegray:space_gray silver:silver skyblue:sky_blue pink:pink green:green; do
    models[airpods-max-2020-${pair%%:*}]="$MAX_2020/airpods_max_${pair#*:}_ios14_rev1.usdz"
done

# Beats, from the product pages of beatsbydre.com, which have a model of
# each colour (of some, of one). The picture's colour, then the model's.
# Beats Flex has one too, but a thin cable shows as next to nothing.
BEATS="https://www.beatsbydre.com/content/dam/beats/web/product"
for pair in black:black navy:navy sandstone:sandstone brown:deepbrown; do
    models[beats-studio-pro-${pair%%:*}]="$BEATS/headphones/studiopro-wireless/global/3d/studio-pro-${pair#*:}.usdz"
done
for pair in black:matteblack pink:cloudpink blue:slateblue; do
    models[beats-solo-4-${pair%%:*}]="$BEATS/headphones/solo4-wireless/global/3d/solo4-${pair#*:}.usdz"
done
for color in black cloud pink sky; do
    models[beats-360-$color]="$BEATS/headphones/beats-360/pdp/product-carousel/$color/3d/pc-beats-360-3d.usdz"
done
for pair in black:jet-black sand:quick-sand orange:electric-orange purple:hyper-purple; do
    models[powerbeats-pro-2-${pair%%:*}]="$BEATS/earbuds/powerbeats-pro-2/pdp/product-carousel/${pair#*:}/3d/pbpro2-${pair#*:}-p02.usdz"
done
for color in black gray pink orange; do
    models[powerbeats-fit-$color]="$BEATS/earbuds/powerbeats-fit/pdp/product-carousel/$color/3d/pbfit-$color-3d.usdz"
done
models[beats-solo-buds-black]="$BEATS/earbuds/solo-buds/global/3d/solobuds_black.usdz"
models[beats-studio-buds-plus-black]="$BEATS/earbuds/studio-buds-plus/global/3d/studio-buds-plus-blackgold.usdz"

# How each is animated: "case" (the closed case turns in, the lid opens,
# the buds rise) for models that come open with their buds above the case
# and a lid of its own, "turn" (it turns in) for the rest.
kind_of() {
    case $1 in
        airpods-max-*|beats-studio-pro-*|beats-solo-4-*|beats-360-*) echo max ;;
        # Their lid is one mesh with the case.
        powerbeats-pro-2-*|powerbeats-fit-*|beats-studio-buds-plus-*) echo max ;;
        *) echo pro ;;
    esac
}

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
    # Older models have HEIC textures, which Blender cannot read: they are
    # given to it as PNGs of the same names.
    textures="$WORK/textures/$name"
    if unzip -Z1 "$model" | grep '\.heic$' > /dev/null; then
        mkdir -p "$textures"
        unzip -o -q -j -d "$textures" "$model" '*.heic'
        for heic in "$textures"/*.heic; do
            ffmpeg -v error -y -i "$heic" "${heic%.heic}.png" 2>/dev/null
        done
    fi
    # A new folder each time, so no pictures of an earlier render are left in it.
    mkdir -p "$WORK/frames"
    frames="$(mktemp -d "$WORK/frames/$name.XXXXXX")"
    kind="$(kind_of "$name")"
    flatpak run --user --filesystem="$WORK" --env=KELP_TEXTURES="$textures" org.blender.Blender -b \
        --python "$WORK/scripts/airpods-turntable.py" -- "$model" "$frames" "$SIZE" "$FRAMES" "$kind" \
        >"$WORK/$name.log" 2>&1
    montage "$frames"/*.png -tile "${COLUMNS}x" -geometry "${SIZE}x${SIZE}+0+0" \
        -background none "$DIR/$name-turn.png"
    echo "$DIR/$name-turn.png"
done
