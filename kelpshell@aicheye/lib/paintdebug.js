// SPDX-License-Identifier: GPL-3.0-or-later

// dev/paint-debug.sh: Clutter's paint debug flags in the running shell,
// without a reload. Shell.Eval is off in a normal session, so the flags
// are read from a file in the runtime directory: its words are the names
// of Clutter.DrawDebugFlag (disable-clipped-redraws, paint-damage-region,
// ...), and an empty or missing file turns every flag off again.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const FILE = 'kelpshell-paint-debug';

export class PaintDebug {
    constructor() {
        this._set = 0;
        this._file = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_runtime_dir(), FILE]));
        try {
            this._monitor = this._file.monitor_file(Gio.FileMonitorFlags.NONE, null);
            this._monitor.connect('changed', (_m, _f, _o, event) => {
                if (event === Gio.FileMonitorEvent.CHANGES_DONE_HINT ||
                    event === Gio.FileMonitorEvent.CREATED ||
                    event === Gio.FileMonitorEvent.DELETED)
                    this._read();
            });
        } catch (e) {
            console.warn(`kelpshell: paint debug: ${e.message}`);
        }
        this._read();
    }

    _read() {
        let words = [];
        try {
            const [, bytes] = this._file.load_contents(null);
            words = new TextDecoder().decode(bytes).trim().split(/\s+/).filter(w => w);
        } catch {
            // No file: no flags.
        }
        let flags = 0;
        for (const word of words) {
            const flag = Clutter.DrawDebugFlag[word.toUpperCase().replace(/-/g, '_')];
            if (flag === undefined)
                console.warn(`kelpshell: paint debug: no flag ${word}`);
            else
                flags |= flag;
        }
        this._apply(flags);
    }

    _apply(flags) {
        if (flags === this._set)
            return;
        if (this._set)
            Clutter.remove_debug_flags(0, this._set, 0);
        if (flags)
            Clutter.add_debug_flags(0, flags, 0);
        this._set = flags;
        console.log(`kelpshell: paint debug flags ${flags}`);
        global.stage.queue_redraw();
    }

    destroy() {
        this._monitor?.cancel();
        this._monitor = null;
        this._apply(0);
    }
}
