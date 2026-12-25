#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Install or remove Kelpshell for the current user.
#
#   ./install.sh              link the extension, build its native modules
#                             and create a config file
#   ./install.sh --a2dp-only  also keep every Bluetooth headset out of the
#                             hands-free profile: better sound in calls, but
#                             the headset's own microphone is never used
#   ./install.sh --auto-update
#                             run the latest release on GitHub instead of this
#                             folder, and look for a newer one every day
#   ./install.sh --uninstall  remove the links and the updates (the config
#                             file is kept)
#
# The extension is linked, not copied, so edits in this repository apply the
# next time the shell loads it, and the repository has to stay where it is.
# The releases are in a folder of their own, so --auto-update never changes
# this one. A later install without --auto-update turns the updates off.
set -euo pipefail

UUID="kelpshell@aicheye"
REPO="$(cd "$(dirname "$0")" && pwd)"
TARGET="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$UUID"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/kelpshell"
WIREPLUMBER="${XDG_CONFIG_HOME:-$HOME/.config}/wireplumber/wireplumber.conf.d/51-kelpshell-no-handsfree.conf"

URL="https://github.com/aicheye/kelpshell"
# Beside the pictures of AirPods, which are the user's own.
RELEASES="${XDG_DATA_HOME:-$HOME/.local/share}/kelpshell/release"
UNITS="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

usage() {
    sed -n '3,19p' "$0" | sed 's/^# \{0,1\}//'
}

stop_updates() {
    [[ -e "$UNITS/kelpshell-update.timer" ]] || return 0
    systemctl --user disable --now kelpshell-update.timer 2>/dev/null || true
    rm -f "$UNITS"/kelpshell-update.{timer,service}
    systemctl --user daemon-reload || true
    echo "Automatic updates are off"
}

# Put the latest release in $RELEASES and look for the next one every day.
# The timer runs this too, from $RELEASES.
auto_update() {
    local tag current major
    # GitHub sends this address on to .../releases/tag/<tag>.
    tag="$(python3 -c 'import sys, urllib.request as r
print(r.urlopen(sys.argv[1], timeout=30).url.rsplit("/", 1)[1])' "$URL/releases/latest")"
    if [[ ! "$tag" =~ ^v[0-9]+(\.[0-9]+)+$ ]]; then
        echo "No release found at $URL/releases" >&2
        exit 1
    fi

    current="$(git -C "$RELEASES" describe --tags --exact-match 2>/dev/null || true)"
    if [[ ! -d "$RELEASES/.git" ]]; then
        git -c advice.detachedHead=false clone -q --depth 1 --branch "$tag" "$URL.git" "$RELEASES"
    elif [[ "$current" != "$tag" ]]; then
        git -C "$RELEASES" fetch -q --depth 1 origin "refs/tags/$tag:refs/tags/$tag"
        git -C "$RELEASES" checkout -q --force --detach "$tag"
    fi

    mkdir -p "$UNITS"
    cat > "$UNITS/kelpshell-update.service" <<EOF
[Unit]
Description=Update Kelpshell to the latest release

[Service]
Type=oneshot
ExecStart="$RELEASES/install.sh" --auto-update
# Such as without a network.
Restart=on-failure
RestartSec=30min
EOF
    cat > "$UNITS/kelpshell-update.timer" <<EOF
[Unit]
Description=Look for a new release of Kelpshell every day

[Timer]
OnCalendar=daily
RandomizedDelaySec=1h
Persistent=true

[Install]
WantedBy=timers.target
EOF
    systemctl --user daemon-reload
    systemctl --user enable -q --now kelpshell-update.timer

    # A new version of GNOME needs the native modules built again.
    major="$(gnome-shell --version 2>/dev/null | grep -o '[0-9]\+' | head -1 || true)"
    if [[ "$current" == "$tag" && "$TARGET" -ef "$RELEASES/$UUID" && -d "$RELEASES/$UUID/native/$major" ]]; then
        echo "Kelpshell $tag is the latest release"
        exit 0
    fi
    echo "Installing Kelpshell $tag"
    [[ "$a2dp" == no ]] || exec "$RELEASES/install.sh" --a2dp-only
    exec "$RELEASES/install.sh"
}

uninstall=no a2dp=no update=no
for arg in "$@"; do
    case "$arg" in
    --uninstall) uninstall=yes ;;
    --a2dp-only) a2dp=yes ;;
    --auto-update) update=yes ;;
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
    stop_updates
    # Only what --auto-update made.
    if [[ -d "$RELEASES/.git" ]]; then
        rm -rf "$RELEASES"
        echo "Removed $RELEASES"
    fi
    echo "Config kept at $CONFIG_DIR"
    exit 0
fi

if [[ -e "$TARGET" && ! -L "$TARGET" ]]; then
    echo "$TARGET exists and is not a link. Move it away first." >&2
    exit 1
fi

if [[ "$update" == yes ]]; then
    auto_update
elif [[ ! "$REPO" -ef "$RELEASES" ]]; then
    stop_updates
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

cat <<EOF

Next:
  1. Log out and back in (a Wayland session only finds new extensions at login).
  2. Disable other tiling extensions: they move the same windows.
  3. gnome-extensions enable $UUID
EOF
