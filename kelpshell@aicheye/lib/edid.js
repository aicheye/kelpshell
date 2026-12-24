// SPDX-License-Identifier: GPL-3.0-or-later

// The monitors before GNOME 49, whose Mutter does not tell an extension
// more of one than its number.
//
// The kernel has the connector of each monitor and the data the monitor
// describes itself with, its EDID (VESA E-EDID 1.4). Mutter makes the maker,
// the model and the serial number from the same bytes in the same way, so a
// monitor has the same name here as with a later GNOME.

import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop?version=4.0';

const DRM = '/sys/class/drm';
// Written with a decimal, and any other size as a whole number (diagonal_to_str
// in Mutter's meta-monitor.c).
const KNOWN_INCHES = [12.1, 13.3, 15.6];
const INTERNAL = /^(eDP|LVDS|DSI)-/;
// Mutter numbers the monitors of a shell without a graphics card, "Meta-0".
const VIRTUAL = Array.from({length: 16}, (_, n) => `Meta-${n}`);

export const builtInName = () => GLib.dgettext('mutter', 'Built-in display');

let pnpIds = null;

/** {vendor, product, serial, inches} of the bytes, or null when they are no EDID. */
export function parseEdid(bytes) {
    if (bytes.length < 128 || [0, 255, 255, 255, 255, 255, 255, 0].some((b, i) => bytes[i] !== b))
        return null;
    const hex = (n, digits) => `0x${n.toString(16).padStart(digits, '0')}`;
    // Three letters of 5 bits.
    const maker = bytes[8] << 8 | bytes[9];
    const vendor = [10, 5, 0].map(at => String.fromCharCode(64 + (maker >> at & 31))).join('');
    // Four blocks of 18 bytes: those that begin with 0, 0, 0 are texts.
    const texts = new Map();
    for (let at = 54; at < 126; at += 18) {
        if (bytes[at] || bytes[at + 1] || bytes[at + 2])
            continue;
        const text = [...bytes.slice(at + 5, at + 18)];
        const end = text.findIndex(b => b === 0x0a || b === 0);
        texts.set(bytes[at + 3], String.fromCharCode(...text.slice(0, end < 0 ? 13 : end)).trimEnd());
    }
    const number = (bytes[12] | bytes[13] << 8 | bytes[14] << 16 | bytes[15] << 24) >>> 0;
    return {
        vendor,
        product: texts.get(0xfc) || hex(bytes[10] | bytes[11] << 8, 4),
        serial: texts.get(0xff) || hex(number, 8),
        inches: Math.hypot(bytes[21], bytes[22]) / 2.54,   // the size is in cm
    };
}

class Monitor {
    constructor(connector, edid) {
        this._connector = connector;
        this._edid = edid;
    }

    get_connector() {
        return this._connector;
    }

    get_vendor() {
        return this._edid?.vendor ?? null;
    }

    get_product() {
        return this._edid?.product ?? null;
    }

    get_serial() {
        return this._edid?.serial ?? null;
    }

    get_display_name() {
        if (INTERNAL.test(this._connector))
            return builtInName();
        if (!this._edid)
            return this._connector;
        const {vendor, product, inches} = this._edid;
        pnpIds ??= GnomeDesktop.PnpIds.new();
        const maker = pnpIds.get_pnp_id(vendor) ?? vendor;
        const known = KNOWN_INCHES.find(size => Math.abs(size - inches) < 0.1);
        return `${maker} ${inches > 0 ? `${known ?? Math.round(inches)}"` : product}`;
    }
}

/** The names in a folder, sorted. */
function list(path) {
    const names = [];
    try {
        const dir = GLib.Dir.open(path, 0);
        for (let name = dir.read_name(); name; name = dir.read_name())
            names.push(name);
        dir.close();
    } catch {
        // No graphics card, as in the headless shell.
    }
    return names.sort();
}

function read(path) {
    try {
        return GLib.file_get_contents(path)[1];
    } catch {
        return new Uint8Array();
    }
}

/** Meta.MonitorManager.get_logical_monitors(): get_number() and get_monitors() of each. */
export function logicalMonitors() {
    const manager = global.backend.get_monitor_manager();
    const shown = Array.from({length: global.display.get_n_monitors()}, () => []);
    for (const connector of VIRTUAL)
        shown[manager.get_monitor_for_connector(connector)]?.push(new Monitor(connector, null));
    for (const name of list(DRM)) {
        // "card1-HDMI-A-1": Mutter says HDMI-1.
        const connector = name.match(/^card\d+-(.+)$/)?.[1].replace(/^HDMI-A-/, 'HDMI-');
        if (!connector || !/^connected/.test(new TextDecoder().decode(read(`${DRM}/${name}/status`))))
            continue;
        const index = manager.get_monitor_for_connector(connector);
        shown[index]?.push(new Monitor(connector, parseEdid(read(`${DRM}/${name}/edid`))));
    }
    return shown.map((monitors, i) => ({get_number: () => i, get_monitors: () => monitors}));
}
