#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# As dev/smoke.sh, for what the patches for the older GNOME versions stand in
# for (lib/compat.js): the same has to happen on each.
#
#   dev/smoke-parity.sh
#
# The lock needs KELP_FAKES=1, see dev/smoke.sh.
set -euo pipefail

export KELP_TEST_NAME="${KELP_TEST_NAME:-kelp-smoke-parity}"
# shellcheck source=dev/smoke-lib.sh
source "$(dirname "$0")/smoke-lib.sh"

headless start 1920x1080 > /dev/null
MAJOR="$(gnome-shell --version | grep -o '[0-9]\+' | head -1)"
check "the extension is active" "Main.extensionManager.lookup('$UUID').state === 1 && kelp._userOn"
check "the session start is over" "!Main.layoutManager._startingUp && !kelp.tweaks._startupBackdrop"

win() { echo "[...kelp.tiling.tiles.keys()].find(w => w.get_gtk_application_id() === 'dev.kelpshell.$1')"; }

# ---- windows

headless run gjs "$REPO/dev/fakes/window.js" First "$ROOT/first.log"
check "a window is tiled" "$(win First)"
sleep 0.5
# The size of its tile is the first the window is told, so it is drawn once.
# GNOME 47 and before need a native module for that (native/configure-47.c).
if (( MAJOR >= 48 )) || [[ -e "$REPO/$UUID/native/$MAJOR/libkelp-configure.so" ]]; then
    if [[ "$(sort -u "$ROOT/first.log" | wc -l)" == 1 ]]; then
        echo "ok   and was drawn at the size of its tile only"
    else
        echo "FAIL and was drawn at the size of its tile only: $(tr '\n' ' ' < "$ROOT/first.log")"
        FAILED=1
    fi
fi
headless run gjs "$REPO/dev/fakes/window.js" Least "$ROOT/least.log" 700x300
check "a window with a smallest size is tiled" "$(win Least)"
if (( MAJOR >= 50 )) || [[ -e "$REPO/$UUID/native/$MAJOR/libkelp-minsize.so" ]]; then
    check "and the size is known" "(([known, w, h]) => known && w >= 700 && w < 800 && h >= 300 && h < 400)(
        $(win Least).get_min_size())"
fi
headless run gjs "$REPO/dev/fakes/window.js" Most "$ROOT/most.log" maximized
check "a window that asks to be maximized has a column of the full width" "(() => {
    const win = $(win Most);
    return win.get_maximize_flags() === 0 && !win.is_maximized() && kelp.tiling.tiles.get(win).column.proportion === 1 &&
        win.get_frame_rect().width > 1500;
})()"
# Mutter does not always give it to a window that opens right after another.
check "and the tiles know which window has the focus" "global.display.focus_window &&
    kelp.tiling.focusTile?.win === global.display.focus_window"
# A window that still opens keeps the width it opens with (Tiling._onMaximized).
check "the windows have opened" "[...kelp.tiling.tiles.values()].every(t => !t.opening)"
js "$(win First).maximize(imports.gi.Meta.MaximizeFlags.BOTH)"
check "maximizing one does the same" "$(win First).get_maximize_flags() === 0 &&
    kelp.tiling.tiles.get($(win First)).column.proportion === 1"

# ---- monitors, media, brightness

check "the monitor has its name" "(([l]) => l.get_number() === 0 && l.get_monitors()[0].get_connector() === 'Meta-0')(
    global.backend.get_monitor_manager().get_logical_monitors())"
headless run gjs "$REPO/dev/fakes/session.js"
check "a media player is known, and what it plays" "(([p]) => p?.canPlay && p.trackTitle === 'A song' &&
    p.trackArtists[0] === 'A singer')(kelp.sidebar._media._source.players)"
if (( MAJOR <= 48 )); then
    js "globalThis.__shell = null; import('file://$ROOT/data/gnome-shell/extensions/$UUID/lib/compat.js').then(m => (globalThis.__shell = m.shell))"
    check "the brightness is read" "__shell?.brightnessManager.globalScale?.value === 0.4"
    js "__shell.brightnessManager.globalScale.value = 0.7"
    sleep 0.3
    check "and set" "$(headless exec gdbus call --session -d org.gnome.SettingsDaemon.Power \
        -o /org/gnome/SettingsDaemon/Power -m org.freedesktop.DBus.Properties.Get \
        org.gnome.SettingsDaemon.Power.Screen Brightness | grep -c 70) === 1"
fi

# ---- popups

js "globalThis.__icon = imports.gi.Gio.Icon.new_for_string('input-tablet-symbolic');
    globalThis.__osd = Main.osdWindowManager._osdWindows[0]"
