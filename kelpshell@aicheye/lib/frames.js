// SPDX-License-Identifier: GPL-3.0-or-later

// The frames a window is asked for, and what its client makes of them.
//
// Mutter moves a window at once and gives it a new size when its client has
// drawn that size, 30 to 150 ms later, some seconds later when the program is
// busy, or never. A client can also draw a size of its own. So a frame that
// is not the one asked for means one of three things: the answer is still on
// its way, the client has answered with something else, or it never will.
// Every part that asks a window for a frame has one of these, which tells
// them apart. Nothing here needs the shell, see test/frames.test.js.

import {shellClock} from './clock.js';

// A client that has answered with another size is given this long, ms, for a
// second answer: a frame from an earlier, wider request can arrive after a
// narrower one was made.
const CHECK_MS = 350;
// A client that has drawn nothing since it was asked is taken to be busy for
// this long, ms, and then to keep the frame it has.
const SILENT_MS = 1000;
// Times the same frame is asked for again of a client that set a size of its own.
const TRIES = 3;
// A window that stands where a frame asked for in the last LATE_MS put it,
// and not where the last one does, has answered late (landedLate).
const LATE_MS = 2000;

const near = (a, b) => Math.abs(a - b) <= 1;

export class Frames {
    /**
     * callbacks:
     *   frame(): the frame the window has, {x, y, width, height};
     *   send(rect): ask the window for a frame;
     *   again(): the frame asked for last is to be asked for again;
     *   settled(): the window keeps the frame it has. Called for each frame
     *     asked for, once it has been answered or given up;
     *   off(): whether the window has another frame for now, which nothing
     *     here asked for: it is fullscreen or held by the pointer;
     *   watch(drew): call drew() when the client draws. Returns what ends it.
     */
    constructor(callbacks, {check = CHECK_MS, silent = SILENT_MS, tries = TRIES, clock = shellClock} = {}) {
        this._cb = callbacks;
        this._checkMs = check;
        this._silentMs = silent;
        this._most = tries;
        this._clock = clock;
        this._last = null;
        this._history = [];     // the frames asked for in the last LATE_MS: {x, y, time}
        this._answered = true;
        this._askedAt = 0;
        this._tries = 0;
        // The client keeps its size and draws nothing for it: the next time
        // it is not waited for.
        this._quiet = false;
        this._stopCheck = null;
        this._stopWatch = null;
    }

    /** The frame asked for last, or null when the window has none to take. */
    get asked() {
        return this._last;
    }

    /**
     * Ask for a frame. The frame asked for already is not asked for again.
     * again: it is, and counts as one more try.
     */
    ask(rect, again = false) {
        const l = this._last;
        if (!again && l && l.x === rect.x && l.y === rect.y &&
            l.width === rect.width && l.height === rect.height)
            return;
        if (!again)
            this._tries = 0;
        const now = this._clock.now();
        this._history = this._history.filter(a => now - a.time < LATE_MS).slice(-3);
        this._history.push({x: rect.x, y: rect.y, time: now});
        // A client that said nothing the last time is not waited for as long.
        const waited = again && !this._answered;
        this._last = rect;
        this._askedAt = waited ? -Infinity : now;
        this._answered = false;
        this._stopWatch?.();
        this._stopWatch = this._cb.watch(() => this._drew());
        this._cb.send(rect);
        this.check();
    }

    /** The window has been given this frame some other way: with its first configure. */
    given(rect) {
        this._last = rect;
    }

    /** The window has no frame to take: what comes next is asked for whatever it is. */
    forget() {
        this._last = null;
    }

    /** Ask again of a client that had its tries: something about its place has changed. */
    retry() {
        this._tries = 0;
        this._cb.again();
    }

    _drew() {
        this._answered = true;
        this._stopWatch?.();
        this._stopWatch = null;
    }

    /** The frame has another size. */
    changed() {
        this._drew();
        this._quiet = false;
        if (this.missized)
            this.check();
        else if (this.fits)
            this._tries = 0;
    }

    /** Look at the frame once the client has had its time. */
    check() {
        this._wait(this._checkMs);
    }

    _wait(ms) {
        this._stopCheck?.();
        this._stopCheck = this._clock.after(ms, () => {
            this._stopCheck = null;
            this._look();
        });
    }

    _look() {
        if (!this._last || this._cb.off())
            return;
        if (!this.fits && !this._answered && !this._quiet) {
            const left = this._askedAt + this._silentMs - this._clock.now();
            if (left > 0) {
                this._wait(left);
                return;
            }
        }
        // Not the size of its place: the client set a size of its own after
        // it took the one it was given. Firefox does when it restores its
        // last session, and would stay small in a full-size place. A client
        // that cannot take the size is left alone after some tries. They
        // start again once the client has taken a size (changed): the fourth
        // time a window changes its own size, it would keep it otherwise.
        if (this.missized && this._tries < this._most) {
            this._tries++;
            this._cb.again();
            return;
        }
        if (!this.fits && !this._answered)
            this._quiet = true;
        this._cb.settled();
    }

    /** The client has not answered yet, and is still waited for. */
    get waiting() {
        return !!this._stopCheck && !!this._last && !this.fits;
    }

    /** The frame has the size asked for. */
    get fits() {
        const l = this._last;
        if (!l)
            return false;
        const f = this._cb.frame();
        return near(f.width, l.width) && near(f.height, l.height);
    }

    /**
     * The frame is not the one asked for: smaller, or taller. A frame that
     * is only wider is the client's smallest width.
     *
     * A taller frame counts too. A client that sets a taller size of its own
     * would otherwise keep it: a Firefox window made from a dragged tab, and
     * Spotify when it opens, reach past the bottom of the view.
     */
    get missized() {
        const l = this._last;
        if (!l || this._cb.off())
            return false;
        const f = this._cb.frame();
        return f.width < l.width - 1 || !near(f.height, l.height);
    }

    /** The frame has the size asked for, and its left edge where it was asked for. */
    get placed() {
        return this.fits && near(this._cb.frame().x, this._last.x);
    }

    /**
     * The window stands where an earlier request of the last LATE_MS put it,
     * not where the last one does. Spotify answers a move one request late
     * this way. Also after forget().
     */
    get landedLate() {
        const last = this._history.at(-1);
        const f = this._cb.frame();
        if (!last || (f.x === last.x && f.y === last.y))
            return false;
        const now = this._clock.now();
        return this._history.some(a => now - a.time < LATE_MS && a.x === f.x && a.y === f.y);
    }

    destroy() {
        this._stopCheck?.();
        this._stopWatch?.();
        this._stopCheck = this._stopWatch = null;
    }
}
