// SPDX-License-Identifier: GPL-3.0-or-later

// Blank Screen: the monitors go black and their displays off, with no lock.
// The first key, click or move of the pointer turns them on again and shows
// the desktop as it was. That input goes to nothing.
//
// The shell's own way to blank (org.gnome.ScreenSaver SetActive) brings the
// lock screen down and takes it away again on input, which looks like a
// lock that needed no password. Here there is no lock screen at all.
//
// The displays are turned off through Mutter's PowerSaveMode on D-Bus, as
// gnome-settings-daemon does it. Mutter does not turn them on again by
// itself, so this does at the first input. The session goes on counting
// the time without input meanwhile: when it is idle for the time set in
// Settings, the shell locks as it would have, over this.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

// The fade to black, in ms, and the wait after it before the displays go
// off: a display that turns off at once looks like a crash.
const FADE_MS = 300;
const OFF_AFTER_MS = 200;
// The black goes away this fast once the displays are on again.
const WAKE_MS = 150;
// Input in this time after the start does not wake: the click on Blank
// Screen itself, and the hand that leaves the touchpad after it.
const SETTLE_MS = 600;

// org.gnome.Mutter.DisplayConfig PowerSaveMode: 0 on, 3 off.
const POWER_ON = 0;
const POWER_OFF = 3;

/**
 * The power menu of the shell's quick settings: the item with Suspend,
 * Restart, ... Control Center (lib/control.js) shows its rows as a page.
 */
function findPowerMenu(actor) {
    if (actor._systemActions && actor.menu?.addMenuItem)
        return actor.menu;
    for (const child of actor.get_children?.() ?? []) {
        const menu = findPowerMenu(child);
        if (menu)
            return menu;
    }
    return null;
}

export class Blank {
    constructor() {
        this._cover = null;
        this._grab = null;
        this._watch = 0;
        this._timers = new Set();
        this._monitor = global.backend.get_core_idle_monitor();
        this._item = null;
        this._itemTries = 0;
        this._itemId = 0;
    }

    get active() {
        return !!this._cover;
    }

    enable() {
        this._addItem();
        // A lock comes over the black and takes it away: the lock screen
        // has its own fade to black and turns the displays off itself.
        Main.screenShield?.connectObject('locked-changed', () => {
            if (Main.screenShield.locked)
                this.end(false);
        }, this);
    }

    disable() {
        Main.screenShield?.disconnectObject(this);
        if (this._itemId)
            GLib.source_remove(this._itemId);
        this._itemId = 0;
        this._item?.destroy();
        this._item = null;
        this.end(false);
    }

    /**
     * Blank Screen first in the power menu of quick settings. The shell
     * makes that menu after its own startup, so it is looked for again for
     * a while.
     */
    _addItem() {
        this._itemId = 0;
        const box = Main.panel.statusArea.quickSettings?.menu?.box;
        const menu = box ? findPowerMenu(box) : null;
        if (!menu) {
            if (++this._itemTries <= 10) {
                this._itemId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
                    this._addItem();
                    return GLib.SOURCE_REMOVE;
                });
            }
            return;
        }
        this._item = new PopupMenu.PopupMenuItem('Blank Screen');
        // The popup closes first (lib/tweaks.js makes closeQuickSettings()
        // work without the top bar): it is not left under the black.
        this._item.connect('activate', () => {
            Main.panel.closeQuickSettings();
            this.start();
        });
        menu.addMenuItem(this._item, 0);
    }

    start() {
        if (this._cover || Main.screenShield?.locked)
            return;
        const cover = new St.Widget({
            style_class: 'kelp-blank',
            reactive: true,
            can_focus: true,
            opacity: 0,
        });
        cover.add_constraint(new Clutter.BindConstraint({
            source: global.stage, coordinate: Clutter.BindCoordinate.ALL,
        }));
        // Over everything the shell draws, the cursor aside.
        Main.uiGroup.add_child(cover);
        Main.uiGroup.set_child_above_sibling(cover, null);
        this._cover = cover;
        // Keys and clicks come here while it is up, and not to a window.
        this._grab = Main.pushModal(cover, {actionMode: Shell.ActionMode.NONE});
        cover.grab_key_focus();
        for (const signal of ['key-press-event', 'button-press-event', 'touch-event', 'scroll-event'])
            cover.connect(signal, () => Clutter.EVENT_STOP);
        cover.connect('key-press-event', () => {
            this.end(true);
            return Clutter.EVENT_STOP;
        });
        cover.connect('button-press-event', () => {
            this.end(true);
            return Clutter.EVENT_STOP;
        });
        // No pointer on the black. It comes back with the desktop.
        global.backend.get_cursor_tracker().inhibit_cursor_visibility();
        this._cursorHidden = true;
        cover.ease({
            opacity: 255,
            duration: FADE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => this._later(OFF_AFTER_MS, () => this._setPower(POWER_OFF)),
        });
        // A move of the pointer wakes too, after the input that started it.
        this._later(SETTLE_MS, () => {
            this._watch = this._monitor.add_user_active_watch(() => {
                this._watch = 0;
                this.end(true);
            });
        });
    }

    /** The displays on and the black away. animate: a short fade. */
    end(animate) {
        const cover = this._cover;
        if (!cover)
            return;
        this._cover = null;
        for (const id of this._timers)
            GLib.source_remove(id);
        this._timers.clear();
        if (this._watch)
            this._monitor.remove_watch(this._watch);
        this._watch = 0;
        if (this._grab)
            Main.popModal(this._grab);
        this._grab = null;
        this._setPower(POWER_ON);
        if (this._cursorHidden)
            global.backend.get_cursor_tracker().uninhibit_cursor_visibility();
        this._cursorHidden = false;
        cover.reactive = false;
        cover.remove_all_transitions();
        if (!animate || !St.Settings.get().enable_animations) {
            cover.destroy();
            return;
        }
        cover.ease({
            opacity: 0,
            duration: WAKE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => cover.destroy(),
        });
    }

    _later(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timers.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._timers.add(id);
    }

    /**
     * Mutter's PowerSaveMode. Asynchronous: the property belongs to this
     * same process, which a blocking call would wait for forever.
     */
    _setPower(mode) {
        Gio.DBus.session.call(
            'org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
            'org.freedesktop.DBus.Properties', 'Set',
            new GLib.Variant('(ssv)', [
                'org.gnome.Mutter.DisplayConfig', 'PowerSaveMode', new GLib.Variant('i', mode),
            ]),
            null, Gio.DBusCallFlags.NONE, -1, null, (connection, result) => {
                try {
                    connection.call_finish(result);
                } catch (e) {
                    console.warn(`kelpshell: blank screen, display power: ${e.message}`);
                }
            });
    }
}
