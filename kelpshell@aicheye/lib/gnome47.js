// SPDX-License-Identifier: GPL-3.0-or-later

// What GNOME 47 lacks of GNOME 48, see lib/compat.js.

// In a method given to a class `this` is the object it is called on.
/* eslint-disable no-invalid-this */

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {loadInterfaceXML} from 'resource:///org/gnome/shell/misc/fileUtils.js';
import * as Mpris from 'resource:///org/gnome/shell/ui/mpris.js';

import {loadNative, nativeObject} from './native.js';

const MPRIS = 'org.mpris.MediaPlayer2.';
const BusProxy = Gio.DBusProxy.makeProxyWrapper(loadInterfaceXML('org.freedesktop.DBus'));

/** The media players of the session, as the shell has them from 48 on. */
const MprisSource = GObject.registerClass({
    Signals: {
        'player-added': {param_types: [GObject.TYPE_JSOBJECT]},
        'player-removed': {param_types: [GObject.TYPE_JSOBJECT]},
    },
}, class KelpMprisSource extends GObject.Object {
    _init() {
        super._init();
        this._players = new Map();   // bus name -> Mpris.MprisPlayer
        this._bus = new BusProxy(Gio.DBus.session, 'org.freedesktop.DBus', '/org/freedesktop/DBus',
            () => this._start().catch(e => console.warn(`kelpshell: media players: ${e.message}`)));
    }

    get players() {
        return [...this._players.values()];
    }

    async _start() {
        this._bus.connectSignal('NameOwnerChanged', (_p, _s, [name, before, after]) => {
            if (!name.startsWith(MPRIS))
                return;
            const player = this._players.get(name);
            if (before && player) {
                this._players.delete(name);
                this.emit('player-removed', player);
            }
            if (after)
                this._add(name);
        });
        const [names] = await this._bus.ListNamesAsync();
        names.filter(name => name.startsWith(MPRIS)).forEach(name => this._add(name));
    }

    _add(name) {
        if (this._players.has(name))
            return;
        const player = new Mpris.MprisPlayer(name);
        this._players.set(name, player);
        // GNOME 47 calls a player that can play visible.
        Object.defineProperty(player, 'canPlay', {get: () => player._visible});
        player.connect('show', () => this.emit('player-added', player));
        player.connect('hide', () => this.emit('player-removed', player));
    }
});

/**
 * The signal in which a new window is given its first place and size, before
 * it draws. native/configure.c finds that moment; without it the window is
 * given both once it is shown, as every X11 window.
 */
function patchConfigure({wrap, path, onUndo}) {
    loadNative(path, 'configure');
    const native = nativeObject('KelpConfigure');
    const handlers = new Map();   // window -> Map: tracked object -> handler
    native?.connect('configure', (_n, win, fullscreen) => {
        const size = [0, 0];
        const config = {
            get_is_initial: () => true,
            get_is_fullscreen: () => fullscreen,
            get_maximize_flags: () => Meta.MaximizeFlags.NONE,
            set_maximize_flags() {},
            // It has its place once it is shown.
            set_position() {},
            set_size: (...to) => size.splice(0, 2, ...to),
        };
        for (const handler of [...handlers.get(win)?.values() ?? []])
            handler(win, config);
        // One number back: a signal returns a single value.
        return size[0] * 65536 + size[1];
    });
    onUndo(() => native?.run_dispose());
    // connectObject('configure', handler, ..., object), as for a signal.
    const proto = Meta.Window.prototype;
    wrap(proto, 'connectObject', original => function (...args) {
        const at = args.indexOf('configure');
        if (at >= 0) {
            const tracker = args.at(-1);
            const [, handler] = args.splice(at, 2);
            if (!handlers.has(this)) {
                handlers.set(this, new Map());
                original.call(this, 'unmanaged', () => handlers.delete(this), handlers);
            }
            handlers.get(this).set(tracker, handler);
        }
        return original.apply(this, args);
    });
    wrap(proto, 'disconnectObject', original => function (tracker) {
        handlers.get(this)?.delete(tracker);
        return original.call(this, tracker);
    });
}

export function patch(tools) {
    const {define, fill, wrap, shell} = tools;
    fill(Meta.Compositor.prototype, {
        disable_unredirect: () => Meta.disable_unredirect_for_display(global.display),
        enable_unredirect: () => Meta.enable_unredirect_for_display(global.display),
    });
    fill(Meta.Backend.prototype, {
        get_cursor_tracker: () => Meta.CursorTracker.get_for_display(global.display),
    });
    const {Cursor} = Meta;
    fill(Cursor, {
        POINTER: Cursor.POINTING_HAND, TEXT: Cursor.IBEAM,
        N_RESIZE: Cursor.NORTH_RESIZE, E_RESIZE: Cursor.EAST_RESIZE,
        S_RESIZE: Cursor.SOUTH_RESIZE, W_RESIZE: Cursor.WEST_RESIZE,
    });
    fill(Clutter, {
        add_debug_flags: Meta.add_clutter_debug_flags,
        remove_debug_flags: Meta.remove_clutter_debug_flags,
    });

    // St.BoxLayout has vertical, and no orientation.
    const {VERTICAL, HORIZONTAL} = Clutter.Orientation;
    const box = St.BoxLayout.prototype;
    fill(box, {
        get orientation() {
            return this.vertical ? VERTICAL : HORIZONTAL;
        },
        set orientation(orientation) {
            this.vertical = orientation === VERTICAL;
        },
    });
    const init = box._init;
    define(box, '_init', {
        writable: true,
        value(params = {}, ...rest) {
            const {orientation, ...others} = params;
            if (orientation !== undefined)
                others.vertical = orientation === VERTICAL;
            return init.call(this, others, ...rest);
        },
    });

    // A picture of bytes takes no Cogl context.
    const {set_bytes: setBytes} = St.ImageContent.prototype;
    wrap(St.ImageContent.prototype, 'set_bytes', () => function (context, ...rest) {
        return context instanceof Cogl.Context
            ? setBytes.apply(this, rest) : setBytes.call(this, context, ...rest);
    });

    shell.MprisSource = MprisSource;
    patchConfigure(tools);
}
