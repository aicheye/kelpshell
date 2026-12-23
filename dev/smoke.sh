#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Run Kelpshell in a headless GNOME Shell (dev/headless.sh) and check that it
# starts, tiles, opens every popup, takes good and bad config files, and gives
# GNOME's settings back when it is disabled:
#
#   dev/smoke.sh
#
# Needs a system bus with logind, as every desktop has. For a container see
# the "shell" job of .github/workflows/ci.yml.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
UUID="kelpshell@aicheye"
export KELP_TEST_NAME="${KELP_TEST_NAME:-kelp-smoke}"
ROOT="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/$KELP_TEST_NAME"
CONFIG="$ROOT/config/kelpshell/config.jsonc"
FAILED=0

headless() { "$REPO/dev/headless.sh" "$@"; }

# check NAME 'EXPR': EXPR has to become true in the shell within 8 s.
check() {
    local out=""
    for _ in $(seq 1 40); do
        out="$(headless js "!!($2)" 2>&1)" || true
        if [[ "$out" == "(true, 'true')" ]]; then
            echo "ok   $1"
            return
        fi
        sleep 0.2
    done
    echo "FAIL $1: $out"
    FAILED=1
}

js() {
    local out
    out="$(headless js "$1; 1" 2>&1)" || true
    if [[ "$out" != "(true,"* ]]; then
        echo "FAIL $1: $out"
        FAILED=1
    fi
}

# settings [NAME=VALUE]: every setting with its value, without those that
# dev/headless.sh sets and those the stock shell writes by itself.
settings() {
    headless exec env "$@" gsettings list-recursively | sort -u | grep -vE \
        '^org.gnome.shell (enabled-extensions|disabled-extensions|welcome-dialog-last-shown-version) |^org.gnome.desktop.interface color-scheme |^org.gnome.desktop.app-folders |^org.(gnome.nautilus|gtk)[.]'
}

trap 'headless stop' EXIT
headless start > /dev/null

ACTIVE="Main.extensionManager.lookup('$UUID').state === 1"
check "the extension is active" "$ACTIVE && kelp._userOn"
check "the session start is over" "!Main.layoutManager._startingUp && !kelp.tweaks._startupBackdrop"
check "the sidebar is shown" "kelp.sidebar.actor.mapped && kelp.sidebar.actor.opacity === 255"

TILED="[...kelp.tiling.tiles.keys()]"
for n in 1 2 3; do
    # GTK programs of one id share a process: a new id is a new window.
    headless run gjs "$REPO/dev/bench/anim.js" "Smoke$n" static
    # A window takes the focus once its first frame is shown, which can be
    # after it has its tile.
    check "window $n is tiled, with the focus" "$TILED.length === $n &&
        kelp.tiling.focusTile?.win.get_gtk_application_id() === 'dev.kelpshell.BenchSmoke$n'"
done
# By the place on the strip: a window scrolled out of view waits at the edge.
check "the windows are columns side by side" "(() => {
    const r = [...kelp.tiling.tiles.values()].sort((a, b) => a.x.value - b.x.value);
    return r.every((t, i) => i === 0 ||
        t.x.value >= r[i - 1].x.value + r[i - 1].win.get_frame_rect().width);
})()"

js "globalThis.__t = kelp.tiling.focusTile; globalThis.__p = __t.column.proportion; kelp.tiling.cycleWidth()"
check "cycle-width changes the width" "__t.column.proportion !== __p &&
    __t.win.get_frame_rect().width > 1000"
js "globalThis.__f = global.display.focus_window; kelp.tiling.focusColumn(-1)"
check "focus-left moves the focus" "global.display.focus_window !== __f"
js "kelp.tiling.toggleFloat()"
check "toggle-float takes a window off the strip" "$TILED.length === 2"
js "kelp.tiling.toggleFloat()"
check "toggle-float puts it back" "$TILED.length === 3"

