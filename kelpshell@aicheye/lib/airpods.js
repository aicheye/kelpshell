// SPDX-License-Identifier: GPL-3.0-or-later

// AirPods: battery, listening mode, ear detection and settings, as macOS
// has them.
//
// AirPods take a second connection next to the audio, an L2CAP channel on
// PSM 0x1001 that Apple's devices use for everything that is not sound
// (the Apple Accessory Protocol). Its messages are documented by LibrePods
// (github.com/librepods-org/librepods, docs/AAP Definitions.md and
// linux-rust/src/bluetooth/aacp.rs), which this follows.
//
// The channel is asked of BlueZ, which needs no native code and no extra
// rights: the AirPods name the protocol's UUID in their service record, so
// a profile registered for that UUID (org.bluez.ProfileManager1) makes
// BlueZ look up the PSM there, connect, and hand the socket over through
// org.bluez.Profile1.NewConnection. RequireAuthentication opens the channel
// encrypted, which AirPods Max need (LibrePods pull request 617) and the
// others accept.
//
// After the handshake the AirPods are asked for every notification. They
// then report the battery of each part, which parts are in an ear, the
// listening mode and each of their settings (a "control command": an id
// and four bytes), and send each again when it changes. A setting is sent
// to them in the same form.
//
// What is done here with that, as macOS does it:
//
//   - A bud taken out of an ear, or AirPods Max taken off, pauses the media
//     players that were playing. Put back, those players play again.
//   - Put in, the AirPods become the output device.
//   - With Conversation Awareness the AirPods report when their wearer
//     starts and stops speaking. The output volume goes down meanwhile.
//   - A part whose battery reaches 20% and 10% gives a notification.
//
// The card that shows all of it is AirPodsCard in lib/sidebar.js.

import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

export const AAP_UUID = '74ec2172-0bad-4d01-8f77-997b2be0722a';
const PROFILE_PATH = '/io/github/aicheye/kelpshell/AirPods';

const PROFILE_XML = `<node>
  <interface name="org.bluez.Profile1">
    <method name="Release"/>
    <method name="NewConnection">
      <arg type="o" direction="in"/>
      <arg type="h" direction="in"/>
      <arg type="a{sv}" direction="in"/>
    </method>
    <method name="RequestDisconnection">
      <arg type="o" direction="in"/>
    </method>
  </interface>
</node>`;