js "Main.osdWindowManager.showAll(__icon, 'Test', 0.5, 1)"
check "a popup shows" "__osd.visible && __osd._level.value === 0.5 && __osd._label.text === 'Test'"
js "Main.osdWindowManager.showOne(0, __icon, 'Again', 0.2, 1)"
check "on one monitor too" "__osd.visible && __osd._level.value === 0.2 && __osd._label.text === 'Again'"
# As the settings daemon asks for one.
headless exec gdbus call --session -d org.gnome.Shell -o /org/gnome/Shell -m org.gnome.Shell.ShowOSD \
    "{'icon': <'input-tablet-symbolic'>, 'label': <'Bus'>, 'level': <0.8>}" > /dev/null 2>&1 || true
check "and with the keys of the settings daemon" "__osd.visible && __osd._level.value === 0.8 && __osd._label.text === 'Bus'"

# ---- the pointer

js "globalThis.__mouse = (global.stage.context?.get_backend() ?? imports.gi.Clutter.get_default_backend())
    .get_default_seat().create_virtual_device(imports.gi.Clutter.InputDeviceType.POINTER_DEVICE);
    globalThis.__at = (x, y) => __mouse.notify_absolute_motion(imports.gi.GLib.get_monotonic_time(), x, y);
    globalThis.__button = down => __mouse.notify_button(imports.gi.GLib.get_monotonic_time(), 1, down ? 1 : 0)"
js "kelp.screenTools.pickColour()"
check "the colour picker comes up" "Main.modalCount > 0 && kelp.screenTools._layer"
js "__at(900, 500)"
sleep 0.5
js "__at(910, 510)"
sleep 0.5
js "__button(true); __button(false)"
check "a click takes the colour" "Main.modalCount === 0 && !kelp.screenTools._layer"
CLIPBOARD="(globalThis.__clip = null, imports.gi.St.Clipboard.get_default().get_text(
    imports.gi.St.ClipboardType.CLIPBOARD, (_c, text) => (globalThis.__clip = text)))"
js "$CLIPBOARD"
check "and it is in the clipboard" "/^#[0-9a-f]{6}\$/i.test(__clip)"

# ---- the lock screen

if [[ -n "${KELP_FAKES:-}" ]]; then
    if (( MAJOR < 51 )); then
        js "import('resource:///org/gnome/shell/gdm/util.js').then(m => (globalThis.__shell_types = m.MessageType))"
    fi
    js "Main.screenShield.lock(true)"
    check "the screen locks" "Main.sessionMode.isLocked && kelp._lockOn"
    js "Main.screenShield._dialog._showPrompt?.() ?? Main.screenShield._dialog._activatePrompt?.()"
    check "the prompt has the look of Kelpshell" "Main.screenShield._dialog._authPrompt?.has_style_class_name('kelp-lock-prompt')"
    if (( MAJOR < 51 )); then
        # Hints are left out of the queue of messages, and success empties it.
        js "globalThis.__v = Main.screenShield._dialog._authPrompt._userVerifier; __v._clearMessageQueue();
            __v._queueMessage('gdm-password', 'hint', __shell_types.HINT);
            globalThis.__hints = __v._messageQueue.length;
            __v._queueMessage('gdm-password', 'wrong', __shell_types.ERROR);
            globalThis.__wrong = __v._messageQueue.length"
        check "hints are not queued, errors are" "__hints === 0 && __wrong === 1"
        js "__v.emit('verification-complete')"
        check "success empties the queue" "__v._messageQueue.length === 0"
    fi
    js "Main.screenShield.deactivate(true)"
    check "and unlocks" "!Main.sessionMode.isLocked && kelp._userOn"
fi

# ---- off and on

js "Main.extensionManager.disableExtension('$UUID')"
check "it disables" "Main.extensionManager.lookup('$UUID').state === 2"
if (( MAJOR < 49 )); then
    check "and the patches are off" "!Main.osdWindowManager.showAll && !Main.osdWindowManager.showOne"
fi
if (( MAJOR >= 49 )); then
    js "Main.osdWindowManager.showAll(__icon, 'Off', 0.5, 1)"
else
    js "Main.osdWindowManager.show(-1, __icon, 'Off', 0.5, 1)"
fi
check "the shell's own popup works" "__osd.visible && __osd._label.text === 'Off'"
js "Main.extensionManager.enableExtension('$UUID')"
check "it enables again" "Main.extensionManager.lookup('$UUID').state === 1 && kelp.tiling.tiles.size === 3"

no_errors
exit "$FAILED"
