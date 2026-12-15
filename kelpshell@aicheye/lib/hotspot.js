// SPDX-License-Identifier: GPL-3.0-or-later

// A Wi-Fi network that is a phone's hotspot shows the hotspot icon in
// place of the signal bars: in the status row, on the Wi-Fi tile and in the
// list of networks, as macOS does for an iPhone.
//
// An iPhone's Personal Hotspot puts Apple's vendor element (OUI 00:17:f2)
// of type 6 in its beacons. NetworkManager does not pass elements on, so
// they are read from the kernel's scan results with `iw dev IFACE scan
// dump`, which needs no privileges, after each scan. An Android hotspot
// sends ANDROID_METERED in its DHCP lease, and NetworkManager then guesses
// the connection metered; that is known only once connected.
//
// The shell's network objects give their icon by name, so the getters of
// the Wi-Fi device item and of a network are wrapped on their prototypes.
// The icon is Apple's personalhotspot symbol where dev/sf-symbols.sh
// installed it in ~/.local/share/icons, else Adwaita's hotspot icon.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import NM from 'gi://NM';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const APPLE = 'kelp-hotspot-symbolic';
const ADWAITA = 'network-wireless-hotspot-symbolic';
// The shell's names of a connected network that the hotspot icon replaces.
const REPLACED = /^network-wireless-(signal-|no-route)/;
// Scans come in bursts while the Wi-Fi page is shown.
const READ_DELAY_MS = 500;
const BIND_TRIES = 10;

/** The BSSIDs, lowercase, of the iPhone hotspots in `iw scan dump -u` output. */
function appleHotspots(text) {
    const found = new Set();
    let bssid = null;
    for (const line of text.split('\n')) {
        const head = /^BSS ([0-9a-f:]{17})/i.exec(line);
        if (head)
            bssid = head[1].toLowerCase();
        else if (bssid && /Vendor specific: OUI 00:17:f2, data: 06\b/i.test(line))
            found.add(bssid);
    }
    return found;
}

export class Hotspots {
    constructor() {
        this._phones = new Set();
        this._devices = new Set();
        this._patched = [];
        this._readId = 0;
        this._bindId = 0;
        this._tries = 0;
        this._cancellable = new Gio.Cancellable();
        this._iw = GLib.find_program_in_path('iw');
        this._theme = new St.IconTheme();
        this._bind();
    }

    /** The icon name: Apple's symbol when installed. */
    get _icon() {
        this._theme.rescan_if_needed();
        return this._theme.has_icon(APPLE) ? APPLE : ADWAITA;
    }

    _isPhone(ap) {
        return !!ap?.bssid && this._phones.has(ap.bssid.toLowerCase());
    }

    /** Whether a Wi-Fi device's connection goes through a phone. */
    _deviceOnPhone(device) {
        return this._isPhone(device.active_access_point) ||
            device.metered === NM.Metered.GUESS_YES;
    }

    /**
     * Wrap the shell's getters, once the network indicator has its Wi-Fi
     * item and a network: both are made after the shell's startup.
     */
    _bind() {
        this._bindId = 0;
        const toggle = Main.panel.statusArea.quickSettings?._network?._wirelessToggle ?? null;
        const items = [...toggle?._items?.values() ?? []];
        const item = items[0] ?? null;
        const network = items.flatMap(i => i._networks ?? [])[0] ?? null;
        if (!item || !network) {
            if (++this._tries <= BIND_TRIES)
                this._bindId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => this._bind());
            return GLib.SOURCE_REMOVE;
        }
        this._wrap(Object.getPrototypeOf(item), (self, name) =>
            !self.is_hotspot && REPLACED.test(name ?? '') && this._deviceOnPhone(self._device)
                ? this._icon : name);
        this._wrap(Object.getPrototypeOf(network), (self, name) => {
            if (!(name ?? '').startsWith('network-wireless-signal-'))
                return name;
            const phone = [...self._accessPoints].some(ap => this._isPhone(ap)) ||
                (self.is_active && self._device.metered === NM.Metered.GUESS_YES);
            return phone ? this._icon : name;
        });
        this._toggle = toggle;
        this._watchDevices();
        this._read();
        return GLib.SOURCE_REMOVE;
    }

    /** Pass the icon_name getter of proto through pick(object, name). */
    _wrap(proto, pick) {
        const own = Object.getOwnPropertyDescriptor(proto, 'icon_name');
        if (!own?.get)
            return;
        Object.defineProperty(proto, 'icon_name', {
            ...own,
            get() {
                return pick(this, own.get.call(this));
            },
        });
        this._patched.push([proto, own]);
    }

    _watchDevices() {
        for (const item of this._toggle._items.values()) {
            const device = item._device;
            if (!device || this._devices.has(device))
                continue;
            this._devices.add(device);
            device.connectObject(
                'notify::last-scan', () => this._readSoon(),
                'notify::active-access-point', () => this._readSoon(),
                'notify::metered', () => this._refresh(),
                this);
        }
    }

    _readSoon() {
        if (this._readId)
            return;
        this._readId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, READ_DELAY_MS, () => {
            this._readId = 0;
            this._read();
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Read the beacons of every Wi-Fi device's last scan. */
    async _read() {
        this._watchDevices();
        if (!this._iw) {
            this._refresh();
            return;
        }
        const dumps = await Promise.all([...this._devices].map(device => this._dump(device.get_iface())))
            .catch(() => null);
        if (dumps === null || this._cancellable.is_cancelled())
            return;
        const phones = new Set(dumps.flatMap(text => [...appleHotspots(text)]));
        const changed = phones.size !== this._phones.size || [...phones].some(b => !this._phones.has(b));
        this._phones = phones;
        if (changed)
            this._refresh();
    }

    /** The output of `iw dev IFACE scan dump -u`, '' for no iface. */
    _dump(iface) {
        if (!iface)
            return Promise.resolve('');
        return new Promise((resolve, reject) => {
            const proc = Gio.Subprocess.new([this._iw, 'dev', iface, 'scan', 'dump', '-u'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.communicate_utf8_async(null, this._cancellable, (_p, result) => {
                try {
                    const [, out] = proc.communicate_utf8_finish(result);
                    resolve(out ?? '');
                } catch (e) {
                    reject(e);
                }
            });
        });
    }

    /** Make the shell read the icons again. */
    _refresh() {
        for (const item of this._toggle?._items?.values() ?? []) {
            item.notify('icon-name');
            for (const network of item._networks ?? [])
                network.notify('icon-name');
        }
    }

    destroy() {
        this._cancellable.cancel();
        if (this._readId)
            GLib.source_remove(this._readId);
        if (this._bindId)
            GLib.source_remove(this._bindId);
        this._readId = this._bindId = 0;
        for (const device of this._devices)
            device.disconnectObject(this);
        this._devices.clear();
        for (const [proto, own] of this._patched)
            Object.defineProperty(proto, 'icon_name', own);
        this._patched = [];
        this._phones.clear();
        this._refresh();
        this._toggle = null;
    }
}