// Every message but the handshake starts with these four bytes, then the
// opcode and a 0.
const HEADER = [0x04, 0x00, 0x04, 0x00];
const HANDSHAKE = [0x00, 0x00, 0x04, 0x00, 0x01, 0x00, 0x02, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
// Turns on Conversation Awareness while audio plays and the Adaptive mode.
const FEATURES = [...HEADER, 0x4d, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
const NOTIFICATIONS = [...HEADER, 0x0f, 0x00, 0xff, 0xff, 0xff, 0xff];

const OP_BATTERY = 0x04;
const OP_EAR = 0x06;
const OP_CONTROL = 0x09;
const OP_RENAME = 0x1a;
const OP_INFORMATION = 0x1d;
const OP_SPEAKING = 0x4b;

/** The listening modes, as the AirPods number them. */
export const MODE = {OFF: 1, ANC: 2, TRANSPARENCY: 3, ADAPTIVE: 4};

/** Bits of the modes that pressing and holding the stem goes through (CONTROL.holdModes). */
export const HOLD_BIT = {[MODE.OFF]: 0x01, [MODE.ANC]: 0x02, [MODE.TRANSPARENCY]: 0x04, [MODE.ADAPTIVE]: 0x08};

/**
 * The ids of the settings. A switch is 1 for on and 2 for off. pressSpeed
 * and holdDuration are 0 (default), 1 (slower) or 2 (slowest).
 * adaptiveLevel is 0 to 100. crownDirection is 1 or 2.
 */
export const CONTROL = {
    earDetection: 0x0a,
    mode: 0x0d,
    pressSpeed: 0x17,
    holdDuration: 0x18,
    holdModes: 0x1a,
    oneBudAnc: 0x1b,
    crownDirection: 0x1c,
    volumeSwipe: 0x25,
    personalizedVolume: 0x26,
    awareness: 0x28,
    adaptiveLevel: 0x2e,
    allowOff: 0x34,
};
export const ON = 0x01;
export const OFF = 0x02;

// Ear states: in an ear, out of it, in the case.
const IN_EAR = 0x00;

// Battery parts, as the AirPods number them.
const PART = {0x01: 'headset', 0x02: 'right', 0x04: 'left', 0x08: 'case'};

// Product ids are the p of the device's Modalias (bluetooth:v004CpXXXX).
// The model numbers are those of support.apple.com/109525; the AirPods
// report theirs in the information message.
//
// kind: 'buds' have a left, a right and a case battery; 'max' have one.
// picture: the file in PICTURE_DIR, see install.sh; for AirPods Max with
// the colour after it.
const MODELS = [
    {
        name: 'AirPods Pro 3', products: [0x2027], numbers: ['A3063', 'A3064', 'A3065'],
        kind: 'buds', picture: 'airpods-pro-3', adaptive: true,
    },
    {
        name: 'AirPods Pro 2', products: [0x2014, 0x2024],
        numbers: ['A2931', 'A2699', 'A2698', 'A3047', 'A3048', 'A3049'],
        kind: 'buds', picture: 'airpods-pro-3', adaptive: true,
    },
    {
        name: 'AirPods Max', products: [0x200a], numbers: ['A2096'],
        kind: 'max', picture: 'airpods-max-2020', colors: ['spacegray', 'silver', 'skyblue', 'pink', 'green'],
    },
    {
        name: 'AirPods Max', products: [0x201f], numbers: ['A3184'],
        kind: 'max', picture: 'airpods-max-2024', colors: ['midnight', 'starlight', 'blue', 'purple', 'orange'],
    },
    // 0x2D20 in the BLE advertisement, which has the bytes the other way.
    {
        name: 'AirPods Max 2', products: [0x202d], numbers: ['A3454'],
        kind: 'max', picture: 'airpods-max-2024', colors: ['midnight', 'starlight', 'blue', 'purple', 'orange'],
    },
];

export const PICTURE_DIR = GLib.build_filenamev([GLib.get_user_data_dir(), 'kelpshell', 'airpods']);

// A part at or under these, not charging, gives a notification.
const LOW_BATTERY = [20, 10];

// Tries of ConnectProfile for one connection of the audio, 3 s apart.
// BlueZ can still be busy with the audio profiles at the first.
const CONNECT_TRIES = 3;

function bytesOf(list) {
    return new GLib.Bytes(Uint8Array.from(list));
}

/** One pair of AirPods that BlueZ knows. */
class Pods {
    constructor(manager, path, proxy) {
        this._manager = manager;
        this.path = path;
        this._proxy = proxy;
        this._input = this._output = null;
        this._cancellable = null;
        this._writing = false;
        this._queue = [];
        this._tries = 0;
        this._tryId = 0;
        this._reset();
        const modalias = this._get('Modalias') ?? '';
        const match = /p([0-9a-f]{4})/i.exec(modalias);
        this.product = match ? parseInt(match[1], 16) : 0;
        this.model = MODELS.find(m => m.products.includes(this.product)) ?? null;
    }

    _reset() {
        /** The control channel is open. */
        this.open = false;
        /** {left, right, case, headset}: each {level, charging} or null. */
        this.battery = {left: null, right: null, case: null, headset: null};
        /** [primary, secondary] ear states, null until reported. */
        this.ears = null;
        /** id -> first byte of the value, for each setting the AirPods reported. */
        this.settings = new Map();
        this.speaking = false;
        /** Every part has reported its battery since the channel opened. */
        this.ready = false;
    }

    _get(name) {
        return this._proxy.get_cached_property(name)?.deepUnpack() ?? null;
    }

    get address() {
        return this._get('Address') ?? '';
    }

    get name() {
        return this._get('Alias') ?? this._get('Name') ?? 'AirPods';
    }

    /** The audio is connected. */
    get connected() {
        return !!this._get('Connected');
    }

    get kind() {
        if (this.model)
            return this.model.kind;
        // A headset battery is only reported by AirPods Max.
        return this.battery.headset ? 'max' : 'buds';
    }

    get mode() {
        return this.settings.get(CONTROL.mode) ?? null;
    }

    /** The listening modes these AirPods have, in the order macOS shows them. */
    get modes() {
        const modes = [MODE.OFF];
        if (this.model?.adaptive || this.mode === MODE.ADAPTIVE)
            modes.push(MODE.ADAPTIVE);
        modes.push(MODE.TRANSPARENCY, MODE.ANC);
        return modes;
    }

    /** The parts in an ear, or 1 for AirPods Max on a head. */
    get inEar() {
        if (!this.ears)
            return null;
        if (this.kind === 'max')
            return this.ears[0] === IN_EAR ? 1 : 0;
        return this.ears.filter(e => e === IN_EAR).length;
    }

    /** The file of the picture, which may not exist. */
    get picture() {
        const model = this.model;
        if (!model)
            return null;
        let name = model.picture;
        if (model.colors) {
            const wanted = this._manager.config.values.airpods.maxColor;
            name += `-${model.colors.includes(wanted) ? wanted : model.colors[0]}`;
        }
        return Gio.File.new_for_path(GLib.build_filenamev([PICTURE_DIR, `${name}.png`]));
    }

    get displayModel() {
        return this.model?.name ?? (this.kind === 'max' ? 'AirPods Max' : 'AirPods');
    }

    /** The audio connected or went: open the control channel, or forget it. */
    syncConnected() {
        if (!this.connected) {
            this.close();
            return;
        }
        if (this.open || this._tryId || !this._get('ServicesResolved'))
            return;
        this._tries = 0;
        this._connectProfile();
    }

    _connectProfile() {
        this._tryId = 0;
        this._proxy.call('ConnectProfile', new GLib.Variant('(s)', [AAP_UUID]),
            Gio.DBusCallFlags.NONE, 10000, null, (proxy, result) => {
                try {
                    proxy.call_finish(result);
                } catch (e) {
                    // The channel can be open already: NewConnection came.
                    if (this.open || !this.connected || ++this._tries >= CONNECT_TRIES ||
                        /AlreadyConnected/.test(e.message)) {
                        if (!this.open && !/AlreadyConnected/.test(e.message))
                            console.warn(`kelpshell: AirPods ${this.name}: ${e.message}`);
                        return;
                    }
                    this._tryId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
                        this._connectProfile();
                        return GLib.SOURCE_REMOVE;
                    });
                }
            });
    }

    /** fd: the socket of the channel, which this now owns. */
    attach(fd) {
        this.close();
        this._cancellable = new Gio.Cancellable();
        this._input = new GioUnix.InputStream({fd, close_fd: true});
        this._output = new GioUnix.OutputStream({fd, close_fd: false});
        this.open = true;
        this._send(HANDSHAKE);
        this._send(FEATURES);
        this._send(NOTIFICATIONS);
        this._read();
        this._manager.changed(this);
    }

    close() {
        if (this._tryId)
            GLib.source_remove(this._tryId);
        this._tryId = 0;
        if (!this._input)
            return;
        this._cancellable.cancel();
        this._output.close(null);
        this._input.close(null);
        this._input = this._output = this._cancellable = null;
        this._queue = [];
        this._writing = false;
        this._reset();
        this._manager.changed(this);
    }

    _read() {
        const input = this._input;
        // A SEQPACKET socket gives one message per read.
        input.read_bytes_async(4096, GLib.PRIORITY_DEFAULT, this._cancellable, (_s, result) => {
            let bytes;
            try {
                bytes = input.read_bytes_finish(result);
            } catch (e) {
                if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                    console.warn(`kelpshell: AirPods ${this.name}: ${e.message}`);
                    this.close();
                }
                return;
            }
            if (bytes.get_size() === 0) {
                this.close();
                return;
            }
            try {
                this._receive(bytes.toArray());
            } catch (e) {
                console.warn(`kelpshell: AirPods message: ${e.message}`);
            }
            if (this._input === input)
                this._read();
        });
    }

    _send(list) {
        if (!this._output)
            return;
        this._queue.push(bytesOf(list));
        this._flush();
    }

    _flush() {
        if (this._writing || this._queue.length === 0 || !this._output)
            return;
        this._writing = true;
        const output = this._output;
        output.write_bytes_async(this._queue.shift(), GLib.PRIORITY_DEFAULT, this._cancellable,
            (_s, result) => {
                try {
                    output.write_bytes_finish(result);
                } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn(`kelpshell: AirPods ${this.name}: ${e.message}`);
                    return;
                }
                this._writing = false;
                this._flush();
            });
    }

    _receive(b) {
        if (b.length < 6 || b[0] !== 0x04 || b[1] !== 0x00 || b[2] !== 0x04 || b[3] !== 0x00)
            return;
        switch (b[4]) {
        case OP_BATTERY:
            this._receiveBattery(b);
            break;
        case OP_EAR:
            if (b.length >= 8) {
                const before = this.inEar;
                this.ears = [b[6], b[7]];
                this._manager.earsChanged(this, before);
            }
            break;
        case OP_CONTROL:
            if (b.length >= 8) {
                this.settings.set(b[6], b[7]);
                if (b[6] === CONTROL.awareness && b[7] !== ON && this.speaking) {
                    this.speaking = false;
                    this._manager.speakingChanged(this);
                }
            }
            break;
        case OP_SPEAKING:
            if (b.length >= 10) {
                // 1 and 2: speaking started; 3: it stopped; 8 and 9: as before.
                const speaking = b[9] === 0x01 || b[9] === 0x02;
                if (speaking !== this.speaking) {
                    this.speaking = speaking;
                    this._manager.speakingChanged(this);
                }
            }
            break;
        case OP_INFORMATION:
            this._receiveInformation(b);
            break;
        default:
            return;
        }
        this._manager.changed(this);
    }

    _receiveBattery(b) {
        const count = b[6] ?? 0;
        for (let i = 0; i < count; i++) {
            const at = 7 + i * 5;
            if (at + 3 >= b.length)
                break;
            const part = PART[b[at]];
            if (!part)
                continue;
            // 1 charging, 2 not charging, 4 not connected (a bud in a
            // closed case, a case with no bud in it).
            const status = b[at + 3];
            const before = this.battery[part];
            this.battery[part] = status === 0x04 ? null : {level: b[at + 2], charging: status === 0x01};
            this._manager.batteryChanged(this, part, before);
        }
        if (!this.ready) {
            this.ready = true;
            this._manager.arrived(this);
        }
    }

    /** NUL-separated strings: the name, the model number, the maker, the serial, ... */
    _receiveInformation(b) {
        const decoder = new TextDecoder();
        const strings = [];
        let start = 6;
        for (let i = 6; i <= b.length; i++) {
            if (i === b.length || b[i] === 0) {
                if (i > start)
                    strings.push(decoder.decode(Uint8Array.from(b.slice(start, i))));
                start = i + 1;
            }
        }
        const number = strings.find(s => /^A\d{4}$/.test(s));
        const model = number ? MODELS.find(m => m.numbers.includes(number)) : null;
        if (model)
            this.model = model;
    }

    /** id: one of CONTROL. */
    setControl(id, value) {
        this._send([...HEADER, OP_CONTROL, 0x00, id, value, 0x00, 0x00, 0x00]);
        // As the AirPods will report it. A value they refuse is reported back.
        this.settings.set(id, value);
        this._manager.changed(this);
    }

    setMode(mode) {
        this.setControl(CONTROL.mode, mode);
    }

    /** The name in the AirPods, and the name BlueZ shows. */
    rename(name) {
        const bytes = new TextEncoder().encode(name);
        if (bytes.length === 0 || bytes.length > 255)
            return;
        this._send([...HEADER, OP_RENAME, 0x00, 0x01, bytes.length, 0x00, ...bytes]);
        this._proxy.call('org.freedesktop.DBus.Properties.Set', new GLib.Variant('(ssv)', [
            'org.bluez.Device1', 'Alias', new GLib.Variant('s', name),
        ]), Gio.DBusCallFlags.NONE, -1, null, null);
    }

    destroy() {
        this.close();
        this._proxy.disconnectObject(this);
    }
}

