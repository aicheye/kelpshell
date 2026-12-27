#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# As dev/smoke.sh, for what stays: the height of the workspace card while the
# workspaces change, and what is remembered about the windows through a lock.
#
#   dev/smoke-kept.sh
#
# The lock needs KELP_FAKES=1, see dev/smoke.sh.
set -euo pipefail

export KELP_TEST_NAME="${KELP_TEST_NAME:-kelp-smoke-kept}"
# shellcheck source=dev/smoke-lib.sh
source "$(dirname "$0")/smoke-lib.sh"

headless start 1920x1080 > /dev/null
check "the extension is active" "Main.extensionManager.lookup('$UUID').state === 1 && kelp._userOn"
check "the session start is over" "!Main.layoutManager._startingUp && !kelp.tweaks._startupBackdrop"
# A shell without a graphics card turns them off.
js "imports.gi.St.Settings.get().uninhibit_animations()"

TILES="[...kelp.tiling.tiles.values()]"
for n in 1 2 3; do
    headless run gjs "$REPO/dev/bench/anim.js" "Kept$n" static
    check "window $n is tiled" "$TILES.length === $n && $TILES.every(t => t.placed) && kelp.tiling.focusTile"
done
# Every window is drawn, has the frame of its place, and nothing still moves.
# A window out of view has its frame at the edge of the work area.
REST="$TILES.every(t => t.actor.opacity === 255 && t.x.atRest && t.w.atRest && !t.opening &&
    t.win.get_frame_rect().width === t.target.width &&
    (!t._sized || Math.abs(t.w.value - t.target.width) < 1))"
check "the windows come to rest" "$REST"

# The workspace card of the sidebar keeps its height while the active row
# changes, in every frame, also with switches that cut each other short. The
# animations are slowed down for more frames.
js "kelp.tiling.moveToWorkspace(1)"
check "a window is on the second workspace" "$TILES.filter(t => t.strip.workspace?.index() === 1).length === 1 && $REST"
# $1: what is checked. Fast switches, then a swipe that goes to and fro. Each
# goes on until enough frames are drawn, which takes a busy machine longer.
card_keeps_its_height() {
    check "the workspace card is at rest" "$CARD_REST"
    sleep 0.2
    js "globalThis.__was = __card(); __heights.length = 0; globalThis.__n = 0; globalThis.__done = false;
        imports.gi.St.Settings.get().slow_down_factor = 4;
        imports.gi.GLib.timeout_add(0, 330, () => { kelp.tiling.gotoWorkspace(__n % 2);
            __done = ++__n >= 7 && __n % 2 === 1 && __heights.length > 30; return !__done; })"
    sleep 3.5
    check "$1 keeps its height through switches" "__done && __heights.every(h => h === __was)"
    heights
    js "imports.gi.St.Settings.get().slow_down_factor = 1"
    check "and is at rest again" "$CARD_REST"
    js "__heights.length = 0; __n = 0; __done = false; imports.gi.GLib.timeout_add(0, 25, () => {
            const share = 0.5 - 0.5 * Math.cos(__n % 38 / 6);
            __done = __n > 0 && __n % 38 === 0 && __heights.length > 20; __n++;
            kelp.tiling.setBetween('workspaces', __done ? null : [0, 1, share]); return !__done; })"
    sleep 1.5
    check "$1 keeps its height through a swipe" "__done && __heights.every(h => h === __was)"
    heights
}
# What a failed check of the heights has seen.
heights() {
    [[ "$FAILED" == 0 ]] || headless js "JSON.stringify({done: __done, steps: __n, frames: __heights.length,
        was: __was, others: __heights.map((h, i) => [i, h]).filter(([, h]) => h !== __was).slice(0, 20)})"
}
CARD_REST="kelp.sidebar._minimap._rows.progress === 1 && !kelp.sidebar._minimap._rows._from &&
    kelp.sidebar._minimap._rows.get_children().every(r => !r.closing && !r.between)"
js "globalThis.__card = () => kelp.sidebar._minimap.actor.get_allocation_box().get_height();
    globalThis.__heights = []; globalThis.__painted = global.stage.connect('after-update', () => __heights.push(__card()))"
