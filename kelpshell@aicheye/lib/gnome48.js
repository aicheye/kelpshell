// SPDX-License-Identifier: GPL-3.0-or-later

// What GNOME 48 lacks of GNOME 49, see lib/compat.js.

// In a method given to a class `this` is the object it is called on.
/* eslint-disable no-invalid-this */

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {BrightnessManager} from './gsdbrightness.js';
import {logicalMonitors} from './edid.js';

/**
 * A press on an actor, followed until it is let go: what the two gestures
 * below have in common. Clutter sends the moves of a held button or finger
 * to the actor that was pressed.
 */
const Press = GObject.registerClass(
class KelpPress extends Clutter.Action {
    vfunc_set_actor(actor) {
        this.actor?.disconnectObject(this);
        this._held = null;
        const Type = Clutter.EventType;
        actor?.connectObject('event', (_a, event) => {
            const type = event.type();
            const finger = event.get_event_sequence()?.get_slot() ?? null;
            if (!this.enabled)
                return Clutter.EVENT_PROPAGATE;
            if (!this._held && (type === Type.TOUCH_BEGIN ||
                type === Type.BUTTON_PRESS && event.get_button() === Clutter.BUTTON_PRIMARY)) {
                this._held = {finger};
                this._at(event);
                this._pressed();
            } else if (this._held && this._held.finger === finger) {
                if (type === Type.MOTION || type === Type.TOUCH_UPDATE) {
                    this._at(event);
                    this._moved();
                } else if (type === Type.TOUCH_END || type === Type.TOUCH_CANCEL ||
                    type === Type.BUTTON_RELEASE && event.get_button() === Clutter.BUTTON_PRIMARY) {
                    this._at(event);
                    this._held = null;
                    this._released(type !== Type.TOUCH_CANCEL);
                }
            }
            return Clutter.EVENT_PROPAGATE;
        }, this);
        super.vfunc_set_actor(actor);
    }

    _at(event) {
        const [x, y] = event.get_coords();
        this._point = {x, y};
    }

    _pressed() {}
    _moved() {}
    _released(_done) {}
});

const PanGesture = GObject.registerClass({
    Signals: {'recognize': {}, 'pan-update': {}, 'end': {}},
}, class KelpPanGesture extends Press {
    // The core asks for a threshold of 0: a press is a pan.
    set_begin_threshold(_px) {}

    get_centroid_abs() {
        return this._point;
    }

    _pressed() {
        this.emit('recognize');
    }

    _moved() {
        this.emit('pan-update');
    }

    _released() {
        this.emit('end');
    }
});

const ClickGesture = GObject.registerClass({
    Signals: {'recognize': {}},
}, class KelpClickGesture extends Press {
    get_coords_abs() {
        return this._point;
    }

    _released(done) {
        if (done)
            this.emit('recognize');
    }
});

const nameOf = icon => String(icon?.to_string?.() ?? '');

/**
 * The popups of the shell: 48 has show(monitor, icon, label, level, max),
 * with -1 for every monitor, and 49 has show(icon, label, levels), showOne()
 * and showAll(). The core gets the later ones, and may put its own in their
 * place; what the shell itself calls is turned into them.
 */
function patchOsd({define, shell}) {
    const osd = Main.osdWindowManager;
    const showWindow = (i, icon, label, {level, maxLevel}) =>
        osd._showOsdWindow(i, icon, label, level, maxLevel);
    const made = new WeakSet();
    const both = fn => {
        if (made.has(fn))
            return fn;
        function show(first, ...rest) {
            if (typeof first !== 'number')
                return fn.call(this, first, ...rest);
            const [icon, label, level, maxLevel] = rest;
            // The settings daemon has changed the brightness, for a key.
            if (nameOf(icon).includes('display-brightness') && shell.brightnessManager.keyPressed(level))
                return undefined;
            return first < 0
                ? this.showAll(icon, label, level, maxLevel)
                : this.showOne(first, icon, label, level, maxLevel);
        }
        made.add(show);
        return show;
    };
    let current = both((icon, label, levels) => osd._osdWindows.forEach((window, i) => {
        if (levels[i])
            showWindow(i, icon, label, levels[i]);
        else
            window.cancel();
    }));
    define(osd, 'show', {get: () => current, set: fn => (current = both(fn))});
    define(osd, 'showOne', {
        writable: true,
        value(monitor, icon, label, level, maxLevel) {
            this.show(icon, label, {[monitor]: {level, maxLevel}});
        },
    });
    define(osd, 'showAll', {
        writable: true,
        value(icon, label, level, maxLevel) {
            osd._osdWindows.forEach((_w, i) => showWindow(i, icon, label, {level, maxLevel}));
        },
    });
}

export function patch(tools) {
    const {fill, wrap, shell, onUndo} = tools;
    fill(Clutter, {PanGesture, ClickGesture});

    const {BOTH} = Meta.MaximizeFlags;
    const {maximize, unmaximize} = Meta.Window.prototype;
    fill(Meta.Window.prototype, {
        get_maximize_flags() {
            return this.get_maximized();
        },
        is_maximized() {
            return this.get_maximized() === BOTH;
        },
        set_maximize_flags(flags) {
            maximize.call(this, flags);
        },
        set_unmaximize_flags(flags) {
            unmaximize.call(this, flags);
        },
    });
    for (const name of ['maximize', 'unmaximize']) {
        wrap(Meta.Window.prototype, name, original => function (flags = BOTH) {
            original.call(this, flags);
        });
    }

    // What 49 calls a sprite is a device and, for a finger, a sequence.
    fill(Clutter.Backend.prototype, {
        get_sprite: (_stage, event) =>
            ({device: event.get_device(), sequence: event.get_event_sequence()}),
        get_pointer_sprite() {
            return {device: this.get_default_seat().get_pointer(), sequence: null};
        },
    });
    wrap(Meta.Window.prototype, 'begin_grab_op', original => function (op, ...rest) {
        const [sprite, time, point] = rest;
        return rest.length === 3
            ? original.call(this, op, sprite.device, sprite.sequence, time, point)
            : original.call(this, op, ...rest);
    });

    let hidden = 0;
    fill(Meta.CursorTracker.prototype, {
        inhibit_cursor_visibility() {
            if (++hidden === 1)
                this.set_pointer_visible(false);
        },
        uninhibit_cursor_visibility() {
            if (--hidden === 0)
                this.set_pointer_visible(true);
        },
    });

    fill(Meta.MonitorManager.prototype, {get_logical_monitors: logicalMonitors});

    const brightness = new BrightnessManager();
    shell.brightnessManager = brightness;
    onUndo(() => brightness.destroy());
    patchOsd(tools);
}
