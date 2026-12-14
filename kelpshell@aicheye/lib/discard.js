// SPDX-License-Identifier: GPL-3.0-or-later

// Actors that are taken off the stage now and destroyed between frames.
//
// Destroying a mapped actor unmaps it, drops the styles St computed for it
// and runs the destroy handlers of every actor in it. For the two rows of
// the minimap that a workspace switch builds again, that was 0.9 to 2.7 ms
// in the frame of the slide that also builds the new rows (measured at
// 2880x1920, 120 Hz), and 0.13 to 0.27 ms when the rows were only taken
// out of their parent. The rest, 0.1 to 0.6 ms a row, runs here, one actor
// in each turn of the main loop that has nothing of a higher priority to
// do, so a frame is never held for more than one of them.

import GLib from 'gi://GLib';

const queue = [];
let idleId = 0;

/** Take actor off the stage now and destroy it once nothing else waits. */
export function discard(actor) {
    actor.get_parent()?.remove_child(actor);
    queue.push(actor);
    idleId ||= GLib.idle_add(GLib.PRIORITY_LOW, () => {
        queue.shift()?.destroy();
        if (queue.length > 0)
            return GLib.SOURCE_CONTINUE;
        idleId = 0;
        return GLib.SOURCE_REMOVE;
    });
}

/** Destroy every actor that waits, now: when the extension is disabled. */
export function discardAll() {
    if (idleId)
        GLib.source_remove(idleId);
    idleId = 0;
    for (const actor of queue.splice(0))
        actor.destroy();
}
