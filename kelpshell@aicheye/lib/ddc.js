// SPDX-License-Identifier: GPL-3.0-or-later

// The brightness of monitors on a cable, over DDC/CI with the ddcutil
// program.
//
// Mutter sets the brightness only of a screen with a kernel backlight, the
// laptop's own. A monitor on a cable takes its brightness as VCP feature
// 0x10 over the I2C lines of the cable. `ddcutil detect --terse` lists the
// monitors that answer, with the I2C bus and the DRM connector of each, and
// `ddcutil --bus N getvcp 10` and `setvcp 10` read and set the feature on
// one bus. The udev rule of the ddcutil package gives the logged-in user
// the /dev/i2c-* of a monitor. Without ddcutil there are no monitors here.
//
// A call of ddcutil checks the monitor's DDC/CI first, which makes it take
// 0.8 s. With --skip-ddc-checks a setvcp takes 0.06 s and a getvcp 0.15 s
// (measured on a Dell S2719DGF); detect has checked the monitor already.
// One call at a time runs for a monitor. A value set while one runs waits
// for it, and of several such values only the last is set.
//
// A brightness that changes shows the shell's OSD, for the laptop's screen
// too (Main.brightnessManager._showOSD is replaced while this runs). It
// shows on every monitor. While the screens are not linked, and one screen
// changed, it has that screen's name.
//
// A monitor is used only while the session has its connector: a test
// shell of dev/headless.sh, whose monitors are virtual, leaves the real
// ones alone.
//
// Linked: the monitors and the laptop's screen have one brightness. The
// monitors follow the shell's brightness (the global scale of
// Main.brightnessManager), so its keys move them too, and a monitor's
// slider sets the shell's brightness. Without a screen of the shell's,
// the monitors follow each other. The link is stored in
// $XDG_STATE_HOME/kelpshell/displays.json: {"linked": true or false}.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const PROGRAM = 'ddcutil';
const BRIGHTNESS = '10';
// The options of a call to one monitor, see the top of this file.
const FAST = ['--skip-ddc-checks', '--noverify'];
// A monitor that was plugged in answers DDC/CI some time after the
// shell has its connector.
const DETECT_DELAY_MS = 3000;
// A call of ddcutil that has not ended by then is stopped.
const CALL_TIMEOUT_MS = 10000;

/**
 * Run ddcutil with args; done(stdout or null) is called later, never
 * before this returns. Returns the cancellable.
 */
function ddcutil(program, args, done) {
    const cancellable = new Gio.Cancellable();
    let proc;
    try {
        // --syslog NEVER: otherwise every call writes lines about the
        // monitor's features to the journal.
        proc = Gio.Subprocess.new([program, '--syslog', 'NEVER', ...args],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    } catch (e) {
        console.warn(`kelpshell: ddcutil ${args.join(' ')}: ${e.message}`);
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            done(null);
            return GLib.SOURCE_REMOVE;
        });
        return cancellable;
    }
    const timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CALL_TIMEOUT_MS, () => {
        cancellable.cancel();
        proc.force_exit();
        return GLib.SOURCE_REMOVE;
    });
    proc.communicate_utf8_async(null, cancellable, (_p, result) => {
        GLib.source_remove(timeout);
        let out = null;
        try {
            const [, text] = proc.communicate_utf8_finish(result);
            out = proc.get_successful() ? text ?? '' : null;
        } catch {
            // Stopped after CALL_TIMEOUT_MS, or the extension was disabled.
        }
        done(out);
    });
    return cancellable;
}

/** One monitor: name, connector, value 0 to 1. */
class Display {
    constructor(owner, {bus, connector, name}) {
        this._owner = owner;
        this.bus = bus;
        this.connector = connector;
        this.name = name;
        this.value = null;
        this._max = 100;
        this._busy = null;
        this._pending = null;
        this._reading = false;
    }

    /** Read the brightness the monitor has. */
    read() {
        if (this._busy || this._reading)
            return;
        this._reading = true;
        const first = this.value === null;
        this._busy = ddcutil(this._owner.program, ['--bus', `${this.bus}`, ...FAST, 'getvcp', BRIGHTNESS, '--brief'], out => {
            this._busy = null;
            this._reading = false;
            // "VCP 10 C current max"
            const match = out?.match(/^VCP\s+10\s+C\s+(\d+)\s+(\d+)/m);
            if (match && this._pending === null) {
                this._max = Math.max(1, Number(match[2]));
                this.value = Number(match[1]) / this._max;
                if (first)
                    this._owner.found(this);
                this._owner.changed();
            }
            this._next();
        });
    }

