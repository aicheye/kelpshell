// SPDX-License-Identifier: GPL-3.0-or-later

// The config file, for the settings window: its values, and changes to it.
//
// A change is made in the text that is on the disk when it is written, so
// what an editor saved in the meantime is kept, and the comments too
// (prefs/jsonc.js). A file that does not parse is never written.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {DEFAULTS, isPlainObject, merge, stripJsonc} from '../lib/defaults.js';
import {edit} from './jsonc.js';

// ms the changes are collected for before the file is written: a number
// that is held down changes many times.
const WRITE_WAIT_MS = 200;
// ms after a change of the file before it is read.
const READ_WAIT_MS = 150;

function valueAt(values, path) {
    return path.reduce((v, key) => v?.[key], values);
}

function read(text) {
    const user = text.trim() ? JSON.parse(stripJsonc(text).trim() || '{}') : {};
    if (!isPlainObject(user))
        throw new SyntaxError('The file is not an object');
    return user;
}

export class Store {
    constructor() {
        const dir = GLib.build_filenamev([GLib.get_user_config_dir(), 'kelpshell']);
        GLib.mkdir_with_parents(dir, 0o755);
        this.file = Gio.File.new_for_path(GLib.build_filenamev([dir, 'config.jsonc']));
        this.error = null;
        this._listeners = [];
        this._changes = [];
        this._user = {};
        this.values = merge(DEFAULTS, {});
        this._load();

        this._monitor = Gio.File.new_for_path(dir).monitor_directory(Gio.FileMonitorFlags.NONE, null);
        this._monitor.connect('changed', (_m, changed) => {
            if (changed.get_basename() !== 'config.jsonc')
                return;
            if (this._readId)
                GLib.source_remove(this._readId);
            this._readId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, READ_WAIT_MS, () => {
                this._readId = 0;
                this._load();
                this._tell();
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    destroy() {
        this.flush();
        if (this._readId)
            GLib.source_remove(this._readId);
        this._readId = 0;
        this._monitor.cancel();
        this._listeners = [];
    }

    onChanged(fn) {
        this._listeners.push(fn);
    }

    get(path) {
        return valueAt(this.values, path);
    }

    /** Set the value at the path. undefined removes it from the file. */
    set(path, value) {
        if (this.error)
            return;
        // An item of a list that the file does not have: the list first.
        const at = path.findIndex(key => typeof key === 'number');
        if (at >= 0) {
            const list = path.slice(0, at);
            if (!Array.isArray(valueAt(this._user, list)))
                this._change(list, this.get(list));
        }
        this._change(path, value);
        if (!this._writeId) {
            this._writeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, WRITE_WAIT_MS, () => {
                this._writeId = 0;
                this._write();
                return GLib.SOURCE_REMOVE;
            });
        }
        this._tell();
    }

    /** Write now what was changed. */
    flush() {
        if (!this._writeId)
            return;
        GLib.source_remove(this._writeId);
        this._writeId = 0;
        this._write();
    }

    _change(path, value) {
        this._changes.push([path, value]);
        this._take(edit(this._text, path, value));
    }

    _take(text) {
        this._user = read(text);
        this._text = text;
        this.values = merge(DEFAULTS, this._user);
    }

    /** The file as it is, with the changes that are not written yet. */
    _load() {
        try {
            let text = '';
            try {
                text = new TextDecoder().decode(this.file.load_contents(null)[1]);
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    throw e;
            }
            read(text);
            for (const [path, value] of this._changes)
                text = edit(text, path, value);
            this._take(text);
            this.error = null;
        } catch (e) {
            this.error = e.message;
            this._changes = [];
        }
    }

    _write() {
        this._load();
        if (!this.error) {
            try {
                // The link is followed when the file is one, and the mode kept.
                this.file.replace_contents(new TextEncoder().encode(this._text), null, false,
                    Gio.FileCreateFlags.NONE, null);
            } catch (e) {
                this.error = e.message;
            }
        }
        this._changes = [];
        if (this.error)
            this._tell();
    }

    _tell() {
        for (const fn of this._listeners)
            fn();
    }
}
