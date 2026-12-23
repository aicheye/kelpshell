// SPDX-License-Identifier: GPL-3.0-or-later

// What goes when the extension is disabled and belongs to no object with a
// disable() of its own: timers that are started and forgotten, and what a
// module keeps in its own variables. The shell keeps a module for as long as
// it runs, so without this its pictures and settings would stay too.

import GLib from 'gi://GLib';

const clears = [];
const waiting = new Map();   // source id -> {fn, flush}

/** clear() runs when the extension is disabled, not at a lock or a reload. */
export function onDisable(clear) {
    clears.push(clear);
}

/**
 * fn() in ms, once. Returns an id for cancelLater(). When the extension is
 * disabled before that, fn runs at that moment with flush, and else never.
 */
export function later(ms, fn, {flush = false, priority = GLib.PRIORITY_DEFAULT} = {}) {
    const id = GLib.timeout_add(priority, ms, () => {
        waiting.delete(id);
        fn();
        return GLib.SOURCE_REMOVE;
    });
    waiting.set(id, {fn, flush});
    return id;
}

/** An id that has run already, or 0, is left alone. */
export function cancelLater(id) {
    if (waiting.delete(id))
        GLib.source_remove(id);
}

function attempt(fn) {
    try {
        fn();
    } catch (e) {
        console.error('kelpshell: while disabling', e);
    }
}

/** End every timer of later(). */
export function dropLater() {
    // One that is flushed can start another.
    while (waiting.size > 0) {
        for (const [id, {fn, flush}] of [...waiting]) {
            cancelLater(id);
            if (flush)
                attempt(fn);
        }
    }
}

export function clearModules() {
    clears.forEach(attempt);
}