    /** Set the brightness, value 0 to 1. osd: show it on the monitor. */
    set(value, osd = true) {
        this.value = value;
        if (osd)
            this._osd();
        this._pending = Math.round(value * this._max);
        if (!this._busy)
            this._next();
    }

    /** The OSD of this monitor; while linked the shell's OSD shows the brightness of all. */
    _osd() {
        if (!this._owner.linked)
            this._owner.osd(this.value, this.name);
        else if (!this._owner.scale)
            this._owner.osd(this.value);
    }

    _next() {
        if (this._pending === null || this._owner.destroyed)
            return;
        const level = this._pending;
        this._pending = null;
        this._busy = ddcutil(this._owner.program,
            ['--bus', `${this.bus}`, ...FAST, 'setvcp', BRIGHTNESS, `${level}`], () => {
                this._busy = null;
                this._next();
            });
    }

    destroy() {
        this._busy?.cancel();
        this._busy = null;
        this._pending = null;
    }
}

export class Displays {
    constructor() {
        this.program = null;
        this.destroyed = false;
        this._list = [];
        this._watchers = new Set();
        this._linked = false;
        this._every = false;
        this._detecting = null;
        this._detectId = 0;
        this._scale = null;
        this._dir = GLib.build_filenamev([GLib.get_user_state_dir(), 'kelpshell']);
        this._path = GLib.build_filenamev([this._dir, 'displays.json']);
    }

    enable() {
        // The shell's brightness OSD, on every monitor.
        const brightness = Main.brightnessManager;
        if (brightness) {
            brightness._showOSD = scales => {
                const list = [...scales];
                if (!list.length)
                    return;
                if (this._linked || this._every || list.length > 1) {
                    this.osd(Math.max(...list.map(scale => scale.value)));
                    return;
                }
                const [scale] = list;
                this.osd(scale.value, scale.name);
            };
        }
        this.program = GLib.find_program_in_path(PROGRAM);
        if (!this.program)
            return;
        this._read();
        Main.layoutManager.connectObject('monitors-changed', () => this._detectSoon(DETECT_DELAY_MS), this);
        Main.brightnessManager?.connectObject('changed', () => this._followScale(), this);
        this._followScale();
        this._detectSoon(0);
    }

    disable() {
        this.destroyed = true;
        // The prototype's method again.
        if (Main.brightnessManager)
            delete Main.brightnessManager._showOSD;
        Main.layoutManager.disconnectObject(this);
        Main.brightnessManager?.disconnectObject(this);
        this._scale?.disconnectObject(this);
        this._scale = null;
        if (this._detectId)
            GLib.source_remove(this._detectId);
        this._detectId = 0;
        this._detecting?.cancel();
        this._detecting = null;
        for (const display of this._list)
            display.destroy();
        this._list = [];
        this._watchers.clear();
    }

    /** The monitors that answer, with a brightness read from them. */
    get list() {
        return this._list.filter(d => d.value !== null);
    }

    get linked() {
        return this._linked;
    }

    set linked(on) {
        if (on === this._linked)
            return;
        this._linked = on;
        this._write();
        if (on) {
            const value = this._scale?.value ?? this.list[0]?.value;
            if (value !== undefined)
                this._setAll(value, false);
        }
        this.changed();
    }

    /** fn() at a change of the monitors, their brightness or the link. Returns the function that stops it. */
    watch(fn) {
        this._watchers.add(fn);
        return () => this._watchers.delete(fn);
    }

    changed() {
        for (const fn of [...this._watchers])
            fn();
    }

    /** A monitor's brightness was read the first time: while linked it takes the shell's. */
    found(display) {
        if (this._linked && this._scale)
            display.set(this._scale.value, false);
    }

    /** Read the brightness of every monitor again: its own buttons can change it. */
    refresh() {
        for (const display of this._list)
            display.read();
        // A monitor that stopped answering DDC/CI (its own setting, a
        // dock that was reset) comes back without a hotplug, so a monitor
        // of the session that is not in the list is looked for again.
        const internal = /^(eDP|LVDS|DSI)-/;
        const missing = [...this._connectors().keys()]
            .some(c => !internal.test(c) && !this._list.some(d => d.connector === c));
        if (missing && !this._detecting && !this._detectId)
            this._detect();
    }

