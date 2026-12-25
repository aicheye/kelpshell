// SPDX-License-Identifier: GPL-3.0-or-later

// dev/glass-dump.sh: the state of the live blur (lib/glass.js) in the journal,
// once for each time the file is made. A reload would build the blur again.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {drawnFrame} from '../lib/glass.js';

const FILE = 'kelpshell-glass-dump';

export class GlassDump {
    /** glass() gives the Glass of now, or nothing at a lock. */
    constructor(glass) {
        this._glass = glass;
        try {
            const file = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_runtime_dir(), FILE]));
            this._monitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
            this._monitor.connectObject('changed', (_m, _f, _o, event) => {
                if (event === Gio.FileMonitorEvent.CREATED)
                    this._dump();
            }, this);
        } catch (e) {
            console.warn(`kelpshell: glass dump: ${e.message}`);
        }
    }

    /** Log what each picture shows and where its layers are. */
    _dump() {
        const glass = this._glass();
        if (!glass)
            return;
        const name = actor => actor.meta_window?.get_wm_class() ?? actor.constructor.name;
        console.log(`kelpshell glass: active ${glass.active} slides ${glass._slides} stale ${glass._stale} ` +
            `layersDirty ${glass._layersDirty} windowsDirty ${glass._windowsDirty} used ${glass._used.size}`);
        for (const {group} of glass._sliding) {
            console.log(`kelpshell glass: slide group ${group.constructor.name} visible ${group.visible} mapped ${group.mapped} ` +
                `parent ${group.get_parent()?.constructor.name} switchData ${!!Main.wm._workspaceAnimation?._switchData}`);
        }
        for (const picture of glass._all) {
            const shown = mirrors => [...mirrors._clones]
                .filter(c => c.clone.visible)
                .map(c => `${name(c.source)}(src vis ${c.source.visible} ws ${c.source.meta_window?.get_workspace()?.index()})`);
            console.log(`kelpshell glass: picture ${picture.area.x},${picture.area.y} ${picture.area.width}x${picture.area.height} ` +
                `used ${glass._used.has(picture)} windows shown [${shown(picture.windows).join(', ')}] ` +
                `sliding ${picture.sliding.actor.visible} [${shown(picture.sliding).join(', ')}] ` +
                `under ${picture.under.map(u => `${Math.round(u.x1)},${Math.round(u.y1)}..${Math.round(u.x2)},${Math.round(u.y2)}`).join(' ')}`);
        }
        for (const actor of global.get_window_actors()) {
            if (!actor.visible)
                continue;
            const frame = drawnFrame(actor);
            console.log(`kelpshell glass: window ${name(actor)} frame ${frame ? `${Math.round(frame.x1)},${Math.round(frame.y1)}..${Math.round(frame.x2)},${Math.round(frame.y2)}` : 'none'}`);
        }
    }

    destroy() {
        this._monitor?.disconnectObject(this);
        this._monitor?.cancel();
        this._monitor = null;
    }
}
