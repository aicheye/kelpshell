#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# As dev/smoke.sh, for what moves: a headless GNOME Shell with animations on
# and two monitors, in which a monitor goes and comes back, a program answers
# late, and the screen locks while windows are hidden.
#
#   dev/smoke-motion.sh
#
# The lock needs KELP_FAKES=1, see dev/smoke.sh.
set -euo pipefail

export KELP_TEST_NAME="${KELP_TEST_NAME:-kelp-smoke-motion}"
# shellcheck source=dev/smoke-lib.sh
source "$(dirname "$0")/smoke-lib.sh"

monitors() { headless exec gjs "$REPO/dev/fakes/monitors.js" "$@"; }

headless start 1920x1080 1600x900 > /dev/null
check "the extension is active" "Main.extensionManager.lookup('$UUID').state === 1 && kelp._userOn"
check "the session start is over" "!Main.layoutManager._startingUp && !kelp.tweaks._startupBackdrop"
# A shell without a graphics card turns them off.
js "imports.gi.St.Settings.get().uninhibit_animations()"
check "animations are on" "imports.gi.St.Settings.get().enable_animations"

# A session start waits for each opening animation it stops, also for one
# still in its delay, as the dash's is when the extension is enabled early.
js "const a = new imports.gi.Clutter.Actor({width: 1, height: 1}); Main.layoutManager.uiGroup.add_child(a);
    globalThis.__settled = false; a.easeAsync({translation_y: 9, delay: 60000, duration: 100})
        .catch(() => {}).then(() => { __settled = true; a.destroy(); });
    globalThis.__delayed = !!a.get_transition('translation-y'); kelp.tweaks._stopTransitions(a)"
check "an animation stopped in its delay is over" "__delayed && __settled"

TILES="[...kelp.tiling.tiles.values()]"
for n in 1 2 3; do
    headless run gjs "$REPO/dev/bench/anim.js" "Motion$n" static
    check "window $n is tiled" "$TILES.length === $n && $TILES.every(t => t.placed)"
done
# Every window is drawn, has the frame of its place, and nothing still moves.
# A window out of view has its frame at the edge of the work area.
REST="$TILES.every(t => t.actor.opacity === 255 && t.x.atRest && t.w.atRest && !t.opening &&
    t.win.get_frame_rect().width === t.target.width &&
    (!t._sized || Math.abs(t.w.value - t.target.width) < 1))"
check "the windows come to rest" "$REST"

# A window that moves while the shell animates it back from minimized, as one
# does whose shadow comes back with it. Smaller than the monitor: the shell
# fades one of its size.
js "globalThis.__b = kelp.tiling.focusTile.win; kelp.tiling.toggleFloat()"
js "__b.move_resize_frame(true, 200, 20, 900, 700)"
check "a window floats" "$TILES.length === 2 && __b.get_frame_rect().width === 900"
js "__b.minimize()"
check "it is minimized" "__b.minimized && !Main.wm._minimizing.size"
js "globalThis.__back = global.window_manager.connect('unminimize', (wm, actor) => {
    wm.disconnect(__back);
    const move = actor.get_transition('x');
    __b.move_frame(true, 300, 40);
    move.connect('stopped', () => (globalThis.__off =
        move.get_interval().peek_final_value() - __b.get_buffer_rect().x));
}); __b.activate(global.get_current_time())"
check "it comes back to where it is by then" "globalThis.__off === 0 && __b.get_frame_rect().x === 300"
js "kelp.tiling.toggleFloat()"
check "and to its place on the strip" "$TILES.length === 3 && kelp.tiling.focusTile.win === __b && $REST"

# A program that answers late: stopped while its window gets another width.
js "kelp.keys._actions['maximize-column'].run()"
check "a window fills the view" "kelp.tiling.focusTile.target.width > 1500 && $REST"
js "globalThis.__t = kelp.tiling.focusTile; globalThis.__pid = __t.win.get_pid(); globalThis.__w = __t.target.width"
pid="$(headless js "__pid" | grep -oE '[0-9]+')"
kill -STOP "$pid"
js "kelp.keys._actions['maximize-column'].run()"
sleep 0.6
# Not taken for a window that cannot get narrower, which moves its neighbours.
check "a program that is busy has not refused" "__t.target.width !== __w && __t.win.get_frame_rect().width === __w &&
    __t.minWidth === 0"