    /** The brightness OSD on every monitor: level 0 to 1, label: a screen's name or null. */
    osd(level, label = null) {
        const levels = Main.layoutManager.monitors.map(() => ({level}));
        Main.osdWindowManager.show(Gio.Icon.new_for_string('display-brightness-symbolic'), label, levels);
    }

    /** The shell's brightness of the laptop's screen, or null without one. */
    get scale() {
        return this._scale;
    }

    /** Set the brightness of every screen, value 0 to 1: the laptop's and the monitors. */
    setEvery(value) {
        // One OSD with no screen's name: the shell's, or this one.
        this._every = true;
        if (this._scale)
            this._scale.value = value;
        else
            this.osd(value);
        this._every = false;
        // While linked the monitors follow the scale.
        if (!this._linked || !this._scale)
            this._setAll(value, false);
        this.changed();
    }

    /** Set the brightness of one monitor, value 0 to 1, and of the others while linked. */
    set(display, value) {
        if (!this._linked) {
            display.set(value);
        } else if (this._scale) {
            // The monitors follow the shell's scale, see _followScale().
            this._scale.value = value;
        } else {
            this._setAll(value);
        }
        this.changed();
    }

    _setAll(value, osd = true) {
        for (const display of this.list)
            display.set(value, osd);
    }

    /** Follow the shell's global brightness scale, which it makes again at a change of monitors. */
    _followScale() {
        const scale = Main.brightnessManager?.globalScale ?? null;
        if (scale === this._scale)
            return;
        this._scale?.disconnectObject(this);
        this._scale = scale;
        scale?.connectObject('notify::value', () => {
            if (!this._linked)
                return;
            this._setAll(scale.value);
            this.changed();
        }, this);
    }

    _detectSoon(delay) {
        if (this._detectId)
            GLib.source_remove(this._detectId);
        this._detectId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._detectId = 0;
            this._detect();
            return GLib.SOURCE_REMOVE;
        });
    }

    /** The connectors of the session's monitors: {connector: display name}. */
    _connectors() {
        const names = new Map();
        for (const logical of global.backend.get_monitor_manager().get_logical_monitors()) {
            for (const monitor of logical.get_monitors())
                names.set(monitor.get_connector(), monitor.get_display_name());
        }
        return names;
    }

    _detect() {
        // Control Center asks for this too, also where ddcutil is not installed.
        if (!this.program)
            return;
        this._detecting?.cancel();
        const cancellable = ddcutil(this.program, ['detect', '--terse'], out => {
            if (this._detecting !== cancellable)
                return;
            this._detecting = null;
            if (out === null)
                return;
            const names = this._connectors();
            const found = [];
            // A block per display; "Invalid display" blocks do not answer.
            for (const block of out.split(/\n\s*\n/)) {
                if (!/^Display \d+/m.test(block))
                    continue;
                const bus = block.match(/I2C bus:\s*\/dev\/i2c-(\d+)/)?.[1];
                // "card1-DP-3": the connector is what follows the card.
                const connector = block.match(/DRM connector:\s*card\d+-(\S+)/)?.[1];
                if (bus && connector && names.has(connector))
                    found.push({bus: Number(bus), connector, name: names.get(connector)});
            }
            const kept = [];
            for (const info of found) {
                const old = this._list.find(d => d.bus === info.bus && d.connector === info.connector);
                kept.push(old ?? new Display(this, info));
            }
            for (const display of this._list) {
                if (!kept.includes(display))
                    display.destroy();
            }
            this._list = kept;
            for (const display of kept) {
                if (display.value === null)
                    display.read();
            }
            this.changed();
        });
        this._detecting = cancellable;
    }

    _read() {
        try {
            const [ok, bytes] = GLib.file_get_contents(this._path);
            if (ok)
                this._linked = JSON.parse(new TextDecoder().decode(bytes))?.linked === true;
        } catch (e) {
            // No file yet is the usual case.
            if (!e.matches?.(GLib.FileError, GLib.FileError.NOENT))
                console.warn(`kelpshell: ${this._path}: ${e.message}`);
        }
    }

    _write() {
        try {
            GLib.mkdir_with_parents(this._dir, 0o755);
            GLib.file_set_contents(this._path, `${JSON.stringify({linked: this._linked}, null, 2)}\n`);
        } catch (e) {
            console.warn(`kelpshell: could not write ${this._path}: ${e.message}`);
        }
    }
}
