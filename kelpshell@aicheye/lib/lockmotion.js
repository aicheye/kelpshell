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
// over the shell's 250 ms. The shell's _continueDeactivate() eases it to
// the top edge, from where _hideLockScreen() has just put it, with the
// end of the unlock in onComplete. That ease is given the place the lock
// screen was at as its start, so the end of the unlock still comes at the
// end of the slide. unlocking says so while the shell's
// _continueDeactivate() runs, which is when the session mode changes back.

import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

export class LockMotion {
    constructor() {
        this.locking = false;
        this.unlocking = false;
        this._shield = null;
    }

    enable() {
        const shield = Main.screenShield;
        const proto = shield && Object.getPrototypeOf(shield);
        if (!proto || typeof proto.activate !== 'function' ||
            typeof proto._continueDeactivate !== 'function' || !shield._lockDialogGroup)
            return;
        this._shield = shield;
        shield.activate = animate => {
            this.locking = animate && St.Settings.get().enable_animations;
            try {
                return proto.activate.call(shield, animate);
            } finally {
                this.locking = false;
            }
        };
        shield._continueDeactivate = animate => {
            const group = shield._lockDialogGroup;
            const from = group.translation_y;
            const slide = !animate && St.Settings.get().enable_animations &&
                shield._lockScreenState !== MessageTray.State.HIDDEN &&
                from > -global.stage.height;
            this.unlocking = slide;
            try {
                proto._continueDeactivate.call(shield, animate);
            } finally {
                this.unlocking = false;
            }
            if (slide)
                group.get_transition('translation-y')?.set_from(from);
        };
    }

    disable() {
        if (!this._shield)
            return;
        delete this._shield.activate;
        delete this._shield._continueDeactivate;
        this._shield = null;
    }
}
