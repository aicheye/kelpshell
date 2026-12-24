// SPDX-License-Identifier: GPL-3.0-or-later

// What GNOME 50 lacks of GNOME 51, see lib/compat.js.

// In a method given to a class `this` is the object it is called on.
/* eslint-disable no-invalid-this */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

const FINGERPRINT = 'gdm-fingerprint';

export function patch({fill, wrap, shell, whenLoaded, onUndo}) {
    fill(Meta.MaximizeFlags, {NONE: 0});
    fill(St.ButtonMask, {
        PRIMARY: St.ButtonMask.ONE, MIDDLE: St.ButtonMask.TWO, SECONDARY: St.ButtonMask.THREE,
    });

    // GNOME 51 asks about a window that wants to open maximized before it is,
    // see Tiling._onConfigure(). Here it is maximized first, and Mutter says
    // of a maximized window that it cannot be resized, so it would not be
    // tiled. While it opens it can be: Tiling._track() then takes it.
    if (Meta.WindowConfig) {
        fill(Meta.WindowConfig.prototype, {
            get_maximize_flags: () => Meta.MaximizeFlags.NONE,
            set_maximize_flags() {},
        });
    }
    const opening = new Set();
    const created = global.display.connect('window-created', (_d, win) => {
        opening.add(win);
        const done = () => {
            win.disconnectObject(opening);
            opening.delete(win);
        };
        // After the core has taken it.
        win.connectObject('shown', () => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            if (opening.has(win))
                done();
            return GLib.SOURCE_REMOVE;
        }), 'unmanaged', done, opening);
    });
    onUndo(() => {
        global.display.disconnect(created);
        opening.forEach(win => win.disconnectObject(opening));
    });
    wrap(Meta.Window.prototype, 'allows_resize', original => function () {
        return original.call(this) ||
            opening.has(this) && !this.is_fullscreen() && this.is_maximized() && this.can_maximize();
    });

    // GNOME 50 has the setting, and older ones have none.
    fill(St, {ReducedMotion: {NO_PREFERENCE: 0, REDUCE: 1}});
    const interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const has = interfaceSettings.settings_schema.has_key('reduced-motion');
    fill(St.Settings.prototype, {
        get reduced_motion() {
            return has ? interfaceSettings.get_enum('reduced-motion') : St.ReducedMotion.NO_PREFERENCE;
        },
    });

    // The login: one class does what 51 has AuthServices, a fingerprint
    // manager and the icons in the corner of the lock screen for. Its
    // messages come as (service, message, type) and not as one object.
    whenLoaded('gdm/util.js', ({ShellUserVerifier, MessageType}) => {
        const proto = ShellUserVerifier.prototype;
        for (const name of ['_queueMessage', '_queuePriorityMessage']) {
            wrap(proto, name, original => function (first, ...rest) {
                return first && typeof first === 'object'
                    ? original.call(this, first.serviceName, first.message, first.messageType)
                    : original.call(this, first, ...rest);
            });
        }
        // Called with (client, service).
        const services = {_onVerificationComplete() {}};
        wrap(proto, '_onVerificationComplete', original => function (...args) {
            services._onVerificationComplete(args[1]);
            return original.apply(this, args);
        });
        // The reader waits for a finger while its service is active.
        const methods = new St.Widget();
        const sync = verifier => {
            const waits = !!verifier._activeServices?.has(FINGERPRINT);
            if (waits === methods.get_n_children() > 0)
                return;
            if (waits)
                methods.add_child(new St.Icon({icon_name: 'fingerprint-symbolic'}));
            else
                methods.destroy_all_children();
        };
        for (const name of ['_onConversationStarted', '_onConversationStopped', '_clearUserVerifier',
            '_startService', '_onReset', 'clear', 'cancel']) {
            if (typeof proto[name] !== 'function')
                continue;
            wrap(proto, name, original => function (...args) {
                const result = original.apply(this, args);
                const after = () => sync(this);
                after();
                result?.then?.(after, after);
                return result;
            });
        }
        shell.login = {
            MessageType,
            services,
            named: hook => (serviceName, message, messageType) => hook({serviceName, message, messageType}),
            // Has the signal verification-complete, before the prompt acts on it.
            completes: prompt => prompt._userVerifier,
            methodsOf: () => methods,
        };
        onUndo(() => {
            shell.login = null;
            methods.destroy();
        });
    });
}