export class AirPods {
    constructor(config) {
        this.config = config;
        this._listeners = [];
        this._arrivals = [];
        /** object path -> Pods */
        this._pods = new Map();
        // The players this paused, by bus name.
        this._paused = new Set();
        // The volume before a conversation lowered it, and the one it was
        // lowered to: {before, lowered}.
        this._ducked = null;
    }

    enable() {
        this._cancellable = new Gio.Cancellable();
        this._profile = Gio.DBusExportedObject.wrapJSObject(PROFILE_XML, this);
        this._profile.export(Gio.DBus.system, PROFILE_PATH);
        Gio.DBus.system.call('org.bluez', '/org/bluez', 'org.bluez.ProfileManager1',
            'RegisterProfile', new GLib.Variant('(osa{sv})', [PROFILE_PATH, AAP_UUID, {
                Name: new GLib.Variant('s', 'AirPods'),
                Role: new GLib.Variant('s', 'client'),
                RequireAuthentication: new GLib.Variant('b', true),
                RequireAuthorization: new GLib.Variant('b', false),
                AutoConnect: new GLib.Variant('b', true),
            }]), null, Gio.DBusCallFlags.NONE, -1, this._cancellable, (bus, result) => {
                try {
                    bus.call_finish(result);
                    this._registered = true;
                } catch (e) {
                    console.warn(`kelpshell: AirPods profile: ${e.message}`);
                }
                // Devices connected before the profile was registered.
                for (const pods of this._pods.values())
                    pods.syncConnected();
            });

        Gio.DBusObjectManagerClient.new_for_bus(Gio.BusType.SYSTEM,
            Gio.DBusObjectManagerClientFlags.NONE, 'org.bluez', '/', null, this._cancellable,
            (_s, result) => {
                try {
                    this._objects = Gio.DBusObjectManagerClient.new_for_bus_finish(result);
                } catch (e) {
                    console.warn(`kelpshell: BlueZ: ${e.message}`);
                    return;
                }
                this._objects.connectObject(
                    'object-added', (_m, object) => this._add(object),
                    'object-removed', (_m, object) => this._remove(object.get_object_path()),
                    this);
                for (const object of this._objects.get_objects())
                    this._add(object);
            });
    }

