// SPDX-License-Identifier: GPL-3.0-or-later

// The time and the timers of code that npm test runs without a shell: a test
// gives it a clock of its own.

import GLib from 'gi://GLib';

export const shellClock = {
    /** Monotonic ms. */
    now: () => GLib.get_monotonic_time() / 1000,

    /** fn() in ms, once. Returns what cancels it. */
    after(ms, fn) {
        let id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            id = 0;
            fn();
            return GLib.SOURCE_REMOVE;
        });
        return () => {
            if (id)
                GLib.source_remove(id);
            id = 0;
        };
    },
};
