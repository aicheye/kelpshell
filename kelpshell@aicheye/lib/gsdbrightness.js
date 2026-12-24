// SPDX-License-Identifier: GPL-3.0-or-later

// The brightness of the laptop's screen before GNOME 49.
//
// GNOME 49 moved it from the settings daemon into the shell, as
// Main.brightnessManager. This has the part of that object the core uses
// (lib/ddc.js, lib/control.js), over the daemon's D-Bus interface.

import Gio from 'gi://Gio';
import GObject from 'gi://GObject';

import {loadInterfaceXML} from 'resource:///org/gnome/shell/misc/fileUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {builtInName} from './edid.js';

const Scale = GObject.registerClass({
    Properties: {
        'value': GObject.ParamSpec.double('value', null, null, GObject.ParamFlags.READWRITE, 0, 1, 1),
    },
}, class KelpBrightnessScale extends GObject.Object {
    _init(write) {
        super._init();
        this._value = 1;
        this._write = write;
        this.name = builtInName();
    }

    get value() {
        return this._value;
    }

    set value(value) {
        value = Math.max(0, Math.min(1, value));
        if (this.take(value))
            this._write(value);
    }

    /** The daemon has this value. True when it is another one than before. */
    take(value) {
        if (Math.abs(value - this._value) < 0.001)
            return false;
        this._value = value;
        this.notify('value');
        return true;
    }
});

export const BrightnessManager = GObject.registerClass({
    Signals: {'changed': {}},
}, class KelpBrightnessManager extends GObject.Object {
    _init() {
        super._init();
        this.globalScale = null;
        this._cancellable = new Gio.Cancellable();
        // Not at the top: a later GNOME does not have the interface.
        const Proxy = Gio.DBusProxy.makeProxyWrapper(
            loadInterfaceXML('org.gnome.SettingsDaemon.Power.Screen'));
        this._proxy = new Proxy(Gio.DBus.session, 'org.gnome.SettingsDaemon.Power',
            '/org/gnome/SettingsDaemon/Power', (_proxy, error) => {
                if (error || !this._proxy)
                    return;
                this._proxy.connectObject('g-properties-changed', () => this._sync(), this);
                this._sync();
            }, this._cancellable);
    }

    get scales() {
        return this.globalScale ? [this.globalScale] : [];
    }

    _sync() {
        // -1 with no backlight.
        const percent = this._proxy.Brightness;
        const has = Number.isInteger(percent) && percent >= 0;
        if (has !== !!this.globalScale) {
            this.globalScale = has ? new Scale(value => {
                this._proxy.Brightness = Math.round(value * 100);
                this._showOSD(this.scales);
            }) : null;
            this.globalScale?.take(percent / 100);
            this.emit('changed');
        } else if (has && Math.round(this.globalScale.value * 100) !== percent) {
            this.globalScale.take(percent / 100);
        }
    }

    /** The daemon's popup for a brightness key, level 0 to 1. False when it is not of this screen. */
    keyPressed(level) {
        if (!this.globalScale)
            return false;
        this.globalScale.take(level);
        this._showOSD(this.scales);
        return true;
    }

    _showOSD([scale]) {
        Main.osdWindowManager.showOne(Main.layoutManager.primaryIndex,
            Gio.Icon.new_for_string('display-brightness-symbolic'), null, scale.value);
    }

    destroy() {
        this._cancellable.cancel();
        this._proxy.disconnectObject(this);
        this._proxy = null;
    }
});
