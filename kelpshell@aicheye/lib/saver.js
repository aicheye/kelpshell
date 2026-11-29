// SPDX-License-Identifier: GPL-3.0-or-later

// Less drawing in the power saver profile.
//
// While the power profile is power-saver (power-profiles-daemon, or
// tuned-ppd on Fedora; GNOME turns it on by itself at UPower's low battery
// level with org.gnome.settings-daemon.plugins.power
// power-saver-profile-on-low-battery):
//
//   - theme.liveBlur is off unless powerSaver.liveBlur is true. Each frame a
//     window draws under the sidebar is then drawn once, and not a second
//     time into the blurred picture and the cards that show it
//     (lib/glass.js). The cards show the material and the windows under
//     them are darkened, as with theme.liveBlur false.
//   - Animations take powerSaver.animationTime of their time: the eases of
//     the shell and of Kelpshell through St's slow-down factor, which
//     Clutter durations are multiplied by (adjustAnimationTime in
//     misc/animationUtils.js), and the springs of lib/spring.js through an
//     omega divided by it. An animation then draws that share of its
//     frames.
//
// Swipes follow the fingers and are not changed.

import Gio from 'gi://Gio';
import St from 'gi://St';

const BUS_NAME = 'org.freedesktop.UPower.PowerProfiles';
const OBJECT_PATH = '/org/freedesktop/UPower/PowerProfiles';

let active = false;
let animationTime = 1;

/** Whether the cards blur the windows under them now. */
export function liveBlurOn(values) {
    if (values.theme.liveBlur !== true)
        return false;
    return !active || values.powerSaver?.liveBlur === true;
}

/** The share of their time that the springs take now. */
export function springTime() {
    return active ? animationTime : 1;
}

export class PowerSaver {
    /** onChange: called after the profile went to or from power-saver. */
    constructor(config, onChange) {
        this._config = config;
        this._onChange = onChange;
        this._factor = null;   // St's slow-down factor before this changed it
    }

    enable() {
        this._cancellable = new Gio.Cancellable();
        Gio.DBusProxy.new_for_bus(
            Gio.BusType.SYSTEM, Gio.DBusProxyFlags.GET_INVALIDATED_PROPERTIES, null,
            BUS_NAME, OBJECT_PATH, BUS_NAME, this._cancellable, (_source, result) => {
                try {
                    this._proxy = Gio.DBusProxy.new_for_bus_finish(result);
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn(`kelpshell: power profiles: ${e.message}`);
                    return;
                }
                this._proxy.connectObject('g-properties-changed', () => this.sync(), this);
                this.sync();
            });
    }

    disable() {
        this._cancellable?.cancel();
        this._cancellable = null;
        this._proxy?.disconnectObject(this);
        this._proxy = null;
        this._onChange = null;
        this._set(false);
    }

    /** Read the profile and the config again. */
    sync() {
        const profile = this._proxy?.get_cached_property('ActiveProfile')?.unpack();
        const share = Number(this._config.values.powerSaver?.animationTime);
        animationTime = Number.isFinite(share) ? Math.max(0.1, Math.min(1, share)) : 0.6;
        this._set(profile === 'power-saver');
    }

    _set(on) {
        const settings = St.Settings.get();
        if (this._factor !== null) {
            settings.slow_down_factor = this._factor;
            this._factor = null;
        }
        if (on && animationTime !== 1) {
            this._factor = settings.slow_down_factor;
            settings.slow_down_factor = this._factor * animationTime;
        }
        if (on === active)
            return;
        active = on;
        this._onChange?.();
    }
}
