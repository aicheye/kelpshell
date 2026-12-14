// SPDX-License-Identifier: GPL-3.0-or-later

// Freed memory given back to the system while the user is away from the
// keyboard and the pointer, and GJS's full garbage collections moved out of
// the frames of animations (see native/heap.c).
//
// glibc keeps what the shell frees for later allocations (native/heap.c):
// after a login 30 to 40 MB of Kelpshell's heap was free and still the
// shell's. The native module gives it back with malloc_trim(), which runs on
// the shell's main loop and stops it: 4.6 ms for the first trim after a
// login, which gave back 35 MB, and under 1 ms for the later ones (test
// shell, six windows). So it runs once each time the user has been away for
// IDLE_MS, right after a frame has been drawn, so that it has the whole time
// until the next one; or, when nothing has been drawn for QUIET_MS, at once.

import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {loadNative, nativeObject} from './native.js';

// ms without input before a trim.
const IDLE_MS = 5000;
// ms without a frame after which nothing waits for one.
const QUIET_MS = 100;

export class HeapTrim {
    /** @param {string} path - the directory of the extension */
    constructor(path) {
        this._path = path;
    }

    enable() {
        this._heap = loadNative(this._path, 'heap') ? nativeObject('KelpHeap') : null;
        if (!this._heap)
            return;
        this._paintId = this._idleId = this._quietId = 0;
        // A shell that loaded the module before it had 'watch' keeps that
        // one until the next login.
        this._watches = GObject.signal_lookup('watch', this._heap.constructor.$gtype) !== 0;
        if (this._watches)
            this._heap.emit('watch', global.stage);
        this._monitor = global.backend.get_core_idle_monitor();
        this._watch = this._monitor.add_idle_watch(IDLE_MS, () => this._trim());
    }

    disable() {
        if (this._watch)
            this._monitor.remove_watch(this._watch);
        this._watch = 0;
        this._cancel();
        if (this._watches)
            this._heap?.emit('unwatch');
        this._heap = null;
    }

    _trim() {
        if (this._quietId)
            return;
        const run = () => {
            this._cancel();
            this._heap?.emit('trim');
        };
        this._paintId = global.stage.connect('after-paint', () => {
            global.stage.disconnect(this._paintId);
            this._paintId = 0;
            // After the frame's dispatch has returned.
            this._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._idleId = 0;
                run();
                return GLib.SOURCE_REMOVE;
            });
        });
        this._quietId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, QUIET_MS, () => {
            this._quietId = 0;
            if (this._paintId)
                run();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancel() {
        if (this._paintId)
            global.stage.disconnect(this._paintId);
        for (const id of [this._idleId, this._quietId]) {
            if (id)
                GLib.source_remove(id);
        }
        this._paintId = this._idleId = this._quietId = 0;
    }
}
