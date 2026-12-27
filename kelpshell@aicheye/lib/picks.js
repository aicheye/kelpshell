// SPDX-License-Identifier: GPL-3.0-or-later

// What was picked in the launcher for what was typed, kept on disk.
//
// Each Enter on a row with a key (an app, a site of the browser history, a
// system action) counts one pick of that key for the typed text. A search
// for q adds to a row's score (lib/rank.js) for the picks of its key:
//
// - Those made with q, and those made with a longer text that starts with q,
//   the less the longer it is: after a few picks with "firefox", "fi" and
//   then "f" are enough. These lift a row over one that fits q better.
// - All others only order rows that fit q equally well, those for a similar
//   text more. A pick with a shorter text is one of these: "obsi" is for
//   Obsidian also when "obs" was always for OBS.
//
// Each pick counts half after HALF_LIFE_MS.
//
// A pick that was a mistake is taken back. When a row is picked, and less
// than CORRECTION_MS later another row is picked for a similar text, the
// first pick is undone and the second one counts for the first text too:
// the first row was opened, was wrong, and the search was made again. An
// app that the first pick started and that still has a window was not a
// mistake: both were wanted.
//
// The file is $XDG_STATE_HOME/kelpshell/launcher-picks.json: an object that
// maps a typed text to an object of key -> {n: picks, at: last pick in ms},
// n being what the picks counted at that time.

import GLib from 'gi://GLib';

import {privateFolder} from './private.js';
import {PICKED_ANY} from './rank.js';

const SAVE_DELAY_MS = 1000;
// Picks for the text typed now add up to LEARNED_MAX, half of it at
// LEARNED_HALF picks: 25 for one, which is a class of matches, and 53 for
// four. It always grows, so the one picked more stays first.
const LEARNED_MAX = 80;
const LEARNED_HALF = 2.2;
// As many other picks as this add half of PICKED_ANY, and one for a text that
// is not similar counts as this much of one.
const ANY_HALF = 1;
const ANY_OTHER = 0.2;
// similarity() of texts where one starts the other, that share this many
// first letters, and where one holds the other.
const SIMILAR_START = 0.7;
const SIMILAR_PREFIX = 0.5;
const SIMILAR_PREFIX_LETTERS = 2;
const SIMILAR_HOLDS = 0.4;
// A second pick for a similar text this soon after the first undoes it.
const CORRECTION_MS = 60 * 1000;
// A pick counts half after this long.
const HALF_LIFE_MS = 30 * 24 * 3600 * 1000;
// The longest text and the most texts kept; the least used go first.
const MAX_TEXT = 40;
const MAX_TEXTS = 500;

/** How close two typed texts are, from 0 (not at all) to 1 (the same). */
export function similarity(a, b) {
    if (a === b)
        return 1;
    if (!a || !b)
        return 0;
    if (a.startsWith(b) || b.startsWith(a))
        return SIMILAR_START;
    let n = 0;
    while (n < a.length && n < b.length && a[n] === b[n])
        n++;
    if (n >= SIMILAR_PREFIX_LETTERS)
        return SIMILAR_PREFIX;
    const [short, long] = a.length < b.length ? [a, b] : [b, a];
    if (short.length >= 2 && long.includes(short))
        return SIMILAR_HOLDS;
    return 0;
}

/** What picks count at the time now, of an entry {n, at}. */
const left = ({n, at}, now) => n * 0.5 ** (Math.max(0, now - at) / HALF_LIFE_MS);

export class Picks {
    constructor() {
        this._dir = GLib.build_filenamev([GLib.get_user_state_dir(), 'kelpshell']);
        this.path = GLib.build_filenamev([this._dir, 'launcher-picks.json']);
        this._texts = new Map();   // text -> Map(key -> {n, at})
        this._saveId = 0;
        this._last = null;         // the last pick, to undo: {text, key, had, at, kept}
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

    /**
     * One pick of key for the typed text. kept, when given, returns true
     * later if the pick is still in use, so it was not a mistake.
     */
    add(text, key, kept = null) {
        text = Picks._norm(text);
        if (!text || !key || text.length > MAX_TEXT)
            return;
        const now = Date.now();
        const last = this._last;
        if (last && last.key !== key && now - last.at < CORRECTION_MS &&
            similarity(last.text, text) > 0 && !last.kept?.()) {
            this._undo(last);
            if (last.text !== text)
                this._count(last.text, key, now);
        }
        const had = this._count(text, key, now);
        this._last = {text, key, had, at: now, kept};
        if (this._texts.size > MAX_TEXTS)
            this._trim();
        this._saveSoon();
    }

    /** One more pick of key for text. Returns what was there before. */
    _count(text, key, now) {
        let keys = this._texts.get(text);
        if (!keys) {
            keys = new Map();
            this._texts.set(text, keys);
        }
        const had = keys.get(key);
        keys.set(key, {n: (had ? left(had, now) : 0) + 1, at: now});
        return had;
    }

    /** Puts back what a pick replaced. */
    _undo({text, key, had}) {
        const keys = this._texts.get(text);
        if (!keys)
            return;
        if (had)
            keys.set(key, had);
        else
            keys.delete(key);
        if (!keys.size)
            this._texts.delete(text);
    }

    /** A Map of key -> score to add for the typed text. */
    scores(text) {
        text = Picks._norm(text);
        const out = new Map();
        if (!text)
            return out;
        const now = Date.now();
        const sums = new Map();   // key -> [for this text, others]
        for (const [typed, keys] of this._texts) {
            const learned = typed.startsWith(text) ? text.length / typed.length : 0;
            const other = learned ? 0 : Math.max(ANY_OTHER, similarity(typed, text));
            for (const [key, picks] of keys) {
                const sum = sums.get(key) ?? [0, 0];
                const n = left(picks, now);
                sums.set(key, [sum[0] + n * learned, sum[1] + n * other]);
            }
        }
        for (const [key, [learned, other]] of sums) {
            out.set(key, LEARNED_MAX * learned / (learned + LEARNED_HALF) +
                PICKED_ANY * other / (other + ANY_HALF));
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
            privateFolder(this._dir);
            const obj = {};
            for (const [text, keys] of this._texts)
                obj[text] = Object.fromEntries(keys);
            GLib.file_set_contents(this.path, `${JSON.stringify(obj, null, 1)}\n`);
        } catch (e) {
            console.warn(`kelpshell: could not write ${this.path}: ${e.message}`);
        }
    }
}
