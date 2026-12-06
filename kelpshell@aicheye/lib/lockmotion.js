// SPDX-License-Identifier: GPL-3.0-or-later

// How the lock screen comes and goes, for both modes.
//
// A lock slides the lock screen down from the top over 250 ms. The shell
// changes the session mode before that starts, so the extension cannot
// tell from the mode whether the lock is animated: locking says so while
// the shell's activate() runs.
//
// An unlock with a password or a fingerprint comes from logind's Unlock
// signal, and the shell then calls deactivate(false): the lock screen goes
// at once, in one frame. Here it slides up instead, the way it came down,
// over the shell's 250 ms. The shell's _continueDeactivate() changes the
// session mode back, and the extension starts the session's parts then,
// which takes about 200 ms in which no frame is drawn. So the lock screen
// stays where it is until the main loop is quiet (lib/peel.js), and then
// slides; what the extension gave to onSlide() starts with it. The shell's
// own ease, which ends the unlock in its onComplete, is replaced by one
// that does the same. unlocking says so while the shell's
// _continueDeactivate() runs, which is when the session mode changes back.
//
// Before all that, beforeUnlock() (from the extension) may show that the
// unlock was accepted, and returns how long that takes: the unlock waits
// for it. It is shown before the session's parts start, as the stop that
// comes with them would leave most of its frames out.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {whenQuiet} from './peel.js';

// ms of the slide, the shell's Overview.ANIMATION_TIME as in the lock.
const SLIDE_MS = 250;
// The wait for a quiet main loop before it: quiet for QUIET_MS, at most
// QUIET_LIMIT_MS.
const QUIET_MS = 50;
const QUIET_LIMIT_MS = 500;

function moving() {
    const settings = St.Settings.get();
    return settings.enable_animations && settings.reduced_motion !== St.ReducedMotion.REDUCE;
}

export class LockMotion {
    constructor() {
        this.locking = false;
        this.unlocking = false;
        this._shield = null;
        this._onSlide = null;
        this._held = null;   // {stop(), done()} while the lock screen waits to slide
        this._confirmId = 0; // while the unlock waits for beforeUnlock's ms
        this._confirmed = null;
        // Set by the extension: () => ms.
        this.beforeUnlock = null;
    }

    /** During an unlock that slides: fn runs when the slide starts. */
    onSlide(fn) {
        this._onSlide?.push(fn);
    }

    enable() {
        const shield = Main.screenShield;
        const proto = shield && Object.getPrototypeOf(shield);
        if (!proto || typeof proto.activate !== 'function' ||
            typeof proto._continueDeactivate !== 'function' ||
            typeof proto._completeDeactivate !== 'function' || !shield._lockDialogGroup)
            return;
        this._shield = shield;
        shield.activate = animate => {
            // Locked again before the slide: the unlock is not ended.
            this._held?.stop();
            this._held = null;
            this._cancelConfirm();
            this.locking = animate && moving();
            try {
                return proto.activate.call(shield, animate);
            } finally {
                this.locking = false;
            }
        };
        shield._continueDeactivate = animate => {
            let wait = 0;
            if (!animate && moving() && !this._confirmId) {
                try {
                    wait = this.beforeUnlock?.() ?? 0;
                } catch (e) {
                    console.warn(`kelpshell: unlock: ${e.message}`);
                }
            }
            if (wait > 0) {
                this._confirmed = () => this._continue(shield, animate);
                this._confirmId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, wait, () => {
                    this._confirmId = 0;
                    const fn = this._confirmed;
                    this._confirmed = null;
                    fn?.();
                    return GLib.SOURCE_REMOVE;
                });
                return;
            }
            this._continue(shield, animate);
        };
    }

    _cancelConfirm() {
        if (this._confirmId)
            GLib.source_remove(this._confirmId);
        this._confirmId = 0;
        this._confirmed = null;
    }

    _continue(shield, animate) {
        const group = shield._lockDialogGroup;
        const from = group.translation_y;
        const slide = !animate && moving() &&
            shield._lockScreenState !== MessageTray.State.HIDDEN &&
            from > -global.stage.height;
        this.unlocking = slide;
        this._onSlide = [];
        try {
            Object.getPrototypeOf(shield)._continueDeactivate.call(shield, animate);
        } finally {
            this.unlocking = false;
        }
        const fns = this._onSlide;
        this._onSlide = null;
        if (slide && group.get_transition('translation-y'))
            this._hold(group, from, fns);
        else
            fns.forEach(fn => fn());
    }

    _hold(group, from, fns) {
        const shield = this._shield;
        group.remove_transition('translation-y');
        group.translation_y = from;
        let stopQuiet = null;
        const held = {
            stop: () => {
                stopQuiet?.();
                group.remove_transition('translation-y');
            },
            done: () => {
                held.stop();
                group.translation_y = -global.stage.height;
                shield._completeDeactivate();
            },
        };
        this._held = held;
        stopQuiet = whenQuiet(() => {
            stopQuiet = null;
            group.ease({
                translation_y: -global.stage.height,
                duration: SLIDE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (this._held === held)
                        this._held = null;
                    shield._completeDeactivate();
                },
            });
            fns.forEach(fn => fn());
        }, QUIET_MS, QUIET_LIMIT_MS);
    }

    disable() {
        if (!this._shield)
            return;
        // An unlock that waits is ended now.
        const confirmed = this._confirmed;
        this._cancelConfirm();
        confirmed?.();
        const held = this._held;
        this._held = null;
        held?.done();
        delete this._shield.activate;
        delete this._shield._continueDeactivate;
        this._shield = null;
    }
}
