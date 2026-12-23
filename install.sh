#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Install or remove Kelpshell for the current user.
#
#   ./install.sh                     link the extension, build its native modules
#                                    and create a config file
#   ./install.sh --airpods-pictures  also download Apple's pictures of AirPods and
#                                    Beats for their battery card
#   ./install.sh --a2dp-only         also keep every Bluetooth headset out of the
#                                    hands-free profile: better sound in calls, but
#                                    the headset's own microphone is never used
#   ./install.sh --uninstall         remove the links (the config file is kept)
#
# The extension is linked, not copied, so edits in this repository apply the
# next time the shell loads it, and the repository has to stay where it is.
set -euo pipefail

UUID="kelpshell@aicheye"
REPO="$(cd "$(dirname "$0")" && pwd)"
TARGET="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$UUID"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/kelpshell"
WIREPLUMBER="${XDG_CONFIG_HOME:-$HOME/.config}/wireplumber/wireplumber.conf.d/51-kelpshell-no-handsfree.conf"

usage() {
    sed -n '3,15p' "$0" | sed 's/^# \{0,1\}//'
}

uninstall=no pictures=no a2dp=no
for arg in "$@"; do
    case "$arg" in
    --uninstall) uninstall=yes ;;
    --airpods-pictures) pictures=yes ;;
    --a2dp-only) a2dp=yes ;;
    -h | --help) usage; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; usage >&2; exit 2 ;;
    esac
done

if [[ "$(id -u)" == 0 && -n "${SUDO_USER:-}" ]]; then
    echo "Run this without sudo: it installs for the current user." >&2
    exit 1
fi

if [[ "$uninstall" == yes ]]; then
    gnome-extensions disable "$UUID" 2>/dev/null || true
    for link in "$TARGET" "$WIREPLUMBER"; do
        if [[ -L "$link" ]]; then
            rm "$link"
            echo "Removed $link"
        fi
    done
    echo "Config kept at $CONFIG_DIR"
    exit 0
fi

if [[ -e "$TARGET" && ! -L "$TARGET" ]]; then
    echo "$TARGET exists and is not a link. Move it away first." >&2
    exit 1
fi

if command -v gnome-shell > /dev/null; then
    major="$(gnome-shell --version | grep -o '[0-9]\+' | head -1)"
    if ! grep -q "\"shell-version\".*\"$major\"" "$REPO/$UUID/metadata.json"; then
        echo "Warning: Kelpshell does not support GNOME Shell $major, so GNOME will not load it." >&2
    fi
else
    echo "Warning: GNOME Shell is not installed." >&2
fi

mkdir -p "$(dirname "$TARGET")" "$CONFIG_DIR"
ln -sfn "$REPO/$UUID" "$TARGET"
echo "Linked $TARGET -> $REPO/$UUID"

# Only what the user changes goes in the file: a copy of every option would
# keep today's defaults for good.
if [[ ! -e "$CONFIG_DIR/config.jsonc" ]]; then
    cat > "$CONFIG_DIR/config.jsonc" <<EOF
// Kelpshell configuration. Every option, with its default, is in
// $REPO/config.example.jsonc
{
}
EOF
    echo "Created $CONFIG_DIR/config.jsonc"
fi

# Kelpshell runs without the native modules, with less smooth drawing and
# without what only they can do, see dev/build-native.sh.
if ! "$REPO/dev/build-native.sh" | sed 's/^/Built /'; then
    echo "Native modules not built. Kelpshell works without them; to add them, install gcc," \
        "pkg-config and the GLib headers and run this again." >&2
fi

if [[ "$a2dp" == yes ]]; then
    mkdir -p "$(dirname "$WIREPLUMBER")"
    ln -sfn "$REPO/extras/wireplumber/51-kelpshell-no-handsfree.conf" "$WIREPLUMBER"
    echo "Linked $WIREPLUMBER. It applies at the next login."
fi

if [[ "$pictures" == yes ]]; then
    if command -v curl > /dev/null; then
        "$REPO/dev/airpods-pictures.sh" | sed 's/^/Downloaded /' || true
    else
        echo "AirPods pictures not downloaded: curl is missing." >&2
    fi
fi

cat <<EOF

Next:
  1. Log out and back in (a Wayland session only finds new extensions at login).
  2. Disable other tiling extensions: they move the same windows.
  3. gnome-extensions enable $UUID
EOF
