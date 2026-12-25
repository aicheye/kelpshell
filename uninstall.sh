#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Remove Kelpshell for the current user. The config file is kept, and so is
# the folder that a link of install.sh leads to.
set -euo pipefail

UUID="kelpshell@aicheye"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}"
KEPT="$DATA/kelpshell"

if [[ "$(id -u)" == 0 && -n "${SUDO_USER:-}" ]]; then
    echo "Run this without sudo: it uninstalls for the current user." >&2
    exit 1
fi

gnome-extensions disable "$UUID" 2>/dev/null || true

# v0.1.1 could update by itself, with a timer.
if [[ -e "$CONFIG/systemd/user/kelpshell-update.timer" ]]; then
    systemctl --user disable --now kelpshell-update.timer 2>/dev/null || true
    rm -f "$CONFIG"/systemd/user/kelpshell-update.{timer,service}
    systemctl --user daemon-reload || true
fi

# Only what install.sh made: a link, or a copy with the file .release.
for path in "$DATA/gnome-shell/extensions/$UUID" \
    "$CONFIG/wireplumber/wireplumber.conf.d/51-kelpshell-no-handsfree.conf"; do
    if [[ -L "$path" || -e "$path/.release" ]]; then
        rm -rf "$path"
        echo "Removed $path"
    fi
done
# This script too. The pictures of AirPods there are the user's own.
rm -f "$KEPT"/{uninstall.sh,config.example.jsonc,51-kelpshell-no-handsfree.conf}
# v0.1.1 put a clone there.
[[ ! -e "$KEPT/release/install.sh" ]] || rm -rf "$KEPT/release"
rmdir "$KEPT" 2>/dev/null || true
echo "Your settings are still in $CONFIG/kelpshell"
