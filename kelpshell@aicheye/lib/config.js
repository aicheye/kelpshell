// SPDX-License-Identifier: GPL-3.0-or-later

// Text configuration: ~/.config/kelpshell/config.jsonc, merged over DEFAULTS.
// The file is watched, so saving it applies the change without a restart.
// The settings window (prefs.js) writes the same file.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {DEFAULTS, merge, parseConfig} from './defaults.js';
import {validate} from './validate.js';

export {DEFAULTS};

/**
 * True while the light style is on. lib/tweaks.js makes the shell follow the
 * "color-scheme" setting in both directions, and the shell then loads
 * stylesheet-light.css in place of stylesheet-dark.css.
 */
export function isLight() {
    return Main.getStyleVariant() === 'light';
}

/**
 * The colour of the focus ring in the current style, as CSS. In the light
 * style it is dark: the white one cannot be told from a white window that
 * lies on another white window.
 */
export function ringColor(config) {
    const ring = config.values.focusRing;
    return isLight() ? ring.colorLight : ring.color;
}

// The problems of the file that were logged last.
let reported = '';

export class Config {
    constructor() {
        this._listeners = new Set();
        this._dir = GLib.build_filenamev([GLib.get_user_config_dir(), 'kelpshell']);
        this.path = GLib.build_filenamev([this._dir, 'config.jsonc']);
        this.values = merge(DEFAULTS, {});
        this.error = null;      // why the file could not be read
        this.problems = [];     // the values of it that are not used as written
    }

    enable() {
        // The directory has to exist for the file monitor to see a config
        // file that is created later.
        GLib.mkdir_with_parents(this._dir, 0o755);
        this._load();
        try {
            const file = Gio.File.new_for_path(this._dir);
            this._monitor = file.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._monitor.connectObject('changed', (_m, changed) => {
                if (changed.get_basename() !== 'config.jsonc')
                    return;
                if (this._reloadId)
                    GLib.source_remove(this._reloadId);
                this._reloadId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
                    this._reloadId = 0;
                    this._load();
                    for (const fn of this._listeners)
                        fn();
                    return GLib.SOURCE_REMOVE;
                });
            }, this);
        } catch (e) {
            console.warn(`kelpshell: cannot watch ${this._dir}: ${e.message}`);
        }
    }

    disable() {
        if (this._reloadId)
            GLib.source_remove(this._reloadId);
        this._reloadId = 0;
        this._monitor?.disconnectObject(this);
        this._monitor?.cancel();
        this._monitor = null;
        this._listeners.clear();
    }

    onChanged(fn) {
        this._listeners.add(fn);
    }

    /** Read the file. A file that does not parse keeps the previous values. */
    _load() {
        this.error = null;
        this.problems = [];
        let user = {};
        try {
            const [ok, bytes] = GLib.file_get_contents(this.path);
            if (ok)
                user = parseConfig(new TextDecoder().decode(bytes));
        } catch (e) {
            if (e.matches?.(GLib.FileError, GLib.FileError.NOENT)) {
                user = {};
            } else {
                this.error = e.message;
                console.warn(`kelpshell: ${this.path}: ${e.message}`);
                return;
            }
        }
        const {values, problems, unknown} = validate(user);
        this.values = values;
        this.problems = problems;
        // Once: every lock and unlock reads the file again.
        const report = [...problems, ...unknown.map(name => `no such option: ${name}`)].join('; ');
        if (report && report !== reported)
            console.warn(`kelpshell: ${this.path}: ${report}`);
        reported = report;
    }
}