    disable() {
        if (!this._cancellable)
            return;
        this._cancellable.cancel();
        this._cancellable = null;
        for (const pods of this._pods.values())
            pods.destroy();
        this._pods.clear();
        this._objects?.disconnectObject(this);
        this._objects = null;
        if (this._registered) {
            Gio.DBus.system.call('org.bluez', '/org/bluez', 'org.bluez.ProfileManager1',
                'UnregisterProfile', new GLib.Variant('(o)', [PROFILE_PATH]), null,
                Gio.DBusCallFlags.NONE, -1, null, null);
        }
        this._registered = false;
        this._profile?.unexport();
        this._profile = null;
        this._restoreVolume();
        this._listeners = [];
        this._arrivals = [];
    }

    /** fn() is called after any change of any AirPods. */
    onChanged(fn) {
        this._listeners.push(fn);
    }

    /** fn(pods) is called when AirPods have connected and reported their battery. */
    onArrived(fn) {
        this._arrivals.push(fn);
    }

    /** The AirPods whose control channel is open, the one connected last first. */
    get connected() {
        return [...this._pods.values()].filter(p => p.open).reverse();
    }

    _add(object) {
        const proxy = object.get_interface('org.bluez.Device1');
        if (!proxy)
            return;
        const uuids = proxy.get_cached_property('UUIDs')?.deepUnpack() ?? [];
        const path = object.get_object_path();
        if (!uuids.includes(AAP_UUID) || this._pods.has(path))
            return;
        const pods = new Pods(this, path, proxy);
        this._pods.set(path, pods);
        proxy.connectObject('g-properties-changed', (_p, changed) => {
            const names = Object.keys(changed.deepUnpack());
            if (names.includes('Connected') || names.includes('ServicesResolved'))
                pods.syncConnected();
            if (names.includes('Alias'))
                this.changed(pods);
        }, pods);
        if (this._registered)
            pods.syncConnected();
    }