card_keeps_its_height "the workspace card"
# The rows do not take part in it, so neither does anything new in them: here
# a part of another height in the active row than in the others, and a second
# line that opens and closes with the title line.
js "const m = kelp.sidebar._minimap; const build = m._buildRow; const St = imports.gi.St;
    m._buildRow = function (index, wins, active, focus) {
        const row = build.call(this, index, wins, active, focus);
        row.child.get_last_child().add_child(new St.Widget({height: active ? 17 : 3, name: 'kelp-foreign'}));
        return row;
    };
    const settle = m._settleCaption;
    m._settleCaption = function (row, before, ease) {
        if (row?._line && !row._second) {
            row._second = new row._line.constructor(new St.Widget({height: 17}), true);
            row._line.get_parent().add_child(row._second);
        }
        if (row?._second)
            row._second.open = row._named;
        settle.call(this, row, before, ease);
    };
    globalThis.__before = __card(); m._plain = true; m._signature = null; m._warm = null; m._rebuild()"
check "the rows have something new in them" "__card() > __before + 34"
card_keeps_its_height "the card with something new in its rows"
js "global.stage.disconnect(__painted)"

if [[ -n "${KELP_FAKES:-}" ]]; then
    # What is remembered about the windows (lib/known.js): the place one had
    # on another workspace, and which was minimized last.
    js "kelp.tiling.gotoWorkspace(0)"
    js "globalThis.__p = $TILES.filter(t => t.strip.monitor === 0 && t.strip.workspace.index() === 0)
        .sort((a, b) => a.target.x - b.target.x).map(t => t.win); __p[0].activate(global.get_current_time())"
    check "two windows beside each other" "__p.length === 2 && kelp.tiling.focusTile?.win === __p[0]"
    js "kelp.tiling.moveToWorkspace(1)"
    check "the left one goes to another workspace" "__p[0].get_workspace().index() === 1"
    js "Main.screenShield.lock(true)"
    check "the screen locks" "Main.sessionMode.isLocked && kelp._lockOn && !kelp._locking"
    js "Main.screenShield.deactivate(true)"
    check "and unlocks" "!Main.sessionMode.isLocked && kelp._userOn && $REST"
    js "kelp.tiling.gotoWorkspace(1); __p[0].activate(global.get_current_time())"
    check "the window has the focus" "kelp.tiling.focusTile?.win === __p[0]"
    js "kelp.tiling.moveToWorkspace(0)"
    check "it has the place it had, left of the other" "__p.every(w => w.get_workspace().index() === 0) &&
        kelp.tiling.tiles.get(__p[0]).target.x < kelp.tiling.tiles.get(__p[1]).target.x && $REST"
    js "__p[0].minimize(); __p[1].minimize(); __p[0].unminimize(); __p[0].minimize()"
    check "two windows are minimized" "__p.every(w => w.minimized)"
    js "kelp.config.values.clipboard.forgetAfter = 60; globalThis.__clipboard = kelp.clipboard;
        __clipboard._add({kind: 'text', key: 't:old', text: 'old'})"
    js "Main.screenShield.lock(true)"
    check "the screen locks again" "Main.sessionMode.isLocked && kelp._lockOn && !kelp._locking"
    check "the clipboard history is kept" "__kelpshellKept.clipboard.saved.some(e => e.text === 'old')"
    js "__kelpshellKept.clipboard.saved.forEach(e => (e.at -= 3600000)); __clipboard._forgetOld()"
    check "and forgets behind the lock screen" "__kelpshellKept.clipboard.saved.length === 0"
    js "Main.screenShield.deactivate(true)"
    check "and unlocks again" "!Main.sessionMode.isLocked && kelp._userOn"
    js "kelp.tiling.unminimizeWindow()"
    check "the one minimized last comes back" "!__p[0].minimized && __p[1].minimized"
    js "kelp.tiling.unminimizeWindow()"
    check "and then the other" "__p.every(w => !w.minimized) && $REST"
fi
no_errors
exit "$FAILED"