kill -CONT "$pid"
check "and takes it once it goes on" "$REST"
check "with no smallest width learned from the wait" "__t.minWidth === 0"

# The sidebar takes the windows along, also those of a stopped program.
kill -STOP "$pid"
js "kelp.sidebar.toggleCollapsed()"
sleep 1.5
kill -CONT "$pid"
check "the sidebar collapses, with the windows" "kelp.sidebar.collapsed && !kelp.sidebar._widening && $REST"
js "kelp.sidebar.toggleCollapsed()"
check "and comes back" "!kelp.sidebar.collapsed && !kelp.sidebar._widening && $REST"

# A monitor goes and comes back, with a window on it.
js "globalThis.__m = kelp.tiling.focusTile.win; kelp.tiling.placeOnMonitor(__m, 1)"
check "a window goes to the other monitor" "__m.get_monitor() === 1 && $REST"
monitors 0
check "the monitor goes, and its window comes over" "global.display.get_n_monitors() === 1 &&
    kelp.tiling._settling.size === 0 && $REST"
monitors 0 1
check "it comes back, and the window with it" "global.display.get_n_monitors() === 2 &&
    __m.get_monitor() === 1 && kelp.tiling._settling.size === 0 && kelp.tiling._away.size === 0 && $REST"
# Twice within the time the windows need to settle.
monitors 0
monitors 0 1
check "also when it was gone for a moment" "__m.get_monitor() === 1 && kelp.tiling._settling.size === 0 && $REST"

# What is over what (lib/layers.js), as it is at first and after each part
# that moves some of it.
js "globalThis.__over = (...actors) => actors.map(a => Main.uiGroup.get_children().indexOf(a))
    .every((at, i, all) => at >= 0 && (i === 0 || at > all[i - 1]))"
ORDER="__over(global.window_group, kelp.tiling.fade.frost, kelp.tiling.fade.actor, kelp.overview._overlay,
    kelp.sidebar._airpodsPopup.actor, kelp.sidebar.actor, Main.layoutManager.modalDialogGroup)"
js "kelp.sidebar._airpodsPopup._place()"
check "the layers are in order" "$ORDER"
js "kelp.overview.open()"
check "with the overview open too" "kelp.overview.isOpen && __over(global.window_group, kelp.overview._base,
    kelp.tiling.fade.frost, kelp.tiling.fade.actor, kelp.overview._overlay, kelp.sidebar.actor)"
js "kelp.overview.close()"
check "and once it is closed" "!kelp.overview.isOpen && !kelp.overview._base && $ORDER"

if [[ -n "${KELP_FAKES:-}" ]]; then
    # A window hidden for another reason stays so through a lock (lib/veil.js).
    js "globalThis.__h = ${TILES}[0].win; kelp.tiling.holdFlying(__h, true)"
    js "globalThis.__places = new Map($TILES.map(t => [t.win, t.win.get_frame_rect()]))"
    js "Main.screenShield.lock(true)"
    check "the screen locks" "Main.sessionMode.isLocked && kelp._lockOn && !kelp._locking"
    js "Main.screenShield.deactivate(true)"
    check "and unlocks" "!Main.sessionMode.isLocked && kelp._userOn && !kelp._lockOn && kelp.sidebar.actor.opacity === 255"
    sleep 1
    check "a hidden window stays hidden" "__h.get_compositor_private().opacity === 0"
    js "kelp.tiling.holdFlying(__h, false)"
    check "and shows once it may" "$REST"
    check "the windows kept their places" "$TILES.every(t => t.win.get_frame_rect().equal(__places.get(t.win)))"
    js "kelp.sidebar._airpodsPopup._place()"
    check "the layers are in order after a lock" "$ORDER"
    # Locked with a monitor there that is gone at the unlock.
    js "Main.screenShield.lock(true)"
    check "it locks again" "Main.sessionMode.isLocked && kelp._lockOn && !kelp._locking"
    monitors 0
    sleep 1
    js "Main.screenShield.deactivate(true)"
    check "a monitor gone while locked: its window is here" "kelp._userOn && $TILES.length === 3 &&
        __m.get_monitor() === 0 && $REST"
    monitors 0 1
    check "and goes back with it" "__m.get_monitor() === 1 && $REST"
fi
no_errors
exit "$FAILED"
