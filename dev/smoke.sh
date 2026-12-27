#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Run Kelpshell in a headless GNOME Shell (dev/headless.sh) and check that it
# starts, tiles, opens every popup, takes good and bad config files, and gives
# GNOME's settings back when it is disabled:
#
#   dev/smoke.sh
#
# Needs a system bus with logind, as every desktop has. For a container see
# the "smoke-test" job of .github/workflows/ci.yml. There KELP_FAKES=1 also checks
# AirPods and the lock screen, with the stand-ins of dev/fakes/system.py.
set -euo pipefail

export KELP_TEST_NAME="${KELP_TEST_NAME:-kelp-smoke}"
# shellcheck source=dev/smoke-lib.sh
source "$(dirname "$0")/smoke-lib.sh"

# settings [NAME=VALUE]: every setting with its value, without those that
# dev/headless.sh sets and those the stock shell, its calendar and
# the terminal write by themselves.
settings() {
    headless exec env "$@" gsettings list-recursively | sort -u | grep -vE \
        '^org.gnome.shell (enabled-extensions|disabled-extensions|welcome-dialog-last-shown-version) |^org.gnome.desktop.interface color-scheme |^org.gnome.desktop.notifications application-children |^org.gnome.desktop.app-folders |^org.(gnome.nautilus|gtk)[.]|^org.gnome.evolution-data-server migrated |^org.gnome.Ptyxis[. ]'
}

if [[ -n "${KELP_FAKES:-}" ]]; then
    export KELP_BLUETOOTH=1
    fake Reset > /dev/null
fi
PATH="$REPO/dev/fakes:$PATH" headless start 1920x1080 > /dev/null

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
# Mutter refuses the focus to a window that one always on top covers.
js "globalThis.__top = global.display.focus_window; __top.move_resize_frame(true, 0, 0, 1920, 1080)"
check "the floating window is on top and covers the work area" "__top.is_above() &&
    __top.get_frame_rect().width >= __top.get_work_area_current_monitor().width"
headless run gjs "$REPO/dev/bench/anim.js" io.github.bugaevc.wl-clipboard static
check "wl-copy gets the focus under it" "global.display.focus_window?.get_wm_class() === 'io.github.bugaevc.wl-clipboard'"
check "with no \"is ready\"" "!global.display.focus_window.demands_attention && Main.messageTray.getSources().length === 0"
js "global.display.focus_window.delete(global.get_current_time()); __top.activate(global.get_current_time())"
check "and gives it back" "global.display.focus_window === __top"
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
js "kelp.config.values.clipboard.forgetAfter = 60;
    for (const text of ['old', 'new']) kelp.clipboard._add({kind: 'text', key: 't:' + text, text});
    kelp.clipboard.entries.find(e => e.text === 'old').at -= 3600000; kelp.clipboard.toggle()"
check "the clipboard forgets what is too old" "kelp.clipboard.isOpen &&
    kelp.clipboard.entries.some(e => e.text === 'new') && !kelp.clipboard.entries.some(e => e.text === 'old')"
js "kelp.clipboard.toggle(); kelp.config.values.clipboard.forgetAfter = 0"
js "globalThis.__state = imports.gi.GLib.get_user_state_dir() + '/kelpshell';
    globalThis.__mode = () => imports.gi.Gio.File.new_for_path(__state)
        .query_info('unix::mode', 0, null).get_attribute_uint32('unix::mode') & 0o777"
check "other users cannot open the state folder" "__mode() === 0o700"
js "imports.gi.GLib.chmod(__state, 0o755); kelp.launcher._picks._write()"
check "also one that was open to them" "__mode() === 0o700"
js "globalThis.__menu = Main.layoutManager._bgManagers[0].backgroundActor._backgroundMenu;
    Main.layoutManager.setDummyCursorGeometry(70, 500, 0, 0); __menu.open(0)"
check "the desktop's menu opens at the pointer on the sidebar" "__menu.isOpen && __menu.actor.x === 70"
js "__menu.close(0)"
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

js "globalThis.__names = Object.keys(kelp._actions()).filter(n =>
    !['blank-screen', 'close-window', 'terminal', 'files'].includes(n)); globalThis.__errors = []"
