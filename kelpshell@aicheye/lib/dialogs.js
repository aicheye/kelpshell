// SPDX-License-Identifier: GPL-3.0-or-later

// The shell's prompts in the look of the cards: the authentication prompt,
// the keyring, network and disk password prompts, the audio device prompt,
// the power off and log out prompts, the run prompt, the permission prompts
// and the "not responding" prompt on a window.
//
// All of them are built from one class of the shell, Dialog in ui/dialog.js:
// a box with the style class "modal-dialog" that holds the content and the
// row of buttons. The shell theme draws them as a grey box (#36363a) over a
// dark vignette, which does not go with the cards of the sidebar and the
// launcher.
//
// Here the box of every prompt moves into a wrapper that draws the card
// material and the shadow under it, as lib/stock.js does for the window
// menu (see ShadowBin in lib/backdrop.js for why the box does not draw them
// itself). The box gets the style class
// "kelp-dialog", and the stylesheet gives the buttons, the text fields and
// the rows in it the look of the launcher. The dim under a prompt is the
// flat one of the shortcut sheet.
//
// The shell makes a prompt when it needs one, so the box is wrapped as its
// Dialog is put together. The power off prompt is made when the shell
// starts, and the run prompt is kept after its first use: the ones that are
// there already are wrapped in enable().

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {ShadowBin} from './backdrop.js';
import {FingerprintIcon} from './fingerprint.js';
import {holdTransitions} from './settle.js';

// How far the screen under a prompt is darkened towards black: the value
// of .kelp-sheet-overlay in the stylesheet. The shell's own is a vignette
// from 0.5 in the middle of the screen to 0.85 in its corners.
const DIM = 0.36;

// The close of a prompt: the dim and the card fade over CLOSE_MS while the
// card shrinks to CLOSE_SCALE. The shell's own close is a fade of 100 ms.
const CLOSE_MS = 200;
const CLOSE_SCALE = 0.96;
// The row of messages under the fingerprint or the password field opens to
// its height and closes to none over ROW_MS. Its text fades in over
// ROW_FADE_MS once it is open, and out before it closes: the row's layout
// squeezes what is in it, and a squeezed line of text is cut through.
const ROW_MS = 200;
const ROW_FADE_MS = 120;
// ms a finger that did not match stays written there. The reader asks for
// a finger again at once, and the shell then hides the error.
const ERROR_HOLD_MS = 2000;

export class Dialogs {
    constructor(backdrop) {
        this._backdrop = backdrop;
        this._wrapped = new Map();   // Dialog -> {wrapper, box}
        this._injections = new InjectionManager();
    }

    enable() {
        const dialogs = this;
        // _createDialog() makes the box. The Dialog adds the box to itself
        // right after it, and is then added to its parent: the box is
        // wrapped at that point, before anything in it is shown or has the
        // key focus.
        //
        // In an overridden method `this` is the object the method is
        // called on.
        /* eslint-disable no-invalid-this */
        this._injections.overrideMethod(Dialog.Dialog.prototype, '_createDialog',
            original => function () {
                original.call(this);
                const id = this.connect('parent-set', () => {
                    this.disconnect(id);
                    dialogs._wrap(this);
                });
            });
        this._injections.overrideMethod(ModalDialog.ModalDialog.prototype, '_fadeOpen',
            original => function () {
                original.call(this);
                dialogs._opened(this);
            });
        this._injections.overrideMethod(ModalDialog.ModalDialog.prototype, 'close',
            original => function (...args) {
                if (!dialogs._wrapped.has(this.dialogLayout))
                    return original.apply(this, args);
                return dialogs._close(this, () => original.apply(this, args));
            });
        /* eslint-enable no-invalid-this */
        for (const actor of Main.layoutManager.modalDialogGroup.get_children()) {
            if (actor.dialogLayout instanceof Dialog.Dialog)
                this._wrap(actor.dialogLayout);
        }
    }

    disable() {
        this._injections.clear();
        for (const dialog of [...this._wrapped.keys()])
            this._unwrap(dialog);
    }

    /** Run change(), which takes the box of dialog off the stage and puts it back. */
    _keepFocus(box, change) {
        const focus = global.stage.key_focus;
        const inside = focus && box.contains(focus);
        change();
        if (inside)
            focus.grab_key_focus();
    }

