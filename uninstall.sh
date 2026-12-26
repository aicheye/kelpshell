#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Remove Kelpshell for the current user, and put GNOME's settings back. What
# is yours stays: the config file, your pictures of AirPods, the packages, and
# the folder that a link of install.sh leads to.
set -euo pipefail

UUID="kelpshell@aicheye"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}"
STATE="${XDG_STATE_HOME:-$HOME/.local/state}/kelpshell"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/kelpshell"
KEPT="$DATA/kelpshell"

if [[ "$(id -u)" == 0 && -n "${SUDO_USER:-}" ]]; then
    echo "Run this without sudo: it uninstalls for the current user." >&2
    exit 1
fi

# Kelpshell puts GNOME's settings back a second after it is turned off, and
# then removes the files that have them. GNOME writes the name to its list a
# moment later, on a slow disk more than a second: it is taken off below.
if gnome-extensions disable "$UUID" 2>/dev/null; then
    for _ in {1..50}; do
        [[ -e "$STATE/settings.json" || -e "$STATE/keybindings.json" ||
            "$(gsettings get org.gnome.shell disabled-extensions 2>/dev/null)" != *"'$UUID'"* ]] || break
        sleep 0.1
    done
fi

# It was not running: put them back here, from the same files. Also take its
# name off GNOME's lists of extensions.
# shellcheck disable=SC2016
if gjs -c '
    const {Gio, GLib} = imports.gi;
    const [uuid, state] = ARGV;
    const source = Gio.SettingsSchemaSource.get_default();
    const open = (id, key) => {
        const schema = source.lookup(id, true);
        return schema?.has_key(key) ? new Gio.Settings({settings_schema: schema}) : null;
    };
    const read = name => {
        const path = `${state}/${name}`;
        return GLib.file_test(path, GLib.FileTest.EXISTS)
            ? JSON.parse(new TextDecoder().decode(GLib.file_get_contents(path)[1])) : null;
    };
    for (const {schema, key, value} of read("settings.json") ?? []) {
        if (value === null)
            open(schema, key)?.reset(key);
        else
            open(schema, key)?.set_value(key, GLib.Variant.parse(null, value, null, null));
    }
    for (const [schema, keys] of Object.entries(read("keybindings.json") ?? {})) {
        for (const [key, {value, user}] of Object.entries(keys)) {
            if (user)
                open(schema, key)?.set_strv(key, value);
            else
                open(schema, key)?.reset(key);
        }
    }
    for (const key of ["enabled-extensions", "disabled-extensions"]) {
        const settings = open("org.gnome.shell", key);
        const list = settings?.get_strv(key) ?? [];
        if (list.includes(uuid))
            settings.set_strv(key, list.filter(name => name !== uuid));
    }
    Gio.Settings.sync();
' "$UUID" "$STATE"; then
    rm -rf "$STATE"
else
    echo "GNOME's settings could not be put back. What they were is in $STATE" >&2
fi
rm -rf "$CACHE"

# v0.1.0-beta.2 could update by itself, with a timer.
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
        rmdir -p "$(dirname "$path")" 2>/dev/null || true
    fi
done
# This script too.
rm -f "$KEPT"/{uninstall.sh,config.example.jsonc,51-kelpshell-no-handsfree.conf}
# v0.1.0-beta.2 put a clone there.
[[ ! -e "$KEPT/release/install.sh" ]] || rm -rf "$KEPT/release"
rmdir "$KEPT" 2>/dev/null || true
echo "Kelpshell is gone. Your settings are still in $CONFIG/kelpshell"