# What one opens is closed before the next: a popup keeps the other keys off.
js "globalThis.__close = () => {
    kelp.screenTools.disable();
    for (const p of ['cheatsheet', 'clipboard', 'overview', 'launcher'])
        kelp[p].isOpen && kelp[p].toggle();
    kelp.sidebar._today?.isOpen && kelp.sidebar.toggleToday();
    kelp.sidebar._controls._center?.isOpen && kelp.sidebar.toggleControlCenter();
}"
for i in $(seq 0 "$(($(headless js "__names.length" | tr -dc 0-9) - 1))"); do
    js "try { kelp._actions()[__names[$i]].run(); } catch (e) { __errors.push(__names[$i] + ': ' + e.message); }"
    js "__close()"
done
check "every action runs" "__names.length > 50 && __errors.length === 0"

# A stand-in for tesseract, which has English and French.
mkdir -p "$ROOT/bin"
cat > "$ROOT/bin/tesseract" <<'EOF'
#!/bin/sh
if [ "$1" = --list-langs ]; then printf 'List of available languages (2):\neng\nfra\n'; exit; fi
cat > /dev/null
printf '5\t1\t1\t1\t1\t1\t10\t10\t50\t20\t96\t%s\n' "$4"
EOF
chmod +x "$ROOT/bin/tesseract"
js "const {GdkPixbuf, GLib} = imports.gi; globalThis.__path = GLib.getenv('PATH'); globalThis.__read = '';
    GLib.setenv('PATH', '$ROOT/bin:' + __path, true);
    const cutOut = () => { const p = GdkPixbuf.Pixbuf.new(0, false, 8, 100, 40); p.fill(0); return p; };
    kelp.screenTools._read({scale: 1, cutOut}, {x: 0, y: 0, width: 100, height: 40})
        .then(lines => (__read = lines[0].text), e => (__read = e.message))"
check "text is read in the languages of the session" "__read === 'eng'"
js "imports.gi.GLib.setenv('PATH', __path, true)"
check "and the windows are still there" "kelp.tiling.tiles.size === 3"
check "with nothing left open" "Main.modalCount === 0"
js "kelp.tiling.activeStrip().columns.length || global.workspace_manager.get_workspace_by_index(0).activate(0)"

js "kelp.screenTools.pickColour()"
check "the colour picker comes up" "Main.modalCount > 0 && kelp.screenTools._layer"
js "kelp.screenTools.disable()"
check "and goes when it is cut short" "Main.modalCount === 0 && !kelp.screenTools._busy"
js "kelp.screenTools.pickColour(); kelp.screenTools.disable()"
sleep 0.5
check "also while it takes its picture" "Main.modalCount === 0 && !kelp.screenTools._busy && !kelp.screenTools._layer"

# swipe PART FINGERS DX DY: a touchpad swipe of ten steps, to a part of Kelpshell.
swipe() {
    js "(() => {
        const {EventType, TouchpadGesturePhase: P} = imports.gi.Clutter;
        let time = global.get_current_time();
        for (const phase of [P.BEGIN, ...Array(10).fill(P.UPDATE), P.END]) {
            kelp.$1._onTouchpad({
                type: () => EventType.TOUCHPAD_SWIPE, get_gesture_phase: () => phase,
                get_touchpad_gesture_finger_count: () => $2, get_time: () => time += 10,
                get_gesture_motion_delta_unaccelerated: () => [$3, $4],
            });
        }
    })()"
}
js "kelp.tiling.focusColumn(-1); kelp.tiling.focusColumn(-1)"
sleep 0.5
js "globalThis.__f = global.display.focus_window"
swipe tiling 3 -30 0
check "a swipe sideways moves along the strip" "global.display.focus_window !== __f && !kelp.tiling._swipe"
swipe launcher 4 0 -30
check "a swipe up opens the launcher" "kelp.launcher.isOpen"
swipe launcher 4 0 30
check "a swipe down closes it" "!kelp.launcher.isOpen"

check "the monitor's brightness is read" "kelp.displays.list[0]?.value === 0.6"
js "kelp.displays.list[0].set(0.3)"
sleep 1
if grep -q "setvcp 10 30" "$ROOT/ddcutil.log"; then
    echo "ok   and set"
else
    echo "FAIL and set"
    FAILED=1
fi