    _remove(path) {
        const pods = this._pods.get(path);
        if (!pods)
            return;
        this._pods.delete(path);
        pods.destroy();
        this.changed(pods);
    }

    // org.bluez.Profile1

    Release() {
        this._registered = false;
    }

    NewConnectionAsync([path, handle], invocation) {
        const fds = invocation.get_message().get_unix_fd_list();
        let fd = -1;
        try {
            fd = fds.get(handle);
        } catch (e) {
            invocation.return_dbus_error('org.bluez.Error.Rejected', e.message);
            return;
        }
        const pods = this._pods.get(path);
        if (!pods) {
            // A device whose UUIDs were not known yet.
            GLib.close(fd);
            invocation.return_dbus_error('org.bluez.Error.Rejected', 'Unknown device');
            return;
        }
        pods.attach(fd);
        invocation.return_value(null);
    }

    RequestDisconnectionAsync([path], invocation) {
        this._pods.get(path)?.close();
        invocation.return_value(null);
    }

    // From Pods

    changed(_pods) {
        for (const fn of this._listeners) {
            try {
                fn();
            } catch (e) {
                console.error('kelpshell: AirPods listener', e);
            }
        }
    }

    arrived(pods) {
        for (const fn of this._arrivals) {
            try {
                fn(pods);
            } catch (e) {
                console.error('kelpshell: AirPods listener', e);
            }
        }
    }