    /**
     * dialog._dialog is the wrapper from here on. The shell's prompt on a
     * window that does not respond is scaled and faded through that field
     * (ui/closeDialog.js), and the material has to go with the box. Nothing
     * else in the shell reads the field once the Dialog is made.
     */
    _wrap(dialog) {
        const box = dialog._dialog;
        if (!box || this._wrapped.has(dialog) || box.get_parent() !== dialog)
            return;
        const wrapper = new ShadowBin({
            style_class: 'kelp-shadow kelp-shadow-dialog',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._keepFocus(box, () => {
            dialog.remove_child(box);
            wrapper.set_child(box);
            dialog.add_child(wrapper);
        });
        wrapper.setMaterial(this._backdrop);
        box.add_style_class_name('kelp-dialog');
        dialog._dialog = wrapper;
        this._wrapped.set(dialog, {wrapper, box});
        dialog.connectObject('destroy', () => this._wrapped.delete(dialog), this);
    }

    _unwrap(dialog) {
        const {wrapper, box} = this._wrapped.get(dialog);
        this._wrapped.delete(dialog);
        dialog.disconnectObject(this);
        box.remove_style_class_name('kelp-dialog');
        this._keepFocus(box, () => {
            wrapper.set_child(null);
            dialog.add_child(box);
        });
        dialog._dialog = box;
        // What the shell has set on the wrapper through the field.
        box.set_pivot_point(...wrapper.get_pivot_point());
        box.set_scale(...wrapper.get_scale());
        wrapper.clearMaterial();
        wrapper.destroy();
    }

    /**
     * A prompt has started to fade in. The shell has set the vignette under
     * it in the same call, with no animation of its own: the dim fades in
     * with the prompt.
     */
    _opened(modal) {
        if (!this._wrapped.has(modal.dialogLayout))
            return;
        modal._lightbox?.get_effect('radial')?.set({brightness: 1 - DIM, sharpness: 0});
        // A prompt that is kept (the run prompt) shrank at its last close.
        const card = this._wrapped.get(modal.dialogLayout).wrapper;
        card.remove_transition('scale-x');
        card.remove_transition('scale-y');
        card.set_scale(1, 1);
        this._addFingerprint(modal);
        // The fade starts once the first frame of the prompt is drawn, see
        // settle.js.
        holdTransitions(modal, ['opacity']);
    }

    /**
     * A prompt closes. After a fingerprint match it stays until the check
     * mark is drawn, with the input already given back. Then the shell's
     * close (closeShell) runs and its fade is made longer, and the card
     * shrinks a little as it fades.
     */
    _close(modal, closeShell) {
        const State = ModalDialog.State;
        if (modal._kelpHold)
            return;
        const hold = modal._kelpCloseHold ?? 0;
        modal._kelpCloseHold = 0;
        if (hold > 0 && (modal.state === State.OPENED || modal.state === State.OPENING)) {
            modal.popModal();
            modal._kelpHold = GLib.timeout_add(GLib.PRIORITY_DEFAULT, hold, () => {
                modal._kelpHold = 0;
                this._close(modal, closeShell);
                return GLib.SOURCE_REMOVE;
            });
            modal.connectObject('destroy', () => {
                if (modal._kelpHold)
                    GLib.source_remove(modal._kelpHold);
                modal._kelpHold = 0;
            }, this);
            return;
        }
        const closing = modal.state !== State.CLOSED && modal.state !== State.CLOSING;
        closeShell();
        const fade = modal.get_transition('opacity');
        if (!closing || !fade || !St.Settings.get().enable_animations)
            return;
        fade.set_duration(CLOSE_MS);
        fade.set_progress_mode(Clutter.AnimationMode.EASE_OUT_CUBIC);
        const card = this._wrapped.get(modal.dialogLayout)?.wrapper;
        if (!card)
            return;
        card.set_pivot_point(0.5, 0.5);
        card.ease({
            scale_x: CLOSE_SCALE,
            scale_y: CLOSE_SCALE,
            duration: CLOSE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    /**
     * The authentication prompt (ui/components/polkitAgent.js) asks for a
     * finger with a line of text from the login service, and shows the
     * password field only once the reader has given up. While that line
     * asks for a finger, the fingerprint icon of the lock screen is in the
     * place of the field, traced in (lib/fingerprint.js), and an error
     * about the finger traces it again. The prompt's signal handlers are
     * bound when it starts the service, so its lines are watched, not its
     * methods.
     */
    _addFingerprint(modal) {
        const entry = modal._passwordEntry;
        const info = modal._infoMessageLabel;
        const error = modal._errorMessageLabel;
        const box = entry?.get_parent();
        if (!box || !info || !error || modal._kelpFingerprint)
            return;
        const icon = new FingerprintIcon({
            style_class: 'kelp-dialog-fingerprint',
            x_align: Clutter.ActorAlign.CENTER,
        });
        modal._kelpFingerprint = icon;
        box.insert_child_below(icon, entry);
        const asks = text => /finger/i.test(text ?? '');
        const finger = label => label.visible && asks(label.text);
        // The line that asks for a finger is not shown while the icon is:
        // the icon asks. The shell shows and hides the line with show() and
        // hide(), which here only note what it wants, and sync() decides.
        let wanted = info.visible;
        info.show = () => {
            wanted = true;
            sync();
        };
        info.hide = () => {
            wanted = false;
            sync();
        };
        // The error that a finger did not match stays ERROR_HOLD_MS when
        // the shell hides it for the next request of a finger, which is not
        // written. Its show() and hide() are taken over in the same way.
        let errorWanted = error.visible;
        let errorHold = 0;
        const clearHold = () => {
            if (errorHold)
                GLib.source_remove(errorHold);
            errorHold = 0;
        };
        error.show = () => {
            errorWanted = true;
            clearHold();
            if (error.visible) {
                // Held: no notify::visible, so the miss is traced here,
                // and the text comes back if it was fading out.
                if (finger(error))
                    icon.retrace();
                if (rowOpen && row.opacity < 255)
                    easeRow({opacity: 255, duration: ROW_FADE_MS});
                return;
            }
            error.visible = true;
        };
        error.hide = () => {
            errorWanted = false;
            if (finger(error) && wanted && asks(info.text) && !entry.visible) {
                errorHold ||= GLib.timeout_add(GLib.PRIORITY_DEFAULT, ERROR_HOLD_MS, () => {
                    errorHold = 0;
                    fadeRowOut(() => {
                        if (!errorWanted)
                            error.visible = false;
                    });
                    return GLib.SOURCE_REMOVE;
                });
                return;
            }
            clearHold();
            error.visible = false;
        };
        icon.connect('destroy', clearHold);
        const sync = () => {
            // Asked for, or not matched and asked for again in a moment.
            const asked = wanted && asks(info.text);
            const shown = !entry.visible &&
                (asked || (icon.shown && finger(error)));
            icon.visible = shown;
            icon.setShown(shown);
            info.visible = wanted && !(asked && shown);
            syncRow(true);
        };
        // The shell keeps the row of the two messages at its height when
        // both are hidden, with an empty line that it shows in their place.
        // Here the row has no height then, and the empty line is not shown.
        const row = info.get_parent();
        const blank = modal._nullMessageLabel;
        if (blank) {
            blank.visible = false;
            blank.show = () => {};
        }
        let rowOpen = null;
        const animated = () => row.mapped && St.Settings.get().enable_animations;
        const easeRow = (params, then) => {
            for (const name of Object.keys(params))
                row.remove_transition(name);
            row.ease({
                ...params,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onStopped: finished => {
                    if (finished)
                        then?.();
                },
            });
        };
        /** The text of the row fades out, then done(). */
        const fadeRowOut = done => {
            if (!animated() || row.opacity === 0) {
                done();
                return;
            }
            easeRow({opacity: 0, duration: ROW_FADE_MS}, done);
        };
        const syncRow = animate => {
            const open = info.visible || error.visible;
            if (!row || open === rowOpen)
                return;
            rowOpen = open;
            const from = row.height;
            row.remove_all_transitions();
            row.clip_to_allocation = true;
            row.set_height(-1);
            const [, natural] = row.get_preferred_height(row.width);
            if (!animate || !animated()) {
                row.set_height(open ? -1 : 0);
                row.opacity = 255;
                return;
            }
            row.set_height(from);
            if (open) {
                // Open: it grows with nothing drawn, then the text fades in.
                if (from < natural)
                    row.opacity = 0;
                easeRow({height: natural, duration: ROW_MS}, () => {
                    row.set_height(-1);
                    easeRow({opacity: 255, duration: ROW_FADE_MS});
                });
            } else {
                // What it showed is hidden already, or faded out first.
                row.opacity = 0;
                easeRow({height: 0, duration: ROW_MS});
            }
        };
        // A match: the prompt is done and not dismissed, and closes next
        // (_close()) once the check mark is drawn. The shell's agent closes
        // the prompt from its own handler of 'done', which was connected
        // first, so the check mark starts before the signal.
        const emitDone = modal._emitDone;
        if (typeof emitDone === 'function') {
            modal._emitDone = function (dismissed, ...rest) {
                if (!dismissed && !this._doneEmitted && icon.shown)
                    this._kelpCloseHold = icon.succeed();
                return emitDone.call(this, dismissed, ...rest);
            };
        }
        info.connectObject('notify::text', sync, icon);
        entry.connectObject('notify::visible', sync, icon);
        error.connectObject('notify::visible', () => {
            if (finger(error))
                icon.retrace();
            sync();
        }, 'notify::text', () => {
            if (finger(error))
                icon.retrace();
        }, icon);
        sync();
        rowOpen = null;
        syncRow(false);
    }
}
