// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import Kelpshell from './lib/kelpshell.js';

class KelpshellExtension extends Extension {
    enable() {
        this._main = new Kelpshell(this.metadata);
        this._main.enable();
    }

    /**
     * The session mode "unlock-dialog" of metadata.json is for the lock
     * screen: Kelpshell draws its clock, wallpaper and password prompt, moves
     * it in and out with the desktop, and keeps the strips of windows, the
     * AirPods and the monitors' brightness going behind it. The session's
     * parts, its key bindings with them, are taken down for that time by
     * lib/kelpshell.js. No keyboard event is read there.
     */
    disable() {
        this._main?.disable();
        this._main = null;
    }
}

// dev/ is only in the repository. A release does not have it (dev/pack.sh).
const dev = Gio.File.new_for_uri(import.meta.url).get_parent().resolve_relative_path('dev/loader.js');
export default dev.query_exists(null) ? (await import(dev.get_uri())).default : KelpshellExtension;
