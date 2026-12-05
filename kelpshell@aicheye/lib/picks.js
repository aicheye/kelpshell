// SPDX-License-Identifier: GPL-3.0-or-later

// What was picked in the launcher for what was typed, kept on disk.
//
// Each Enter on a row with a key (an app, a site of the browser history, a
// system action) counts one pick of that key for the typed text. A search
// for q then adds to a row's score for the picks of its key made with q or
// with a longer text that starts with q: "1password" picked after typing
// "1" or "1pa" moves it up for "1". Picks count less as they get older.
//
// The file is $XDG_STATE_HOME/kelpshell/launcher-picks.json: an object that
// maps a typed text to an object of key -> {n: picks, at: last pick in ms}.

import GLib from 'gi://GLib';

const SAVE_DELAY_MS = 1000;
// Score added for one pick made with the text typed now, and for one made
// with a longer text. A first-letter match scores 80 to 100 (matchScore), so
// one pick moves a row over the others that match as well.
const PICK_SCORE = 25;
const PICK_SCORE_LONGER = 12;
// The most a row gains from picks.
const PICK_MAX = 80;
// A pick counts half after this long.
const HALF_LIFE_MS = 30 * 24 * 3600 * 1000;
// The longest text and the most texts kept; the least used go first.
const MAX_TEXT = 40;
const MAX_TEXTS = 500;

export class Picks {
    constructor() {
        this._dir = GLib.build_filenamev([GLib.get_user_state_dir(), 'kelpshell']);
        this.path = GLib.build_filenamev([this._dir, 'launcher-picks.json']);
        this._texts = new Map();   // text -> Map(key -> {n, at})
        this._saveId = 0;
        this._read();
    }

    destroy() {
        if (this._saveId) {
            GLib.source_remove(this._saveId);
            this._saveId = 0;
            this._write();
        }
    }

    _read() {
        try {
            const [ok, bytes] = GLib.file_get_contents(this.path);
            if (!ok)
                return;
            const parsed = JSON.parse(new TextDecoder().decode(bytes));
            for (const [text, keys] of Object.entries(parsed ?? {})) {
                const map = new Map();
                for (const [key, v] of Object.entries(keys ?? {})) {
                    if (typeof v?.n === 'number' && typeof v?.at === 'number')
                        map.set(key, {n: v.n, at: v.at});
                }
                if (map.size)
                    this._texts.set(text, map);
            }
        } catch (e) {
            // No file yet is the usual case.
            if (!e.matches?.(GLib.FileError, GLib.FileError.NOENT))
                console.warn(`kelpshell: ${this.path}: ${e.message}`);
        }
    }

    static _norm(text) {
        return text.trim().toLowerCase().replace(/\s+/g, ' ');
    }

    /** One pick of key for the typed text. */
    add(text, key) {
        text = Picks._norm(text);
        if (!text || !key || text.length > MAX_TEXT)
            return;
        let keys = this._texts.get(text);
        if (!keys) {
            keys = new Map();
            this._texts.set(text, keys);
        }
        const had = keys.get(key);
        keys.set(key, {n: (had?.n ?? 0) + 1, at: Date.now()});
        if (this._texts.size > MAX_TEXTS)
            this._trim();
        this._saveSoon();
    }

    /** A Map of key -> score to add for the typed text. */
    scores(text) {
        text = Picks._norm(text);
        const out = new Map();
        if (!text)
            return out;
        const now = Date.now();
        for (const [typed, keys] of this._texts) {
            if (!typed.startsWith(text))
                continue;
            const each = typed === text ? PICK_SCORE : PICK_SCORE_LONGER;
            for (const [key, {n, at}] of keys) {
                const age = 0.5 ** (Math.max(0, now - at) / HALF_LIFE_MS);
                out.set(key, Math.min(PICK_MAX, (out.get(key) ?? 0) + each * n * age));
            }
        }
        return out;
    }

    /** Drops the texts picked least lately, down to MAX_TEXTS. */
    _trim() {
        const last = t => Math.max(...[...this._texts.get(t).values()].map(v => v.at));
        const order = [...this._texts.keys()].sort((a, b) => last(a) - last(b));
        for (const t of order.slice(0, this._texts.size - MAX_TEXTS))
            this._texts.delete(t);
    }

    _saveSoon() {
        if (this._saveId)
            return;
        this._saveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAVE_DELAY_MS, () => {
            this._saveId = 0;
            this._write();
            return GLib.SOURCE_REMOVE;
        });
    }

    _write() {
        try {
            GLib.mkdir_with_parents(this._dir, 0o755);
            const obj = {};
            for (const [text, keys] of this._texts)
                obj[text] = Object.fromEntries(keys);
            GLib.file_set_contents(this.path, `${JSON.stringify(obj, null, 1)}\n`);
        } catch (e) {
            console.warn(`kelpshell: could not write ${this.path}: ${e.message}`);
        }
    }
}