if [[ -n "${KELP_FAKES:-}" ]]; then
    pods='kelp.airpods.all[0]'
    check "AirPods that are not paired are not known" "kelp.airpods.all.length === 0"
    fake Pair > /dev/null
    check "AirPods paired while the shell runs are known" "$pods?.model?.name === 'AirPods Pro 2' && !$pods.open"
    check "the adapter they are paired with looks for them" "kelp.airpods._scanning &&
        kelp.airpods._adapterPath === '/org/bluez/hci1'"
    js "$pods.connect()"
    check "they connect, with battery and ears" "$pods.open && $pods.inEar === 2 &&
        $pods.battery.left.level === 80 && $pods.battery.right.level === 70 && $pods.battery.case.charging"
    js "$pods.setMode(4)"
    check "the listening mode changes" "$pods.mode === 4 && $pods._sent.size === 0"
    if [[ "$(fake Sent)" == *0400040009000d04000000* ]]; then
        echo "ok   the AirPods were told"
    else
        echo "FAIL the AirPods were told"
        FAILED=1
    fi
    for bad in 00 04000400 040004000400ff04 0400040031000201001000 0400040006 040004002e0001 0400040099ff; do
        fake Send "$bad" > /dev/null
    done
    fake Send 0400040006000001 > /dev/null
    check "short messages do no harm" "$pods.open && $pods.inEar === 1"
    check "they give their keys" "kelp.airpods.keysOf($pods)?.irk"
    # From here, and then from a phone that keeps them (lib/handoff.js).
    phone=665544332211 here=010000000002
    fake Send "040004000e00${here}02" > /dev/null
    check "they play from here" "$pods.owner.source === 'computer' && $pods.owner.lastHere"
    fake Sent > /dev/null
    # The table of hosts has its addresses the other way round.
    fake Send 040004002e0001000202000000000102001122334455660202 > /dev/null
    check "a phone marked in use is seen" "$pods.owner.other === '11:22:33:44:55:66' && !$pods.owner.markedHere"
    if [[ "$(fake Sent)" == *0400040009000601000000* ]]; then
        echo "ok   and they are claimed"
    else
        echo "FAIL and they are claimed"
        FAILED=1
    fi
    fake Send "040004000e00${phone}02" > /dev/null
    check "a phone that keeps them has the sound held back" "$pods.owner.source === 'other' && $pods._handoff._paused &&
        kelp.airpods._held.size === 1"
    fake Send "040004000e00${here}02" > /dev/null
    check "and lets it go when they are back" "kelp.airpods._held.size === 0 && !$pods._handoff._paused"
    fake Send 0400040006000202 > /dev/null
    check "back in the case they disconnect" "!$pods.open && !$pods.connected"
    fake Case true true > /dev/null
    check "an open case is seen, with the battery" "$pods.advert?.lidOpen && $pods.advert.battery.left.level === 80 &&
        $pods.advert.battery.case.level === 55"
    sleep 1
    fake Case true false > /dev/null
    check "a bud taken out connects them" "$pods.open"

    for _ in 1 2; do
        js "Main.screenShield.lock(true)"
        check "the screen locks" "Main.sessionMode.isLocked && kelp._lockOn && !kelp._userOn"
        js "Main.screenShield.deactivate(true)"
        check "and unlocks, with the windows" "!Main.sessionMode.isLocked && kelp._userOn && !kelp._lockOn &&
            kelp.tiling.tiles.size === 3 && kelp.sidebar.actor.mapped && Main.modalCount === 0"
    done
fi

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
echo "{\"dropdown\": {\"command\": \"gjs $REPO/dev/bench/anim.js Drop static\"}}" > "$CONFIG"
check "a drop-down command applies" "kelp.config.values.dropdown.command.startsWith('gjs') && !kelp.config.problems.length"
js "globalThis.__d = kelp.tiling.dropdown; __d.toggle()"
check "the drop-down is on top while it is down" "__d.win?.has_focus() && __d.win.is_above()"
js "__d.toggle()"
check "and not while it is hidden" "__d.win.minimized && !__d.win.is_above()"
js "__d.win.delete(global.get_current_time())"
check "and closes" "!__d.win"
rm "$CONFIG"
check "without a file the defaults apply" "kelp.config.values.sidebar.width === 164 && !kelp.config.problems.length"

js "Main.extensionManager.disableExtension('$UUID')"
check "it disables" "Main.extensionManager.lookup('$UUID').state === 2 && Main.panel.visible"
# The shortcuts come back a moment later, see lib/keybindings.js.
sleep 2
# An empty config folder gives the defaults of this machine: those of GNOME, with
# the ones its distribution sets in /etc/dconf.
changed="$(diff <(settings XDG_CONFIG_HOME=/nonexistent) <(settings))" || true
if [[ -z "$changed" ]]; then
    echo "ok   GNOME's settings are back"
else
    echo "FAIL GNOME's settings are not back:"
    echo "$changed"
    FAILED=1
fi
js "Main.extensionManager.enableExtension('$UUID')"
check "it enables again, with the windows" "$ACTIVE && $TILED.length === 3"

no_errors
exit "$FAILED"
