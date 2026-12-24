// SPDX-License-Identifier: GPL-3.0-or-later

/** A clock for the code that takes one (lib/clock.js): time passes when a test says so. */
export class TestClock {
    constructor() {
        this._now = 1000000;
        this._timers = new Set();
        this.now = () => this._now;
        this.after = (ms, fn) => {
            const timer = {at: this._now + ms, fn};
            this._timers.add(timer);
            return () => this._timers.delete(timer);
        };
    }

    /** Let ms pass, and run what is due in that time, in order. */
    pass(ms) {
        const end = this._now + ms;
        for (;;) {
            const next = [...this._timers].filter(t => t.at <= end).sort((a, b) => a.at - b.at)[0];
            if (!next)
                break;
            this._timers.delete(next);
            this._now = next.at;
            next.fn();
        }
        this._now = end;
    }
}