    earsChanged(pods, before) {
        const now = pods.inEar;
        if (now === null || before === null || now === before)
            return;
        const c = this.config.values.airpods;
        if (now > before && c.switchOutput)
            this._makeOutput(pods);
        if (!c.earDetection)
            return;
        // Both buds were in and one came out, or AirPods Max came off.
        const full = pods.kind === 'max' ? 1 : 2;
        if (before === full && now < full)
            this._pausePlayers();
        else if (now === full)
            this._resumePlayers();
    }

    batteryChanged(pods, part, before) {
        const now = pods.battery[part];
        if (!now || now.charging || !before || part === 'case')
            return;
        const crossed = LOW_BATTERY.find(level => before.level > level && now.level <= level);
        if (crossed === undefined)
            return;
        const which = {left: 'Left AirPod', right: 'Right AirPod', headset: pods.displayModel}[part];
        Main.notify(pods.name, `${which}: ${now.level}% battery left`);
    }

    speakingChanged(pods) {
        if (pods.speaking)
            this._lowerVolume();
        else
            this._restoreVolume();
    }

    // Media players

    _players(fn) {
        Gio.DBus.session.call('org.freedesktop.DBus', '/org/freedesktop/DBus',
            'org.freedesktop.DBus', 'ListNames', null, new GLib.VariantType('(as)'),
            Gio.DBusCallFlags.NONE, -1, this._cancellable, (bus, result) => {
                let names;
                try {
                    [names] = bus.call_finish(result).deepUnpack();
                } catch {
                    return;
                }
                fn(names.filter(n => n.startsWith('org.mpris.MediaPlayer2.')));
            });
    }

    _playerCall(name, method) {
        Gio.DBus.session.call(name, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player',
            method, null, null, Gio.DBusCallFlags.NONE, -1, null, null);
    }

    _pausePlayers() {
        this._players(names => {
            for (const name of names) {
                Gio.DBus.session.call(name, '/org/mpris/MediaPlayer2',
                    'org.freedesktop.DBus.Properties', 'Get',
                    new GLib.Variant('(ss)', ['org.mpris.MediaPlayer2.Player', 'PlaybackStatus']),
                    null, Gio.DBusCallFlags.NONE, 1000, this._cancellable, (bus, result) => {
                        let status;
                        try {
                            [status] = bus.call_finish(result).deepUnpack();
                        } catch {
                            return;
                        }
                        if (status.deepUnpack() !== 'Playing')
                            return;
                        this._paused.add(name);
                        this._playerCall(name, 'Pause');
                    });
            }
        });
    }

    _resumePlayers() {
        const paused = [...this._paused];
        this._paused.clear();
        this._players(names => {
            for (const name of paused.filter(n => names.includes(n)))
                this._playerCall(name, 'Play');
        });
    }

    // Output

    _sinkOf(pods) {
        const control = Volume.getMixerControl();
        const address = pods.address.replace(/:/g, '_');
        if (!address)
            return null;
        return control.get_sinks().find(s => (s.get_name() ?? '').includes(address)) ?? null;
    }

    _makeOutput(pods) {
        const control = Volume.getMixerControl();
        const sink = this._sinkOf(pods);
        if (sink && control.get_default_sink() !== sink)
            control.set_default_sink(sink);
    }

    _lowerVolume() {
        const sink = Volume.getMixerControl().get_default_sink();
        if (!sink || this._ducked)
            return;
        const before = sink.get_volume();
        const lowered = Math.round(before * this.config.values.airpods.conversationVolume);
        this._ducked = {sink, before, lowered};
        sink.set_volume(lowered);
        sink.push_volume();
    }

    _restoreVolume() {
        const ducked = this._ducked;
        this._ducked = null;
        // Not when the volume was changed while the wearer spoke.
        if (!ducked || ducked.sink.get_volume() !== ducked.lowered)
            return;
        ducked.sink.set_volume(ducked.before);
        ducked.sink.push_volume();
    }
}
