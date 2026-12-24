// SPDX-License-Identifier: GPL-3.0-or-later

// What is known about the open windows beside where they are now: what the
// user did with them by hand, and where they were before.
//
// A lock of the screen takes the tiling down and an unlock builds it again,
// and so does a reload of the code. The strips and the tiles are made anew
// each time. What is in here is not: Tiling.enable() takes the object there
// is, so nothing has to be saved and put back, and a new thing to remember
// about a window belongs here and is then not lost by a lock.
//
// Windows are named by their Meta.Window and never by their tile, which is
// another object after an unlock. Nothing here needs the shell, see
// test/known.test.js.

/** Nothing is known yet. A plain object: it outlives the module, see lib/kept.js. */
export function makeKnown() {
    return {
        floating: new Set(),      // floated by hand in this session
        raised: new Set(),        // put over the other windows by layout.above
        refused: new Set(),       // did not take the size of a column, see Tiling._refusedSize
        forced: new Set(),        // tiled by hand against the automatic rules
        // window -> {key, place, proportion}: waits for its monitor, see
        // Tiling._settleMonitors.
        away: new Map(),
        // The same for a window of a secondary monitor that became the
        // primary one.
        splitHome: new Map(),
        // The apps of the windows closed last, newest last: {id, monitor}.
        closed: [],
        // window -> the count of minimizes when it was minimized, so that
        // unminimizeWindow() brings back the last one first.
        minimizedAt: new WeakMap(),
        minimizes: 0,
        // window on no strip -> the place it had before maximize-column
        // made it fill the view, see Tiling._toggleFloatFill.
        floatRestore: new WeakMap(),
        // window -> the share of the view its column had when it last left a
        // strip without closing: minimized, floated, set always on top.
        lastWidth: new WeakMap(),
        // window -> workspace -> monitor key -> its place there, see notePlace.
        places: new WeakMap(),
    };
}

/** Windows can close while nothing listens: only those in live, a Set, are kept. */
export function prune(known, live) {
    for (const of of [known.floating, known.raised, known.refused, known.forced,
        known.away, known.splitHome]) {
        for (const win of [...of.keys()]) {
            if (!live.has(win))
                of.delete(win);
        }
    }
}

/**
 * A window leaves the strip of a workspace on a monitor, where it had this
 * place (Strip.placeOf). workspace is null for a monitor that has one strip
 * for all of them.
 */
export function notePlace(known, win, workspace, monitor, place) {
    let of = known.places.get(win);
    if (!of)
        known.places.set(win, of = new Map());
    if (!of.has(workspace))
        of.set(workspace, new Map());
    of.get(workspace).set(monitor, place);
}

/** The place a window had on that strip when it last left it, or null. */
export function placeOn(known, win, workspace, monitor) {
    return known.places.get(win)?.get(workspace)?.get(monitor) ?? null;
}