for popup in launcher overview clipboard cheatsheet; do
    js "kelp.$popup.toggle()"
    check "$popup opens" "kelp.$popup.isOpen"
    js "kelp.$popup.toggle()"
    check "$popup closes" "!kelp.$popup.isOpen"
done
for menu in toggleControlCenter:_controls._center toggleToday:_today; do
    js "kelp.sidebar.${menu%:*}()"
    check "${menu%:*} opens" "kelp.sidebar.${menu#*:}.isOpen"
    js "kelp.sidebar.${menu%:*}()"
    check "and closes" "!kelp.sidebar.${menu#*:}.isOpen"
done
js "kelp.clipboard.toggle('emoji')"
check "the emoji open" "kelp.clipboard.isOpen"
js "kelp.clipboard.toggle('emoji')"
check "and close" "!kelp.clipboard.isOpen"
headless key Super_L
check "the Super key opens the launcher" "kelp.launcher.isOpen"
for query in "2+2" "5 km in miles" "time in tokyo" "calc" "!gh kelp" ":smile" "volume 40"; do
    js "kelp.launcher._entry.text = '$query'"
    sleep 0.2
done
check "the launcher searches" "kelp.launcher.isOpen"
headless key Escape
headless key Escape
check "Escape closes it" "!kelp.launcher.isOpen"

mkdir -p "$(dirname "$CONFIG")"
echo '{"sidebar": {"width": 240}, "layout": {"gap": 20}} // good' > "$CONFIG"
check "a saved config applies" "kelp.config.values.sidebar.width === 240 && kelp.sidebar.actor.width > 240"
echo '{"sidebar": {"width": 300' > "$CONFIG"
check "a broken file is reported" "kelp.config.error"
check "and the last good values stay" "kelp.config.values.sidebar.width === 240"
echo '{"sidebar": {"width": -5, "gap": "x"}, "layout": {"presetWidths": ["a", 9], "gap": null},
    "theme": {"blur": 1e9}, "windows": {"rules": [null, 3]}, "keybindings": {"files": "<Super>e"}}' > "$CONFIG"
check "bad values are reported and not used" "kelp.config.problems.length === 9 &&
    kelp.config.values.sidebar.width === 40 && kelp.config.values.layout.gap === 8"
check "and it still runs" "$ACTIVE && $TILED.length === 3"
rm "$CONFIG"
check "without a file the defaults apply" "kelp.config.values.sidebar.width === 164 && !kelp.config.problems.length"

js "Main.extensionManager.disableExtension('$UUID')"
check "it disables" "Main.extensionManager.lookup('$UUID').state === 2 && Main.panel.visible"
# The shortcuts come back a moment later, see lib/keybindings.js.
sleep 2
changed="$(diff <(settings GSETTINGS_BACKEND=memory) <(settings))" || true
if [[ -z "$changed" ]]; then
    echo "ok   GNOME's settings are back"
else
    echo "FAIL GNOME's settings are not back:"
    echo "$changed"
    FAILED=1
fi
js "Main.extensionManager.enableExtension('$UUID')"
check "it enables again, with the windows" "$ACTIVE && $TILED.length === 3"

# Errors with a line of the extension in their stack, and its own warnings,
# but for those of the config files above and of a machine with no wallpaper.
errors="$(awk '
    function flush() { if (hit) printf "%s", block; block = ""; hit = 0 }
    /CRITICAL|WARNING/ { flush(); open = 1; bad = /CRITICAL/ }
    open { block = block $0 "\n" }
    open && bad && /kelpshell@aicheye/ { hit = 1 }
    /kelpshell: / && !/config\.jsonc|kelpshell: (backdrop|reload):/ { hit = 1 }
    END { flush() }' "$ROOT/shell.log")"
if [[ -z "$errors" ]]; then
    echo "ok   no errors in the log"
else
    echo "FAIL errors in the log:"
    head -c 6000 <<< "$errors"
    FAILED=1
fi
exit "$FAILED"
