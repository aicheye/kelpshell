// SPDX-License-Identifier: GPL-3.0-or-later

// AirPods as macOS has them: battery, listening mode, ear detection,
// settings, switching between this computer and the user's other Apple
// devices, and connecting when their case opens nearby.
//
// The control channel
//
// AirPods take a second connection next to the audio, an L2CAP channel on
// PSM 0x1001 that Apple's devices use for everything that is not sound
// (the Apple Accessory Protocol). Its messages are documented by LibrePods
// (github.com/librepods-org/librepods) and EarPort
// (github.com/Anoryth/earport, daemon/src/aap_protocol.c), which this
// follows. Both are GPL-3.0 as this is.
//
// The channel is asked of BlueZ, which needs no native code and no extra
// rights: the AirPods name the protocol's UUID in their service record, so
// a profile registered for that UUID (org.bluez.ProfileManager1) makes
// BlueZ look up the PSM there, connect, and hand the socket over through
// org.bluez.Profile1.NewConnection. RequireAuthentication opens the channel
// encrypted, which AirPods Max need.
//
// After the handshake the AirPods are asked for every notification. They
// then report the battery of each part, which parts are in an ear, the
// listening mode and each of their settings (a "control command": an id
// and four bytes), and send each again when it changes.
//
// Switching (EarPort's handoff.c and tipi.c)
//
// AirPods keep two hosts connected at once only when both are Apple
// devices. A second profile publishes a Device ID record with Apple's
// vendor id (0x004C) next to BlueZ's own, which the AirPods read when they
// connect: no change to /etc/bluetooth/main.conf. Then, as a Mac does:
//
//   - on connection this computer tells them its Smart Routing state;
//   - they report the hosts they are connected to (the "TiPi" table) and
//     which one they play from (the audio source). With another host in
//     the table, this computer lists both, the one playing first, so that
//     they keep both;
//   - a player starting here claims them (control 0x06, "owns
//     connection"), and the sound to them is started again so that it
//     comes from here;
//   - another device taking them pauses the players here at once, and a
//     notification offers to move them back. After a call there the
//     players play again, as on a Mac; after media they stay paused;
//   - dropped while the pods switched which one is primary, they are
//     connected again.
//
// The case (EarPort's ble_proximity.c)
//
// AirPods broadcast a BLE advertisement (Apple manufacturer data, type
// 0x07) with their model, whether the lid is open, the pods in the ears,
// what they do with their current host, and their battery encrypted. While
// no AirPods are connected, an LE discovery runs. The advertisement's
// random address is checked with the AirPods' IRK and its battery decrypted
// with their ENC key, both of which they give over the control channel
// (opcode 0x30) and which are kept in the state folder. An opened case
// shows the AirPods in a card, which offers to connect them; they connect
// by themselves once a bud is out of the case (AirPods Max: once worn) and
// no other device plays from them, so the chime of a connection plays as
// the bud goes in the ear.
//
// What else is done, as macOS does it:
//
//   - A bud taken out of an ear, or AirPods Max taken off, pauses the media
//     players that were playing. Put back, those players play again.
//   - Put in, the AirPods become the output device.
//   - With Conversation Awareness the output volume goes down while the
//     wearer speaks.
//   - A part whose battery reaches 20% and 10% gives a notification.
//
// The AirPods are shown in the output list and in a card next to the
// sidebar (lib/sidebar.js).

import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gvc from 'gi://Gvc';

import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

import {aesDecrypt, aesEncrypt} from './aes.js';
import {DEFAULTS} from './config.js';

export const AAP_UUID = '74ec2172-0bad-4d01-8f77-997b2be0722a';
const PNP_UUID = '00001200-0000-1000-8000-00805f9b34fb';
const PROFILE_PATH = '/io/github/aicheye/kelpshell/AirPods';
const IDENTITY_PATH = '/io/github/aicheye/kelpshell/AppleIdentity';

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

// The Device ID record of an Apple device: vendor 0x004C (Bluetooth SIG
// assigned), product and version 0.
const IDENTITY_RECORD = '<?xml version="1.0" encoding="UTF-8" ?><record>' +
    '<attribute id="0x0001"><sequence><uuid value="0x1200"/></sequence></attribute>' +
    '<attribute id="0x0200"><uint16 value="0x0103"/></attribute>' +
    '<attribute id="0x0201"><uint16 value="0x004c"/></attribute>' +
    '<attribute id="0x0202"><uint16 value="0x0000"/></attribute>' +
    '<attribute id="0x0203"><uint16 value="0x0000"/></attribute>' +
    '<attribute id="0x0204"><boolean value="true"/></attribute>' +
    '<attribute id="0x0205"><uint16 value="0x0001"/></attribute>' +
    '</record>';

// Every message but the handshake starts with these four bytes, then the
// opcode and a 0.
const HEADER = [0x04, 0x00, 0x04, 0x00];
const HANDSHAKE = [0x00, 0x00, 0x04, 0x00, 0x01, 0x00, 0x02, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
// Turns on Conversation Awareness while audio plays and the Adaptive mode.
const FEATURES = [...HEADER, 0x4d, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
const NOTIFICATIONS = [...HEADER, 0x0f, 0x00, 0xff, 0xff, 0xff, 0xff];
// The IRK and the ENC key.
const KEYS_REQUEST = [...HEADER, 0x30, 0x00, 0x05, 0x00];
// The state is asked for again when none came this long after the channel opened.
const ASK_AGAIN_MS = 2000;
// ms between the step and the level of _sendVolume with force.
const VOLUME_NUDGE_MS = 50;
// Still nothing this long, ms, after asking again: the AirPods are connected
// again (Pods._reconnectSilent).
const SILENT_MS = 3000;

const OP_BATTERY = 0x04;
const OP_EAR = 0x06;
const OP_CONTROL = 0x09;
const OP_AUDIO_SOURCE = 0x0e;
const OP_RENAME = 0x1a;
const OP_INFORMATION = 0x1d;
const OP_HOSTS = 0x2e;
const OP_KEYS = 0x31;
const OP_SMART_ROUTING = 0x44;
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
    ownsConnection: 0x06,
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
const IN_CASE = 0x02;
// Both buds in the case this long, ms, and this computer lets them go, as a
// Mac does. At once when the lid closes on them.
const CASE_DISCONNECT_MS = 1000;
// A setting this computer changed keeps the value it was given for this
// long, ms, while the AirPods report the values they pass through on the
// way to it. Modes chosen fast one after the other are reported one by
// one, a second or more late. The last value reported is taken once the
// wait is over without the one that was given: they refused it.
const SETTING_WAIT_MS = 2500;

// Battery parts, as the AirPods number them.
const PART = {0x01: 'headset', 0x02: 'right', 0x04: 'left', 0x08: 'case'};

// Product ids are the p of the device's Modalias (bluetooth:v004CpXXXX);
// the BLE advertisement has the two bytes the other way. Ids and model
// numbers from MagicPodsCore (src/sdk/aap/enums/AapModelIds.h), AppleDB
// (deviceFiles/AirPods, deviceFiles/Beats), LibrePods and EarPort, and
// support.apple.com/109525 for the AirPods; the AirPods report their model
// number in the information message.
//
// kind: 'buds' have a left, a right and a case battery; 'max' have one, and
// one ear sensor (AirPods Max, and Beats with one battery).
// modes: the listening modes, see Pods.modes: 'adaptive' (off, adaptive,
// transparency, noise cancellation), 'anc' (off, transparency, noise
// cancellation), 'ancOnly' (off, noise cancellation), or none.
// symbol: the SF Symbol of the output list and the volume icon, 'buds' or
// 'max'; Beats have none and get the theme's headphones.
// picture: the file in PICTURE_DIR, see dev/airpods-pictures.sh, with a
// colour of colors after it where there are colours: the config's maxColor
// for AirPods Max, its color for Beats, else the first.
const MODELS = [
    // AirPods 1 look as AirPods 2 do.
    {name: 'AirPods', products: [0x2002], numbers: ['A1523', 'A1722'], kind: 'buds', symbol: 'buds', picture: 'airpods-2'},
    {name: 'AirPods', products: [0x200f], numbers: ['A2032', 'A2031'], kind: 'buds', symbol: 'buds', picture: 'airpods-2'},
    {name: 'AirPods', products: [0x2013], numbers: ['A2565', 'A2564'], kind: 'buds', symbol: 'buds', picture: 'airpods-3'},
    {name: 'AirPods 4', products: [0x2019], numbers: ['A3053', 'A3050', 'A3054'], kind: 'buds', symbol: 'buds', picture: 'airpods-4'},
    {
        name: 'AirPods 4', products: [0x201b], numbers: ['A3056', 'A3055', 'A3057'],
        kind: 'buds', symbol: 'buds', modes: 'adaptive', picture: 'airpods-4-anc',
    },
    {
        name: 'AirPods 5', products: [0x2036], numbers: ['A3531', 'A3532', 'A3533'],
        kind: 'buds', symbol: 'buds', modes: 'adaptive', picture: 'airpods-5',
    },
    {
        name: 'AirPods 5', products: [0x2030], numbers: ['A3439', 'A3440', 'A3441'],
        kind: 'buds', symbol: 'buds', modes: 'adaptive', picture: 'airpods-5-wcc',
    },
    {
        name: 'AirPods Pro', products: [0x200e], numbers: ['A2084', 'A2083'],
        kind: 'buds', symbol: 'buds', modes: 'anc', picture: 'airpods-pro-1',
    },
    {
        name: 'AirPods Pro 2', products: [0x2014], numbers: ['A2931', 'A2699', 'A2698', 'A2618', 'A2619'],
        kind: 'buds', symbol: 'buds', modes: 'adaptive', picture: 'airpods-pro-2',
    },
    {
        name: 'AirPods Pro 2', products: [0x2024], numbers: ['A3047', 'A3048', 'A3049'],
        kind: 'buds', symbol: 'buds', modes: 'adaptive', picture: 'airpods-pro-2-usbc',
    },
    // AppleDB gives AirPods Pro 3 a second id, 0x2028.
    {
        name: 'AirPods Pro 3', products: [0x2027, 0x2028], numbers: ['A3063', 'A3064', 'A3065'],
        kind: 'buds', symbol: 'buds', modes: 'adaptive', picture: 'airpods-pro-3',
    },
    {
        name: 'AirPods Max', products: [0x200a], numbers: ['A2096'], kind: 'max', symbol: 'max', modes: 'anc',
        picture: 'airpods-max-2020', colors: ['spacegray', 'silver', 'skyblue', 'pink', 'green'],
    },
    {
        name: 'AirPods Max', products: [0x201f], numbers: ['A3184'], kind: 'max', symbol: 'max', modes: 'anc',
        picture: 'airpods-max-2024', colors: ['midnight', 'starlight', 'blue', 'purple', 'orange'],
    },
    {
        name: 'AirPods Max 2', products: [0x202d], numbers: ['A3454'], kind: 'max', symbol: 'max', modes: 'adaptive',
        picture: 'airpods-max-2024', colors: ['midnight', 'starlight', 'blue', 'purple', 'orange', 'red'],
    },
    // Beats. Those with one battery report it as the headset's.
    {name: 'Powerbeats3', products: [0x2003], numbers: ['A1747'], kind: 'max'},
    {name: 'BeatsX', products: [0x2005], numbers: ['A1763'], kind: 'max'},
    {name: 'Beats Solo3', products: [0x2006], numbers: ['A1796'], kind: 'max'},
    // AppleDB gives Beats Studio3 a second id, 0x2007.
    {name: 'Beats Studio3', products: [0x2009, 0x2007], numbers: ['A1914'], kind: 'max', modes: 'ancOnly'},
    {name: 'Powerbeats Pro', products: [0x200b], numbers: ['A2047', 'A2048', 'A2453', 'A2454'], kind: 'buds'},
    {name: 'Beats Solo Pro', products: [0x200c], numbers: ['A1881'], kind: 'max', modes: 'anc'},
    {name: 'Powerbeats', products: [0x200d], numbers: ['A2015'], kind: 'max'},
    {
        name: 'Beats Flex', products: [0x2010], numbers: ['A2295'], kind: 'max',
        picture: 'beats-flex', colors: ['black', 'yellow', 'gray', 'blue'],
    },
    {name: 'Beats Studio Buds', products: [0x2011], numbers: ['A2512', 'A2513'], kind: 'buds', modes: 'anc'},
    {name: 'Beats Fit Pro', products: [0x2012], numbers: ['A2576', 'A2577'], kind: 'buds', modes: 'anc', picture: 'beats-fit-pro'},
    {
        name: 'Beats Studio Buds +', products: [0x2016], numbers: ['A2871', 'A2872', 'A2952'], kind: 'buds', modes: 'anc',
        picture: 'beats-studio-buds-plus', colors: ['black', 'ivory', 'transparent'],
    },
    {
        name: 'Beats Studio Pro', products: [0x2017], numbers: ['A2924'], kind: 'max', modes: 'anc',
        picture: 'beats-studio-pro', colors: ['black', 'navy', 'sandstone', 'brown'],
    },
    {
        name: 'Powerbeats Pro 2', products: [0x201d], numbers: ['A3157', 'A3158', 'A3159'], kind: 'buds', modes: 'anc',
        picture: 'powerbeats-pro-2', colors: ['black', 'sand', 'orange', 'purple'],
    },
    {
        name: 'Beats Solo 4', products: [0x2025], numbers: ['A3140'], kind: 'max',
        picture: 'beats-solo-4', colors: ['black', 'pink', 'blue'],
    },
    {
        name: 'Beats Solo Buds', products: [0x2026], numbers: ['A3150', 'A3151', 'A3153'], kind: 'buds',
        picture: 'beats-solo-buds', colors: ['black', 'purple', 'gray', 'red'],
    },
    {
        name: 'Powerbeats Fit', products: [0x202f], numbers: ['A3476', 'A3477'], kind: 'buds', modes: 'anc',
        picture: 'powerbeats-fit', colors: ['black', 'gray', 'pink', 'orange'],
    },
    {
        name: 'Beats 360', products: [0x2038], numbers: ['A3577'], kind: 'max', modes: 'anc',
        picture: 'beats-360', colors: ['black', 'cloud', 'sky', 'pink'],
    },
];

// The paths of the AirPods another device had last (Pods.leftForOther).
// Kept on globalThis: the shell keeps it while the extension is turned off
// and on again, and AirPods that BlueZ connects right after that would
// otherwise take the sound from the other device.
globalThis.kelpshellLeftForOther ??= new Set();
const LEFT_FOR_OTHER = globalThis.kelpshellLeftForOther;

export const PICTURE_DIR = GLib.build_filenamev([GLib.get_user_data_dir(), 'kelpshell', 'airpods']);

/**
 * An AirPods icon by its name: Apple's symbol where dev/airpods-symbols.sh
 * wrote it, else the one in data/icons, else null.
 */
export function airpodsSymbol(name) {
    const own = Gio.File.new_for_path(GLib.build_filenamev([PICTURE_DIR, 'symbols', `${name}.svg`]));
    if (own.query_exists(null))
        return Gio.FileIcon.new(own);
    const uri = GLib.Uri.resolve_relative(import.meta.url, `../data/icons/${name}.svg`, GLib.UriFlags.NONE);
    const file = Gio.File.new_for_uri(uri);
    return file.query_exists(null) ? Gio.FileIcon.new(file) : null;
}

/** An icon of AirPods: a pair of buds, headphones for AirPods Max, the theme's headphones for Beats. */
export function airpodsIcon(pods) {
    const headphones = Gio.ThemedIcon.new('audio-headphones-symbolic');
    if (pods.symbol === 'max')
        return airpodsSymbol('kelp-airpods-max-symbolic') ?? headphones;
    if (pods.symbol === 'buds')
        return airpodsSymbol('kelp-airpods-symbolic') ?? headphones;
    return headphones;
}

const KEYS_FILE = GLib.build_filenamev([GLib.get_user_state_dir(), 'kelpshell', 'airpods-keys.json']);

// A part at or under these, not charging, gives a notification.
const LOW_BATTERY = [20, 10];

// The audio sink profile. AirPods whose control channel is open and that have
// no PipeWire output this long after it opened, or after WirePlumber
// started again (it does at each login, while BlueZ keeps the AirPods
// connected), get this profile connected again, at most AUDIO_TRIES times.
// A check while a connection still sets up its audio does no harm: BlueZ
// answers AlreadyConnected or InProgress, and the next check looks again.
const A2DP_SINK_UUID = '0000110b-0000-1000-8000-00805f9b34fb';
const AUDIO_CHECK_MS = 2000;
const AUDIO_TRIES = 3;

// Tries of ConnectProfile for one connection of the audio, 3 s apart.
// BlueZ can still be busy with the audio profiles at the first.
const CONNECT_TRIES = 3;

// The keys are asked for this long after the channel opened, as EarPort
// does: the AirPods answer the first messages first.
const KEYS_DELAY_MS = 2000;

// Switching, ms (EarPort's handoff.c and tipi.c, where each is explained).
// What plays here is paused only once another device has kept the AirPods
// this long. A phone takes them for a short sound of its own, a
// notification or its Spotify showing what plays here, and gives them
// back about 2 s later: with 150 ms that paused the music here each time.
const HANDOFF_KEEP_MS = 3000;
// How long after the sound to the AirPods stopped they are taken for
// another device's, unless they say they play from here.
const HANDOFF_LOST_MS = 1500;
// AVRCP's absolute volume, as BlueZ gives it on MediaTransport1.
const TRANSPORT_VOLUME_MAX = 127;
// After AirPods that another device had play from here again, the volume
// kept here is sent back to them in place of one they send, see
// AirPods.resendVolume.
const VOLUME_KEEP_MS = 3000;
// AirPods that are not worn give the sound back this long after their
// channel opened (AirPods._defaultSinkChanged).
const OUTPUT_GIVE_BACK_MS = 15000;
// AirPods worn as they connect wait this long at most for their output, and
// look for it this often (Manager._outputWhenThere).
const OUTPUT_WAIT_MS = 5000;
const OUTPUT_WAIT_STEP_MS = 250;
// BlueZ connects again the devices connected before a suspend 2 s after the
// wake; AirPods answered in 4.4 s.
const WAKE_RECONNECT_MS = 15000;
// After a claim: the AirPods answered one in 130 ms.
const HANDOFF_PLAY_DELAY_MS = 150;
// AirPods that go to another device this soon after playback started here
// are taken back, at most HANDOFF_RECLAIMS times, and nothing is paused:
// a phone whose Spotify shows that it plays on this computer takes them
// for its own sound a second or two after it starts here, and pausing for
// that stopped what had just started.
const HANDOFF_SPURIOUS_MS = 5000;
// AirPods that drop this computer while it plays to them, with a player
// still playing here, are connected again this long after: an iPhone whose
// Spotify shows that it plays here (Spotify Connect) takes them for a
// moment, and they leave this computer without moving the sound.
const RETURN_MS = 1500;
// At most this many such returns in RETURN_WINDOW_MS, so that AirPods that
// keep going to the other device are left to it.
const RETURN_TRIES = 2;
const RETURN_WINDOW_MS = 60000;
const HANDOFF_RECLAIMS = 2;
const HANDOFF_SETTLE_MS = 1500;
// A restart that did not bring the AirPods back is followed by the other
// way this long after it started.
const HANDOFF_CHECK_MS = 1200;
const TIPI_RECONNECT_FIRST_MS = 2000;
const TIPI_RECONNECT_NEXT_MS = 5000;
const TIPI_RECONNECT_TRIES = 3;
const TIPI_SWAP_WINDOW_MS = 10000;
const TIPI_AGAIN_MS = 10000;
// At most one claim of _claimIfPlaying in this long.
const TIPI_CLAIM_EVERY_MS = 5000;

// In the hosts table.
const HOST_CONNECTED = 0x02;   // status
const HOST_PLAYS = 0x02;       // flags: the one they play from

// The BLE advertisement.
const ADVERT_TYPE = 0x07;
const ADVERT_IN_EAR = 0x02 | 0x08;
const ADVERT_BOTH_IN_CASE = 0x04;
const ADVERT_PRIMARY_LEFT = 0x20;
// Set while the lid is closed (AirPods Pro 3, 4/12/2026). The low bits
// count the openings.
const ADVERT_LID_CLOSED = 0x08;
// What the AirPods do with their current host (byte 10).
const HOST_STATE_NONE = 0x00;
const HOST_STATE_IDLE = 0x04;
// The low bits of the host state; the high ones vary (0x44 seen for idle).
const HOST_STATE_MASK = 0x0f;
// Advertisements weaker than this are not of AirPods near this computer.
// It is also the floor of the scan, which BlueZ reports to every client on
// the system bus: at -80 a crowded place gave 190 reports a second from 156
// devices, most of them 70 to 80 dB down, and WirePlumber spent 17% of a
// core reading them. The user's AirPods Pro, worn and in their case opened
// and closed at and away from the laptop, came in at -68 to -38 dB; -75
// leaves 7 dB for the signal to swing.
const ADVERT_RSSI = -75;
// The advertisement monitor kelpshell registers with BlueZ.
const MONITOR_ROOT = '/dev/kelpshell/AirPodsMonitor';
const MONITOR_XML = `<node>
  <interface name="org.bluez.AdvertisementMonitor1">
    <method name="Release"/>
    <method name="Activate"/>
    <method name="DeviceFound"><arg type="o" direction="in"/></method>
    <method name="DeviceLost"><arg type="o" direction="in"/></method>
    <property name="Type" type="s" access="read"/>
    <property name="Patterns" type="a(yyay)" access="read"/>
  </interface>
</node>`;
// The advertising data type of manufacturer data.
const AD_MANUFACTURER = 0xff;
// Without their IRK, AirPods of the same model this close are taken for
// the user's.
const ADVERT_RSSI_UNKEYED = -60;
// An advertisement older than this says nothing about the AirPods now.
const ADVERT_FRESH_MS = 10000;
// A connection from an advertisement at most this often.
const ADVERT_CONNECT_MS = 15000;
// A connection in progress that is not ours and has not ended after
// STUCK_MS is cancelled and made again, at most once in STUCK_AGAIN_MS
// (Pods._busyLater).
const STUCK_MS = 8000;
const STUCK_AGAIN_MS = 60000;

// Starts the sound to the AirPods again, so that it comes from this
// computer (EarPort's audio_route.c). $1: the address as in PipeWire's sink
// names, $2: "output" (the sink is suspended for a moment, which brought
// them back in about 0.4 s) or "streams" (what plays to them goes to a
// muted sink for a moment, so nothing plays on the speakers meanwhile).
const RESTART_SCRIPT = `sink=$(pactl list sinks short | awk -v p="bluez_output.$1." 'index($2, p) == 1 { print $1; exit }')
[ -n "$sink" ] || exit 2
restart_output() {
  pactl suspend-sink "$sink" 1 && sleep 0.15 && pactl suspend-sink "$sink" 0 || exit 4
  exit 0
}
[ "$2" = output ] && restart_output
inputs=$(pactl list sink-inputs | awk -v s="$sink" '/^Sink Input #/ { id = substr($3, 2) } /^\\tSink: / { on = ($2 == s) } /^\\tCorked: no/ { if (on) print id }')
[ -n "$inputs" ] || exit 3
module=$(pactl load-module module-null-sink sink_name=kelpshell_handoff sink_properties=device.description=Kelpshell) || exit 4
sleep 0.15
for i in $inputs; do pactl move-sink-input "$i" kelpshell_handoff; done
sleep 0.15
for i in $inputs; do pactl move-sink-input "$i" "$sink"; done
sleep 0.3
pactl unload-module "$module"
`;

// Holds back or lets go the sound to the AirPods while another device has
// them. $1: the address as in PipeWire's sink names, $2: "hold" or
// "release". Pausing the players here is not enough: a browser tab or
// Easy Effects keeps a stream open, PipeWire opens the AirPods' audio
// again for it, and the AirPods come back to this computer and cut the
// other device off. Held, everything that plays to them goes to a muted
// sink; let go, it goes back to them (or to the default sink, if they left).
const HOLD_SCRIPT = `held=kelpshell_held
sink=$(pactl list sinks short | awk -v p="bluez_output.$1." 'index($2, p) == 1 { print $2; exit }')
inputs_on() {
  pactl list sink-inputs | awk -v s="$(pactl list sinks short | awk -v n="$1" '$2 == n { print $1 }')" '/^Sink Input #/ { id = substr($3, 2) } /^\tSink: / { if ($2 == s) print id }'
}
if [ "$2" = hold ]; then
  [ -n "$sink" ] || exit 2
  pactl list sinks short | awk '{ print $2 }' | grep -qx "$held" ||
    pactl load-module module-null-sink sink_name=$held sink_properties=device.description=Kelpshell >/dev/null || exit 4
  for i in $(inputs_on "$sink"); do pactl move-sink-input "$i" $held; done
  exit 0
fi
to=\${sink:-@DEFAULT_SINK@}
pactl list sinks short | awk '{ print $2 }' | grep -qx "$held" || exit 0
for i in $(inputs_on $held); do pactl move-sink-input "$i" "$to"; done
for m in $(pactl list modules short | awk -v h="sink_name=$held" 'index($0, h) { print $1 }'); do pactl unload-module "$m"; done
`;

// How many times closeStreams() waits for a read or a write to end.
const CLOSE_TRIES = 50;

function log(message) {
    console.log(`kelpshell: AirPods: ${message}`);
}

/**
 * Close the streams of a channel whose operations were cancelled. A stream
 * with a read or a write still pending refuses to close, and the cancelled
 * operation only ends when its callback has run, so this waits for that.
 */
function closeStreams(input, output, tries = CLOSE_TRIES) {
    if ((input.has_pending() || output.has_pending()) && tries > 0) {
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            closeStreams(input, output, tries - 1);
            return GLib.SOURCE_REMOVE;
        });
        return;
    }
    // The output first: the input owns the socket.
    for (const stream of [output, input]) {
        try {
            stream.close(null);
        } catch (e) {
            console.warn(`kelpshell: AirPods channel: ${e.message}`);
        }
    }
}

function bytesOf(list) {
    return new GLib.Bytes(Uint8Array.from(list));
}

function hex(bytes) {
    return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
}

function unhex(text) {
    return Uint8Array.from((text ?? '').match(/../g) ?? [], x => parseInt(x, 16));
}

/** "AA:BB:CC:DD:EE:FF" of six bytes in the order given. */
function addressOf(bytes) {
    return [...bytes].map(b => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
}

/**
 * Whether a resolvable private address belongs to the device with this IRK
 * (16 bytes, least significant first as the AirPods send it). Bluetooth
 * Core Vol 3 Part H 2.2.2: hash = AES-128(IRK, 0^104 || prand) mod 2^24,
 * most significant byte first.
 */
function addressMatches(irk, address) {
    const b = address.split(':').map(x => parseInt(x, 16));
    if (b.length !== 6 || (b[0] & 0xc0) !== 0x40)
        return false;
    const key = Uint8Array.from(irk).reverse();
    const block = new Uint8Array(16);
    block.set(b.slice(0, 3), 13);
    const out = aesEncrypt(key, block);
    return out[13] === b[3] && out[14] === b[4] && out[15] === b[5];
}

/** {level, charging} of a decrypted battery byte, or null. */
function advertLevel(byte) {
    const level = byte & 0x7f;
    return level > 100 ? null : {level, charging: (byte & 0x80) !== 0};
}

/**
 * The AirPods advertisement in Apple's manufacturer data, or null:
 * [07] [length] [01 paired] [model:2] [status] [batteries:2] [lid] [colour]
 * [host state] ... [encrypted:16].
 */
function parseAdvert(data) {
    for (let i = 0; i + 2 <= data.length; i += 2 + data[i + 1]) {
        const entry = data.slice(i, i + 2 + data[i + 1]);
        if (entry[0] !== ADVERT_TYPE || entry.length < 11 || entry[2] !== 0x01)
            continue;
        const status = entry[5];
        return {
            entry,
            model: (entry[3] << 8) | entry[4],
            inEar: (status & ADVERT_IN_EAR) !== 0,
            bothInCase: (status & ADVERT_BOTH_IN_CASE) !== 0,
            primaryLeft: (status & ADVERT_PRIMARY_LEFT) !== 0,
            lidOpen: (entry[8] & ADVERT_LID_CLOSED) === 0,
            color: entry[9],
            hostState: entry[10],
        };
    }
    return null;
}

/**
 * Pause and play again around another device having the AirPods
 * (EarPort's handoff.c). callbacks: pause(), resume(), restart(how),
 * hold(on), and kept(), called when another device has kept them.
 */
class Handoff {
    constructor(callbacks) {
        this._cb = callbacks;
        this._ids = {};
        this.taken = false;     // another device had them since this one
        // The sound to them stopped and nothing has played to them since:
        // their output stays broken until it is started again, also after
        // their channel closed and opened.
        this._lostSound = false;
        this.here = false;      // they play from this computer
        this._source = null;
        this._call = false;
        this._paused = false;
        this._triedAgain = false;
        this._how = 'streams';
        this._startedAt = 0;    // monotonic µs: playback last started here
        this._reclaims = 0;     // times taken back since then
    }

    _cancel(name) {
        if (this._ids[name])
            GLib.source_remove(this._ids[name]);
        this._ids[name] = 0;
    }

    _after(name, ms, fn) {
        this._cancel(name);
        this._ids[name] = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._ids[name] = 0;
            fn();
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        for (const name of Object.keys(this._ids))
            this._cancel(name);
    }

    _restartIn(ms, how = 'output') {
        this._cancel('check');
        this._how = how;
        this._after('restart', ms, () => {
            this._triedAgain = false;
            this._cb.restart(this._how);
            this._after('check', HANDOFF_CHECK_MS, () => this._check());
        });
    }

    _check() {
        // AirPods that report no source give no sign the sound came back:
        // one restart is enough.
        if (this.here || this._triedAgain || this._source === null)
            return;
        // The AirPods did not come back: once more, with the streams.
        this._triedAgain = true;
        this._cb.restart('streams');
        this._after('check', HANDOFF_CHECK_MS, () => this._check());
    }

    /** source: 'computer', 'other', 'none', or null once the channel closed. */
    sourceChanged(source, call) {
        // A ringing iPhone may start as media: a call until they are let go.
        if (call && source === 'other' && !this._call)
            this._call = true;
        if (source === this._source)
            return;
        const wasHere = this._source === 'computer';
        this._source = source;
        this.here = source === 'computer';

        if (source === 'other' && !call && this._startedAt &&
            GLib.get_monotonic_time() - this._startedAt < HANDOFF_SPURIOUS_MS * 1000 &&
            this._reclaims < HANDOFF_RECLAIMS) {
            this._reclaims++;
            log('another device took the AirPods as playback started here: taking them back');
            this._cb.reclaim();
            return;
        }
        if (source === 'other') {
            this._cancel('restart');
            this._cancel('resume');
            this._cancel('check');
            this.taken = true;
            if (this._paused)
                this._call ||= call;
            else
                this._call = call;
            if (!this._ids.keep) {
                this._after('keep', HANDOFF_KEEP_MS, () => {
                    if (this._paused)
                        return;
                    log('another device kept the AirPods: pausing here');
                    this._paused = true;
                    this._cb.pause();
                    this._cb.hold(true);
                    this._cb.kept(wasHere);
                });
            }
        } else if (source === 'none') {
            if (this._ids.keep) {
                // Only for a moment: what was playing here plays again.
                this._cancel('keep');
                this._restartIn(HANDOFF_SETTLE_MS);
            } else if (this._paused && this._call) {
                // A call on the other device ended: back here, as on a Mac.
                // Not after media there: a pause between two tracks on the
                // iPhone is no end of it.
                this._after('resume', HANDOFF_SETTLE_MS, () => {
                    log('the call on the other device ended: playing again here');
                    this._paused = false;
                    this._cb.hold(false);
                    this._cb.resume();
                    this._restartIn(HANDOFF_PLAY_DELAY_MS);
                });
            }
        } else {
            // Back here, or the channel closed.
            for (const name of Object.keys(this._ids))
                this._cancel(name);
            this._cb.hold(false);
            this.taken = false;
            if (source === 'computer')
                this._lostSound = false;
            this._call = false;
            this._paused = false;
        }
    }

    /**
     * The sound to the AirPods stopped while players here played, and the
     * AirPods said nothing of another device: one took them all the same.
     */
    transportLost(playsHere) {
        if (this._paused || this._source === 'other')
            return;
        // The sound stops for a moment also when the AirPods switch codec or
        // the sound here is started again: they are taken only if they do
        // not say a while later that they play from here.
        this._after('lost', HANDOFF_LOST_MS, () => {
            if (this._paused || this._source === 'other' || playsHere())
                return;
            this._lost();
        });
    }

    _lost() {
        log('the sound to the AirPods stopped while playing: another device took them');
        this.taken = true;
        this._lostSound = true;
        this._call = false;
        this._paused = true;
        this._cb.pause(() => this._cb.kept(true));
        this._cb.hold(true);
    }

    /** The user wants them here: what was paused plays, the sound comes back. */
    useHere() {
        this._cancel('resume');
        this._cb.hold(false);
        if (this._paused) {
            this._paused = false;
            this._cb.resume();
        }
        this._restartIn(HANDOFF_PLAY_DELAY_MS);
    }

    playbackStarted() {
        const now = GLib.get_monotonic_time();
        if (now - this._startedAt > HANDOFF_SPURIOUS_MS * 1000)
            this._reclaims = 0;
        this._startedAt = now;
        // Only AirPods that report their source say whether another device
        // still has them. After the sound to them stopped, playback started
        // here starts their output again whatever they report: PipeWire
        // leaves it in an error state until then.
        if ((this.taken && this._source !== null) || this._lostSound) {
            this._paused = false;
            this._cb.hold(false);
            this._restartIn(HANDOFF_PLAY_DELAY_MS);
        }
    }
}

/**
 * Keeping the AirPods shared with another Apple device (EarPort's tipi.c).
 * callbacks: send(list), reconnect().
 */
class Tipi {
    constructor(callbacks) {
        this._cb = callbacks;
        this._reconnectId = 0;
        this._tries = 0;
        this._reconnecting = false;
        this._backAt = 0;
        this._reset();
    }

    _reset() {
        this._playingHere = false;
        this._known = false;
        this._myFlags = 0;
        this._other = '';
        this._otherConnected = false;
        this._primaryIn = false;
        this._secondaryIn = false;
        this._primaryOutAt = 0;
        this._inCase = false;
    }

    _cancelReconnect() {
        if (this._reconnectId)
            GLib.source_remove(this._reconnectId);
        this._reconnectId = 0;
        this._tries = 0;
        this._reconnecting = false;
    }

    destroy() {
        this._cancelReconnect();
        this._reset();
    }

    /** Both buds are in the case. */
    get inCase() {
        return this._inCase;
    }

    /** The other host the AirPods are connected to, or ''. */
    get other() {
        return this._other;
    }

    linkOpened() {
        this._backAt = this._reconnecting ? GLib.get_monotonic_time() : 0;
        this._cancelReconnect();
        this._reset();
    }

    /** hosts: [{address, status, flags}]; me: this computer's address. */
    hostsChanged(hosts, me) {
        this._known = false;
        this._other = '';
        this._otherConnected = false;
        for (const host of hosts) {
            if (me && host.address === me) {
                this._known = true;
                this._myFlags = host.flags;
            } else if (host.status !== 0 && !this._otherConnected) {
                this._other = host.address;
                this._otherConnected = host.status === HOST_CONNECTED;
            }
        }
        this._claimIfPlaying();
    }

    earsChanged(primaryIn, secondaryIn, inCase) {
        this._inCase = inCase;
        if (this._primaryIn && !primaryIn)
            this._primaryOutAt = GLib.get_monotonic_time();
        else if (primaryIn)
            this._primaryOutAt = 0;
        this._primaryIn = primaryIn;
        this._secondaryIn = secondaryIn;
    }

    /** Tell the AirPods this computer plays. */
    claim() {
        this._cb.send([...HEADER, OP_CONTROL, 0x00, CONTROL.ownsConnection, 0x01, 0x00, 0x00, 0x00]);
    }

    /** A player started here: tell the AirPods this computer plays. */
    playbackStarted() {
        if (!this._known || !this._other || (this._myFlags & HOST_PLAYS))
            return;
        log('playback started here: claiming the AirPods');
        this._cb.send([...HEADER, OP_CONTROL, 0x00, CONTROL.ownsConnection, 0x01, 0x00, 0x00, 0x00]);
    }

    sourceChanged(source) {
        this._playingHere = source === 'computer';
        this._claimIfPlaying();
    }

    /**
     * They play from here while the hosts table has another device as the
     * one they play from: claimed, as a Mac does. Unclaimed, they went back
     * to the iPhone some 30 s later and dropped this computer.
     */
    _claimIfPlaying() {
        if (!this._playingHere || !this._known || !this._other || (this._myFlags & HOST_PLAYS))
            return;
        const now = GLib.get_monotonic_time();
        if (now - (this._claimedAt ?? 0) < TIPI_CLAIM_EVERY_MS * 1000)
            return;
        this._claimedAt = now;
        log('playing from here with another device marked in use: claiming the AirPods');
        this.claim();
    }

    /** Whether the hosts table has this computer as the one they play from. */
    get playsHere() {
        return this._known && (this._myFlags & HOST_PLAYS) !== 0;
    }

    /** left: the AirPods closed the channel, not this computer. */
    linkClosed(left) {
        const now = GLib.get_monotonic_time();
        const swapping = this._secondaryIn && this._primaryOutAt > 0 &&
            now - this._primaryOutAt < TIPI_SWAP_WINDOW_MS * 1000;
        const again = this._backAt > 0 && now - this._backAt < TIPI_AGAIN_MS * 1000;
        const dropped = left && this._known && this._other && !(this._myFlags & HOST_PLAYS) &&
            swapping && !again;
        this._reset();
        if (!dropped || this._reconnectId)
            return;
        // Left for the other device as the pods switched: back, as an iPhone does.
        this._tries = 0;
        this._reconnecting = true;
        const attempt = () => {
            this._tries++;
            this._cb.reconnect();
            const last = this._tries >= TIPI_RECONNECT_TRIES;
            this._reconnectId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
                last ? TIPI_AGAIN_MS : TIPI_RECONNECT_NEXT_MS, () => {
                    this._reconnectId = 0;
                    if (last)
                        this._reconnecting = false;
                    else
                        attempt();
                    return GLib.SOURCE_REMOVE;
                });
        };
        this._reconnectId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TIPI_RECONNECT_FIRST_MS, () => {
            this._reconnectId = 0;
            attempt();
            return GLib.SOURCE_REMOVE;
        });
    }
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
        this._keysId = 0;
        this._caseId = 0;
        this._connectedAt = 0;
        /**
         * Another device took them from here, and nothing has played here
         * or chosen them here since: they are that device's, as AirPods
         * stay with the device they were last used with. An opened case
         * then leaves them to it (Manager._maybeConnect).
         */
        this._left = LEFT_FOR_OTHER.has(path);
        /** The last advertisement of these AirPods: {lidOpen, inEar, hostState, battery, at}. */
        this.advert = null;
        this._reset();
        const modalias = this._get('Modalias') ?? '';
        const match = /p([0-9a-f]{4})/i.exec(modalias);
        this.product = match ? parseInt(match[1], 16) : 0;
        this.model = MODELS.find(m => m.products.includes(this.product)) ?? null;

        this._handoff = new Handoff({
            pause: then => manager.pauseFor('handoff', then),
            resume: () => manager.resumeFor('handoff'),
            restart: how => manager.restartAudio(this, how),
            hold: on => manager.holdAudio(this, on),
            kept: wasHere => manager.moved(this, wasHere),
            reclaim: () => this._tipi.claim(),
        });
        this._tipi = new Tipi({
            send: list => this._send(list),
            reconnect: () => this.connect(),
        });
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
        // id -> {value, reported, timer}: a setting sent and not yet reported back.
        this._sent = new Map();
        this.speaking = false;
        /** Every part has reported its battery since the channel opened. */
        this.ready = false;
        /** Where the AirPods play from: 'computer', 'other', 'none', or null. */
        this.source = null;
        /** When the channel opened (monotonic µs). */
        this.openedAt = 0;
        /** The output before theirs, while their ears are not known yet. */
        this.outputBefore = null;
        /** The sound is kept off them (AirPods._defaultSinkChanged). */
        this.keptOff = false;
    }

    get leftForOther() {
        return this._left;
    }

    /** Kept in LEFT_FOR_OTHER as well, for the extension after a reload. */
    set leftForOther(left) {
        this._left = left;
        if (left)
            LEFT_FOR_OTHER.add(this.path);
        else
            LEFT_FOR_OTHER.delete(this.path);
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

    /**
     * The listening modes these AirPods have, in the order macOS shows them;
     * none for a model without them. An unknown model gets those it
     * reports.
     */
    get modes() {
        let has = this.mode === MODE.ADAPTIVE ? 'adaptive' : 'anc';
        if (this.model)
            has = this.model.modes ?? null;
        if (!has)
            return [];
        const modes = [MODE.OFF];
        if (has === 'adaptive' || this.mode === MODE.ADAPTIVE)
            modes.push(MODE.ADAPTIVE);
        if (has !== 'ancOnly')
            modes.push(MODE.TRANSPARENCY);
        modes.push(MODE.ANC);
        return modes;
    }

    /** 'buds', 'max', or null for the theme's headphones. */
    get symbol() {
        if (this.model)
            return this.model.symbol ?? null;
        return this.kind;
    }

    /** The parts in an ear, or 1 for AirPods Max on a head. */
    get inEar() {
        if (!this.ears)
            return null;
        if (this.kind === 'max')
            return this.ears[0] === IN_EAR ? 1 : 0;
        return this.ears.filter(e => e === IN_EAR).length;
    }

    /** The product id as the BLE advertisement has it. */
    get advertModel() {
        return ((this.product & 0xff) << 8) | (this.product >> 8);
    }

    /** The file of the picture, which may not exist. */
    get picture() {
        const model = this.model;
        if (!model?.picture)
            return null;
        let name = model.picture;
        if (model.colors) {
            const values = this._manager.values;
            const wanted = model.symbol === 'max' ? values.maxColor : values.color;
            name += `-${model.colors.includes(wanted) ? wanted : model.colors[0]}`;
        }
        return Gio.File.new_for_path(GLib.build_filenamev([PICTURE_DIR, `${name}.png`]));
    }

    get displayModel() {
        return this.model?.name ?? (this.kind === 'max' ? 'AirPods Max' : 'AirPods');
    }

    /** The name of the other device the AirPods are with, or null. */
    /** BlueZ's audio stream to the AirPods stopped or went away. */
    transportLost() {
        if (this.open && this._manager.switching && this._manager.playsTo(this) &&
            !this._manager.restarting) {
            this._handoff.transportLost(() =>
                this.source === 'computer' || this._tipi.playsHere);
        }
    }

    get otherDevice() {
        const other = this._tipi.other;
        return other ? this._manager.deviceName(other) : null;
    }

    /** Connect the audio, and with it the control channel. */
    connect() {
        this._connectedAt = GLib.get_monotonic_time();
        const ours = this._connecting;
        this._connecting = true;
        this._proxy.call('Connect', null, Gio.DBusCallFlags.NONE, 30000, null, (proxy, result) => {
            this._connecting = ours;
            try {
                proxy.call_finish(result);
            } catch (e) {
                if (/InProgress/.test(e.message) && !ours)
                    this._busyLater();
                else if (!/AlreadyConnected|InProgress/.test(e.message))
                    console.warn(`kelpshell: connecting ${this.name}: ${e.message}`);
                this._manager.connectFailed(this);
            }
        });
    }

    /**
     * BlueZ says a connection is in progress that is not one of ours. One
     * that has not ended STUCK_MS later is cancelled with Disconnect and
     * made again, at most once in STUCK_AGAIN_MS: on 2026-12-12 one stayed
     * in progress for minutes, BlueZ refused every Connect with
     * br-connection-busy, and a Disconnect then a Connect worked at once.
     */
    _busyLater() {
        if (this._busyId)
            return;
        this._busyId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, STUCK_MS, () => {
            this._busyId = 0;
            const now = GLib.get_monotonic_time();
            if (this.connected || this._connecting ||
                (this._unstuckAt && now - this._unstuckAt < STUCK_AGAIN_MS * 1000))
                return GLib.SOURCE_REMOVE;
            this._unstuckAt = now;
            log(`${this.name}: a connection stayed in progress for ${STUCK_MS} ms, cancelling it`);
            this._proxy.call('Disconnect', null, Gio.DBusCallFlags.NONE, 10000, null, (proxy, result) => {
                try {
                    proxy.call_finish(result);
                } catch (e) {
                    console.warn(`kelpshell: cancelling the connection of ${this.name}: ${e.message}`);
                }
                if (!this.connected)
                    this.connect();
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Whether they are here, or come here by themselves once a bud is out
     * of the case: free, and this computer had them last
     * (Manager._maybeConnect).
     */
    get connectsHere() {
        if (this.connected || this.open)
            return true;
        const a = this.freshAdvert;
        return !!a && (a.hostState & HOST_STATE_MASK) === HOST_STATE_NONE && !this.leftForOther;
    }

    /** ms since connect() was last called. */
    get sinceConnect() {
        return this._connectedAt ? (GLib.get_monotonic_time() - this._connectedAt) / 1000 : Infinity;
    }

    /** The audio connected or went: open the control channel, or forget it. */
    syncConnected() {
        if (!this.connected) {
            this.close(true);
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
                    const already = /AlreadyConnected/.test(e.message);
                    // The channel can be open already: NewConnection came.
                    if (this.open || !this.connected || already || ++this._tries >= CONNECT_TRIES) {
                        if (!this.open && !already)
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

    /**
     * In AUDIO_CHECK_MS: connected AirPods with no output get their audio
     * profile connected again.
     */
    checkAudioSoon() {
        if (this._audioId)
            GLib.source_remove(this._audioId);
        this._audioId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, AUDIO_CHECK_MS, () => {
            this._audioId = 0;
            if (!this.open || !this.connected || this._manager.hasOutput(this) ||
                (this._audioTries ?? 0) >= AUDIO_TRIES)
                return GLib.SOURCE_REMOVE;
            this._audioTries = (this._audioTries ?? 0) + 1;
            log(`${this.name}: connected with no output: connecting the audio`);
            this._proxy.call('ConnectProfile', new GLib.Variant('(s)', [A2DP_SINK_UUID]),
                Gio.DBusCallFlags.NONE, 15000, null, (proxy, result) => {
                    try {
                        proxy.call_finish(result);
                    } catch (e) {
                        if (!/AlreadyConnected|InProgress/.test(e.message))
                            console.warn(`kelpshell: AirPods ${this.name}: audio: ${e.message}`);
                    }
                    if (this.open)
                        this.checkAudioSoon();
                });
            return GLib.SOURCE_REMOVE;
        });
    }

    /** fd: the socket of the channel, which this now owns. */
    attach(fd) {
        this.close(false);
        this._cancellable = new Gio.Cancellable();
        this._input = new GioUnix.InputStream({fd, close_fd: true});
        this._output = new GioUnix.OutputStream({fd, close_fd: false});
        this.open = true;
        this.openedAt = GLib.get_monotonic_time();
        this._logged = new Set();
        log(`${this.name}: channel open`);
        // See _receiveSource: the volume shown here goes to them once they play from here.
        this._playedHere = false;
        this._send(HANDSHAKE);
        this._send(FEATURES);
        this._send(NOTIFICATIONS);
        this._read();
        this._askAgainId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ASK_AGAIN_MS, () => {
            this._askAgainId = 0;
            if (!this.ready && this.ears === null) {
                log(`${this.name}: no battery or ears reported: asking again`);
                this._send(NOTIFICATIONS);
                this._askAgainId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SILENT_MS, () => {
                    this._askAgainId = 0;
                    if (!this.ready && this.ears === null)
                        this._reconnectSilent();
                    return GLib.SOURCE_REMOVE;
                });
            }
            return GLib.SOURCE_REMOVE;
        });
        this._audioTries = 0;
        this.checkAudioSoon();
        if (this._manager.switching)
            this._tipi.linkOpened();
        if (!this._manager.keysOf(this)) {
            this._keysId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, KEYS_DELAY_MS, () => {
                this._keysId = 0;
                this._send(KEYS_REQUEST);
                return GLib.SOURCE_REMOVE;
            });
        }
        this._manager.changed(this);
    }

    /**
     * The channel opened and the AirPods answer nothing on it, not even when
     * asked again: disconnect and connect them, at most once in
     * STUCK_AGAIN_MS. On 2026-12-12 and 2026-12-13 a channel opened again by a
     * reload of kelpshell stayed silent for up to 44 minutes, and both times
     * the left bud played louder than the right until the AirPods connected
     * again; the sound sent to them was even.
     */
    _reconnectSilent() {
        const now = GLib.get_monotonic_time();
        if (!this.connected || (this._unstuckAt && now - this._unstuckAt < STUCK_AGAIN_MS * 1000))
            return;
        this._unstuckAt = now;
        log(`${this.name}: nothing reported on the channel: connecting again`);
        // Closed here first, so the disconnect is not taken for the AirPods
        // going to another device (close, transportLost).
        this.close(false);
        this._proxy.call('Disconnect', null, Gio.DBusCallFlags.NONE, 10000, null, (proxy, result) => {
            try {
                proxy.call_finish(result);
            } catch (e) {
                console.warn(`kelpshell: disconnecting ${this.name}: ${e.message}`);
            }
            this.connect();
        });
    }

    /** left: the AirPods went, not this computer. */
    /** Both buds back in the case: disconnect after CASE_DISCONNECT_MS. */
    _syncCase() {
        const inCase = this.kind === 'buds' && this.ears?.every(e => e === IN_CASE);
        if (!inCase) {
            if (this._caseId)
                GLib.source_remove(this._caseId);
            this._caseId = 0;
            return;
        }
        if (this._caseId)
            return;
        this._caseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CASE_DISCONNECT_MS, () => {
            this._caseId = 0;
            this.disconnectInCase('both in the case');
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Let AirPods whose buds are both in the case go; why: for the log. */
    disconnectInCase(why) {
        if (this._caseId)
            GLib.source_remove(this._caseId);
        this._caseId = 0;
        if (!this.connected)
            return;
        // Taken out again, they connect at once, not ADVERT_CONNECT_MS later.
        this._connectedAt = 0;
        log(`${this.name}: ${why}: disconnecting`);
        this._proxy.call('Disconnect', null, Gio.DBusCallFlags.NONE, 10000, null, (proxy, result) => {
            try {
                proxy.call_finish(result);
            } catch (e) {
                console.warn(`kelpshell: disconnecting ${this.name}: ${e.message}`);
            }
        });
    }

    close(left) {
        if (this._tryId)
            GLib.source_remove(this._tryId);
        this._tryId = 0;
        if (this._caseId)
            GLib.source_remove(this._caseId);
        this._caseId = 0;
        if (this._keysId)
            GLib.source_remove(this._keysId);
        this._keysId = 0;
        if (this._askAgainId)
            GLib.source_remove(this._askAgainId);
        this._askAgainId = 0;
        if (this._audioId)
            GLib.source_remove(this._audioId);
        this._audioId = 0;
        if (!this._input)
            return;
        log(`${this.name}: channel closed${left ? ' by the AirPods' : ''}`);
        this._cancellable.cancel();
        closeStreams(this._input, this._output);
        this._input = this._output = this._cancellable = null;
        this._queue = [];
        this._writing = false;
        const playedHere = this.source === 'computer' || this._tipi.playsHere;
        // They played from here last, the other device has not played since,
        // and they are worn: the AirPods dropped this computer some seconds
        // after the sound here stopped, with the iPhone marked as the one
        // in use but playing nothing. They are still this computer's.
        const stillHere = this._playedHere && !this._wasOther && this.inEar > 0;
        this._handoff.sourceChanged(null, false);
        // Closed by the AirPods with another host there and the buds not
        // put away: they went to that device, unless they played from here
        // and something still plays here, or stillHere.
        if (left && this._tipi.other && !this._tipi.inCase) {
            if (this._manager.switching && (stillHere || (playedHere && this._manager.playingHere)))
                this._returnSoon(stillHere);
            else
                this.leftForOther = true;
        }
        this._tipi.linkClosed(left && this._manager.switching);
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
                if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    this.close(true);
                return;
            }
            if (bytes.get_size() === 0) {
                this.close(true);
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
                const wasInCase = this.ears?.every(e => e === IN_CASE);
                this.ears = [b[6], b[7]];
                if (wasInCase && !this.ears.every(e => e === IN_CASE))
                    this._manager.takenOut(this);
                this._tipi.earsChanged(b[6] === IN_EAR, b[7] === IN_EAR, b[6] === 0x02 || b[7] === 0x02);
                this._manager.earsChanged(this, before);
                this._syncCase();
            }
            break;
        case OP_CONTROL:
            if (b.length >= 8) {
                if (!this._reported(b[6], b[7]))
                    return;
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
            // The AirPods answered: tell them about this computer, as a Mac.
            this._sendSmartRouting();
            break;
        case OP_AUDIO_SOURCE:
            this._receiveSource(b);
            break;
        case OP_HOSTS:
            this._receiveHosts(b);
            break;
        case OP_KEYS:
            this._receiveKeys(b);
            return;
        default:
            // Once a connection for each kind, so the journal shows them.
            if (!this._logged.has(b[4])) {
                this._logged.add(b[4]);
                log(`${this.name}: message ${hex(b)}`);
            }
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

    _sendSmartRouting() {
        if (!this._manager.switching)
            return;
        const t = Math.floor(GLib.get_real_time() / 1000000);
        this._send([...HEADER, OP_SMART_ROUTING, 0x00, 0x04, 0x00, 0x02, 0x00, 0x03, 0x07]);
        this._send([...HEADER, OP_SMART_ROUTING, 0x00, 0x0e, 0x00, 0x03, 0x00, 0x00, 0x01, 0x00, 0x00,
            t & 0xff, (t >> 8) & 0xff, (t >> 16) & 0xff, (t >>> 24) & 0xff, 0x00, 0x00, 0x00, 0x00]);
    }

    /** 04 00 04 00 0E 00 [address, least significant byte first] [type]. */
    _receiveSource(b) {
        // The type: 0 none, 1 a call, 2 media, others (6 from an iPhone)
        // another kind of sound, taken as media.
        if (b.length < 13) {
            log(`${this.name}: source message not understood: ${hex(b)}`);
            return;
        }
        const type = b[12];
        let source = 'none';
        if (type !== 0x00) {
            const address = addressOf(b.slice(6, 12).reverse());
            source = address === this._manager.adapterAddress ? 'computer' : 'other';
        }
        if (source !== this.source)
            log(`${this.name}: playing from ${source}${type === 0x01 ? ' (call)' : ''}`);
        // Another device had them since they last played from here, or they
        // play from here for the first time since their channel opened (at
        // login, for one): their own level may not be the one shown here,
        // which the output of PipeWire restored without telling them.
        if (source === 'other') {
            this._wasOther = true;
        } else if (source === 'computer' && (this._wasOther || !this._playedHere)) {
            // Without an output yet nothing is sent: the next message from
            // them that they play from here tries again.
            if (this._manager.resendVolume(this)) {
                this._wasOther = false;
                this._playedHere = true;
            }
        }
        this.source = source;
        if (source === 'computer')
            this.leftForOther = false;
        if (!this._manager.switching)
            return;
        this._handoff.sourceChanged(source, type === 0x01);
        this._tipi.sourceChanged(source);
    }

    /** 04 00 04 00 2E 00 01 [state] [count] ([address] [status] [flags])... */
    _receiveHosts(b) {
        if (b.length < 9) {
            log(`${this.name}: hosts message not understood: ${hex(b)}`);
            return;
        }
        const hosts = [];
        for (let i = 0; i < b[8] && 9 + i * 8 + 8 <= b.length; i++) {
            const at = 9 + i * 8;
            hosts.push({address: addressOf(b.slice(at, at + 6)), status: b[at + 6], flags: b[at + 7]});
        }
        log(`${this.name}: hosts ${hosts.map(h =>
            `${h.address} status ${h.status} flags ${h.flags}`).join(', ') || 'none'}`);
        if (this._manager.switching)
            this._tipi.hostsChanged(hosts, this._manager.adapterAddress);
    }

    /** 04 00 04 00 31 00 [count], then per key: [type] 00 [length] 00 [key]. */
    _receiveKeys(b) {
        const keys = {};
        let at = 7;
        for (let i = 0; i < (b[6] ?? 0) && at + 4 <= b.length; i++) {
            const type = b[at];
            const length = b[at + 2];
            at += 4;
            if (at + length > b.length)
                break;
            if (length === 16 && type === 0x01)
                keys.irk = hex(b.slice(at, at + 16));
            else if (length === 16 && type === 0x04)
                keys.enc = hex(b.slice(at, at + 16));
            at += length;
        }
        if (keys.irk && keys.enc)
            this._manager.saveKeys(this, keys);
    }

    playbackStarted() {
        if (!this.open || !this._manager.switching)
            return;
        this._tipi.playbackStarted();
        this._handoff.playbackStarted();
    }

    /** Have them play from this computer, as "Move Back" on macOS. */
    claim() {
        this.leftForOther = false;
        this._manager.useKeptOff(this);
        if (!this.open) {
            this.connect();
            return;
        }
        log(`${this.name}: moving them here`);
        this._send([...HEADER, OP_CONTROL, 0x00, CONTROL.ownsConnection, 0x01, 0x00, 0x00, 0x00]);
        this._handoff.useHere();
    }

    /** id: one of CONTROL. */
    setControl(id, value) {
        this._send([...HEADER, OP_CONTROL, 0x00, id, value, 0x00, 0x00, 0x00]);
        // As the AirPods will report it, see SETTING_WAIT_MS.
        const sent = this._sent.get(id);
        if (sent)
            GLib.source_remove(sent.timer);
        const entry = {value, reported: null, timer: 0};
        entry.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTING_WAIT_MS, () => {
            this._sent.delete(id);
            if (entry.reported !== null && entry.reported !== this.settings.get(id)) {
                this.settings.set(id, entry.reported);
                this._manager.changed(this);
            }
            return GLib.SOURCE_REMOVE;
        });
        this._sent.set(id, entry);
        this.settings.set(id, value);
        this._manager.changed(this);
    }

    /**
     * Whether a reported value is shown: not while a value this computer
     * sent for the same setting is on its way, unless it is that value.
     */
    _reported(id, value) {
        const sent = this._sent.get(id);
        if (!sent)
            return true;
        if (value !== sent.value) {
            sent.reported = value;
            return false;
        }
        GLib.source_remove(sent.timer);
        this._sent.delete(id);
        return true;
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

    /**
     * An advertisement of these AirPods. Returns what changed: 'opened'
     * when the lid opened, 'closed' when it closed, 'out' when a bud came
     * out of the open case, or null.
     */
    advertised(advert, keys) {
        let battery = null;
        if (keys?.enc) {
            const plain = aesDecrypt(unhex(keys.enc), advert.entry.slice(-16));
            // [?] [primary pod] [other pod] [case]
            const [primary, other] = [advertLevel(plain[1]), advertLevel(plain[2])];
            battery = {
                left: advert.primaryLeft ? primary : other,
                right: advert.primaryLeft ? other : primary,
                case: advertLevel(plain[3]),
                headset: null,
            };
            if (this.kind === 'max')
                battery = {left: null, right: null, case: null, headset: primary};
        }
        const before = this.advert;
        const now = GLib.get_monotonic_time();
        const fresh = before && now - before.at < ADVERT_FRESH_MS * 1000;
        this.advert = {...advert, battery, at: now};
        // Worn, the lid byte keeps what it had: an opening only with the
        // buds out of the ears.
        // AirPods Max have no lid: the byte means something else.
        if (this.kind !== 'buds')
            return null;
        if (advert.lidOpen && !advert.inEar && !(fresh && before.lidOpen))
            return 'opened';
        // An advertisement can come late: a close after any opening counts.
        if (!advert.lidOpen && before?.lidOpen)
            return 'closed';
        if (advert.lidOpen && !advert.bothInCase && fresh && before.bothInCase)
            return 'out';
        return null;
    }

    /** The last advertisement, if it is recent. */
    get freshAdvert() {
        const a = this.advert;
        return a && GLib.get_monotonic_time() - a.at < ADVERT_FRESH_MS * 1000 ? a : null;
    }

    /** Connect again after RETURN_MS, see RETURN_TRIES. idle: also with nothing playing here. */
    _returnSoon(idle = false) {
        const now = GLib.get_monotonic_time();
        this._returns = (this._returns ?? []).filter(at => now - at < RETURN_WINDOW_MS * 1000);
        if (this._returns.length >= RETURN_TRIES || this._returnId) {
            this.leftForOther = true;
            return;
        }
        this._returns.push(now);
        log(`${this.name}: dropped while still used here: connecting again`);
        this._returnId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RETURN_MS, () => {
            this._returnId = 0;
            if (!this.open && (idle || this._manager.playingHere))
                this.connect();
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        if (this._returnId)
            GLib.source_remove(this._returnId);
        this._returnId = 0;
        if (this._busyId)
            GLib.source_remove(this._busyId);
        this._busyId = 0;
        this.close(false);
        for (const sent of this._sent.values())
            GLib.source_remove(sent.timer);
        this._sent.clear();
        this._handoff.destroy();
        this._tipi.destroy();
        this._proxy.disconnectObject(this);
    }
}

export class AirPods {
    /** values(): the airpods part of the configuration, or null. */
    constructor(values) {
        this._values = values;
        this._handlers = new Map();
        this._nextHandler = 1;
        /** object path -> Pods */
        this._pods = new Map();
        // The players this paused, by reason ('ears', 'handoff'), by bus name.
        this._paused = {ears: new Set(), handoff: new Set()};
        // The volume before a conversation lowered it, and the one it was
        // lowered to: {sink, before, lowered}.
        this._ducked = null;
        this._keys = {};
        this.adapterAddress = '';
        this._adapterPath = null;
        this._scanning = false;
        // How the scan runs: 'monitor', 'discovery' or null.
        this._scanBy = null;
        // Whether BlueZ offers advertisement monitors; null until asked.
        this._monitors = null;
        this._monitorServer = null;
        this._restarting = 0;
    }

    get values() {
        return this._values() ?? DEFAULTS.airpods;
    }

    get switching() {
        return !!this.values.switching;
    }

    enable() {
        this._cancellable = new Gio.Cancellable();
        // When the computer last woke (_defaultSinkChanged).
        this._wokeAt = 0;
        LoginManager.getLoginManager().connectObject('prepare-for-sleep', (_m, about) => {
            if (!about)
                this._wokeAt = GLib.get_monotonic_time();
        }, this);
        this._loadKeys();
        this._profile = Gio.DBusExportedObject.wrapJSObject(PROFILE_XML, this);
        this._profile.export(Gio.DBus.system, PROFILE_PATH);
        this._register(PROFILE_PATH, AAP_UUID, {
            Name: new GLib.Variant('s', 'AirPods'),
            Role: new GLib.Variant('s', 'client'),
            RequireAuthentication: new GLib.Variant('b', true),
            RequireAuthorization: new GLib.Variant('b', false),
            AutoConnect: new GLib.Variant('b', true),
        }, () => {
            this._registered = true;
            // Devices connected before the profile was registered.
            for (const pods of this._pods.values())
                pods.syncConnected();
        });

        // The record carries no service: nothing connects to it, and a
        // socket BlueZ would hand over is closed.
        this._identity = Gio.DBusExportedObject.wrapJSObject(PROFILE_XML, {
            Release() {},
            NewConnectionAsync(_params, invocation) {
                for (const fd of invocation.get_message().get_unix_fd_list()?.steal_fds() ?? [])
                    GLib.close(fd);
                invocation.return_value(null);
            },
            RequestDisconnectionAsync(_params, invocation) {
                invocation.return_value(null);
            },
        });
        this._identity.export(Gio.DBus.system, IDENTITY_PATH);
        this._syncIdentity();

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
                    'object-removed', (_m, object) => {
                        if (object.get_interface('org.bluez.MediaTransport1'))
                            this._podsAt(object.get_object_path())?.transportLost();
                        if (object.get_object_path() === this._adapterPath)
                            this._adapterLost();
                        this._remove(object.get_object_path());
                    },
                    'interface-proxy-properties-changed', (_m, _o, proxy, changed) =>
                        this._propertiesChanged(proxy, changed),
                    this);
                for (const object of this._objects.get_objects())
                    this._add(object);
                this._syncScan();
            });

        // A player that starts playing claims the AirPods, as on a Mac. Only
        // a change to Playing: a player sends Playing again with a new
        // track, and that is not a start.
        this._statuses = new Map();
        this._playbackId = Gio.DBus.session.signal_subscribe(null,
            'org.freedesktop.DBus.Properties', 'PropertiesChanged', '/org/mpris/MediaPlayer2',
            'org.mpris.MediaPlayer2.Player', Gio.DBusSignalFlags.NONE,
            (_c, sender, _path, _iface, _signal, params) => {
                const [, changed] = params.deepUnpack();
                const status = changed.PlaybackStatus?.deepUnpack();
                if (!status)
                    return;
                const before = this._statuses.get(sender);
                this._statuses.set(sender, status);
                if (status === 'Playing' && before !== 'Playing')
                    this._playbackStarted();
            });
        Main.sessionMode.connectObject('updated', () => this._syncScan(), this);

        const control = Volume.getMixerControl();
        this._output = control.get_default_sink();
        control.connectObject(
            'default-sink-changed', () => this._defaultSinkChanged(),
            // WirePlumber started again: the AirPods' audio may not have.
            'state-changed', (_c, state) => {
                if (state !== Gvc.MixerControlState.READY)
                    return;
                for (const pods of this._pods.values()) {
                    pods._audioTries = 0;
                    pods.checkAudioSoon();
                }
            },
            this);
    }

    /** Whether PipeWire has an output for the AirPods. */
    hasOutput(pods) {
        return !!this._sinkOf(pods);
    }

    disable() {
        this._keep?.clear();
        if (!this._cancellable)
            return;
        this._cancellable.cancel();
        this._cancellable = null;
        Main.sessionMode.disconnectObject(this);
        LoginManager.getLoginManager().disconnectObject(this);
        Volume.getMixerControl().disconnectObject(this);
        Gio.DBus.session.signal_unsubscribe(this._playbackId);
        this._stopScan();
        // Sound held back for another device plays here again.
        for (const pods of this._pods.values())
            this.holdAudio(pods, false);
        for (const pods of this._pods.values())
            pods.destroy();
        this._pods.clear();
        this._objects?.disconnectObject(this);
        this._objects = null;
        for (const [registered, path] of [[this._registered, PROFILE_PATH], [this._identityOn, IDENTITY_PATH]]) {
            if (!registered)
                continue;
            Gio.DBus.system.call('org.bluez', '/org/bluez', 'org.bluez.ProfileManager1',
                'UnregisterProfile', new GLib.Variant('(o)', [path]), null,
                Gio.DBusCallFlags.NONE, -1, null, null);
        }
        this._registered = this._identityOn = false;
        this._profile?.unexport();
        this._identity?.unexport();
        this._profile = this._identity = null;
        this._restoreVolume();
        this._handlers.clear();
    }

    /** The configuration changed. */
    sync() {
        this._syncIdentity();
        this._syncScan();
    }

    /**
     * fn is called for an event: 'changed' (any change of any AirPods),
     * 'arrived' (pods: connected and their battery reported), 'opened'
     * (pods: their case opened nearby), 'closed' (pods: it closed), 'out'
     * (pods: a bud came out of the case).
     * Returns an id for disconnect().
     */
    connect(event, fn) {
        const id = this._nextHandler++;
        this._handlers.set(id, {event, fn});
        return id;
    }

    disconnect(id) {
        this._handlers.delete(id);
    }

    _emit(event, ...args) {
        for (const handler of [...this._handlers.values()]) {
            if (handler.event !== event)
                continue;
            try {
                handler.fn(...args);
            } catch (e) {
                console.error('kelpshell: AirPods listener', e);
            }
        }
    }

    /** The AirPods whose control channel is open, the one connected last first. */
    /** Every AirPods paired with this computer. */
    get all() {
        return [...this._pods.values()];
    }

    get connected() {
        return [...this._pods.values()].filter(p => p.open).reverse();
    }

    _register(path, uuid, options, done) {
        Gio.DBus.system.call('org.bluez', '/org/bluez', 'org.bluez.ProfileManager1',
            'RegisterProfile', new GLib.Variant('(osa{sv})', [path, uuid, options]), null,
            Gio.DBusCallFlags.NONE, -1, this._cancellable, (bus, result) => {
                try {
                    bus.call_finish(result);
                } catch (e) {
                    if (!/AlreadyExists/.test(e.message)) {
                        console.warn(`kelpshell: AirPods profile: ${e.message}`);
                        return;
                    }
                }
                done();
            });
    }

    _syncIdentity() {
        if (!this._identity || this.switching === !!this._identityOn)
            return;
        this._identityOn = this.switching;
        if (this.switching) {
            this._register(IDENTITY_PATH, PNP_UUID, {
                Name: new GLib.Variant('s', 'Apple identity'),
                ServiceRecord: new GLib.Variant('s', IDENTITY_RECORD),
                AutoConnect: new GLib.Variant('b', false),
            }, () => {});
        } else {
            Gio.DBus.system.call('org.bluez', '/org/bluez', 'org.bluez.ProfileManager1',
                'UnregisterProfile', new GLib.Variant('(o)', [IDENTITY_PATH]), null,
                Gio.DBusCallFlags.NONE, -1, null, null);
        }
    }

    _add(object) {
        const adapter = object.get_interface('org.bluez.Adapter1');
        if (adapter && !this._adapterPath) {
            this._adapterPath = object.get_object_path();
            this.adapterAddress = adapter.get_cached_property('Address')?.deepUnpack() ?? '';
            if (this._objects)
                this._syncScan();
        }
        const proxy = object.get_interface('org.bluez.Device1');
        if (!proxy)
            return;
        const uuids = proxy.get_cached_property('UUIDs')?.deepUnpack() ?? [];
        const path = object.get_object_path();
        if (!uuids.includes(AAP_UUID)) {
            // A device found by the LE discovery.
            this._maybeAdvert(proxy);
            return;
        }
        if (this._pods.has(path))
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
        this._syncScan();
    }

    /**
     * The adapter went away, as when bluetoothd restarts: its scan and
     * monitor went with it, and the new bluetoothd may offer monitors.
     */
    _adapterLost() {
        this._adapterPath = null;
        this._scanning = false;
        this._scanBy = null;
        this._monitors = null;
        this._dropMonitor();
    }

    _remove(path) {
        const pods = this._pods.get(path);
        if (!pods)
            return;
        this._pods.delete(path);
        pods.destroy();
        this.changed(pods);
    }

    /** The AirPods whose BlueZ object holds path, or null. */
    _podsAt(path) {
        for (const [devicePath, pods] of this._pods) {
            if (path.startsWith(`${devicePath}/`))
                return pods;
        }
        return null;
    }

    /** Whether the sound goes to the AirPods: they are the default output. */
    playsTo(pods) {
        const sink = this._sinkOf(pods);
        return !!sink && Volume.getMixerControl().get_default_sink() === sink;
    }

    _propertiesChanged(proxy, changed) {
        if (proxy.get_interface_name() === 'org.bluez.MediaTransport1') {
            const props = changed.deepUnpack();
            const state = props.State?.deepUnpack();
            if (state && state !== 'active')
                this._podsAt(proxy.get_object_path())?.transportLost();
            // PipeWire applies a volume the AirPods send (the crown, the
            // buttons) once none came for 200 ms, so while it turns the
            // level is given here at once.
            const volume = props.Volume?.deepUnpack();
            const at = this._podsAt(proxy.get_object_path());
            // A new level PipeWire sent, from the output's own: a key or
            // the slider here. It ends the keeping; sent back, the slider
            // jumped back to the kept level with each key. Not the kept
            // level itself, which is the output's too.
            let kept = at ? this._kept(at) : null;
            if (kept !== null && volume !== undefined && Math.abs(volume - kept) > 1 &&
                this._isOutputLevel(at, volume)) {
                this._keep.delete(at);
                kept = null;
            }
            if (kept !== null && (state === 'active' || (volume !== undefined && Math.abs(volume - kept) > 1))) {
                // The level of the other device, or the transport started:
                // the one kept here.
                this._sendVolume(at, kept);
                if (volume !== undefined)
                    return;
            }
            const pods = volume === undefined ? null : at;
            if (pods)
                this._emit('volume', pods, volume / TRANSPORT_VOLUME_MAX);
            return;
        }
        if (proxy.get_interface_name() !== 'org.bluez.Device1')
            return;
        const names = Object.keys(changed.deepUnpack());
        if (names.includes('ManufacturerData') || names.includes('RSSI'))
            this._maybeAdvert(proxy);
    }

    /** The name BlueZ has for a device address, or null. */
    deviceName(address) {
        for (const object of this._objects?.get_objects() ?? []) {
            const proxy = object.get_interface('org.bluez.Device1');
            if (proxy?.get_cached_property('Address')?.deepUnpack() === address)
                return proxy.get_cached_property('Alias')?.deepUnpack() ?? null;
        }
        return null;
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
        this._syncScan();
    }

    RequestDisconnectionAsync([path], invocation) {
        this._pods.get(path)?.close(true);
        invocation.return_value(null);
    }

    // Keys

    _loadKeys() {
        Gio.File.new_for_path(KEYS_FILE).load_contents_async(this._cancellable, (file, result) => {
            try {
                const [, contents] = file.load_contents_finish(result);
                this._keys = JSON.parse(new TextDecoder().decode(contents));
            } catch {
                this._keys = {};
            }
        });
    }

    keysOf(pods) {
        return this._keys[pods.address] ?? null;
    }

    saveKeys(pods, keys) {
        const known = this._keys[pods.address];
        if (known?.irk === keys.irk && known?.enc === keys.enc)
            return;
        this._keys[pods.address] = keys;
        const file = Gio.File.new_for_path(KEYS_FILE);
        try {
            file.get_parent().make_directory_with_parents(null);
        } catch {}
        // Readable by the user alone: the keys tell the AirPods' advertisements apart.
        file.replace_contents_bytes_async(new GLib.Bytes(new TextEncoder().encode(JSON.stringify(this._keys))),
            null, false, Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null,
            (f, result) => {
                try {
                    f.replace_contents_finish(result);
                } catch (e) {
                    console.warn(`kelpshell: AirPods keys: ${e.message}`);
                }
            });
    }

    // The case

    /**
     * An LE discovery runs while known AirPods are not connected, and the
     * screen is unlocked: the case of AirPods Pro opens also while AirPods
     * Max play, and AirPods Max that are put on connect.
     */
    _syncScan() {
        const pods = [...this._pods.values()];
        const want = !!this._cancellable && !!this.values.caseOpen && !!this._adapterPath &&
            pods.some(p => !p.open) && !Main.sessionMode.isLocked;
        if (want === this._scanning)
            return;
        if (want)
            this._startScan();
        else
            this._stopScan();
    }

    _adapterCall(method, params) {
        Gio.DBus.system.call('org.bluez', this._adapterPath, 'org.bluez.Adapter1', method, params,
            null, Gio.DBusCallFlags.NONE, -1, null, (bus, result) => {
                try {
                    bus.call_finish(result);
                } catch (e) {
                    if (!/InProgress|NotReady|Failed: No discovery started/.test(e.message))
                        console.warn(`kelpshell: AirPods scan, ${method}: ${e.message}`);
                }
            });
    }

    _startScan() {
        this._scanning = true;
        if (this._monitors === false)
            this._startDiscovery();
        else
            this._startMonitor();
    }

    /**
     * An advertisement monitor: BlueZ reports only devices whose
     * advertisement starts with Apple's company id and the AirPods type,
     * and not the other phones, laptops and tags in range. BlueZ sends
     * each report to every client on the system bus; with a discovery a
     * crowded place gave 140 a second and WirePlumber used 13% of a core
     * reading them. BlueZ offers monitors with Experimental set in
     * /etc/bluetooth/main.conf; without it the scan is a discovery.
     */
    _startMonitor() {
        if (!this._monitorServer) {
            const server = new Gio.DBusObjectManagerServer({object_path: MONITOR_ROOT});
            const object = Gio.DBusObjectSkeleton.new(`${MONITOR_ROOT}/0`);
            object.add_interface(Gio.DBusExportedObject.wrapJSObject(MONITOR_XML, {
                Type: 'or_patterns',
                Patterns: [[0, AD_MANUFACTURER, [0x4c, 0x00, ADVERT_TYPE]]],
                Release() {},
                Activate() {},
                DeviceFound() {},
                DeviceLost() {},
            }));
            server.export(object);
            server.set_connection(Gio.DBus.system);
            this._monitorServer = server;
        }
        this._scanBy = 'monitor';
        Gio.DBus.system.call('org.bluez', this._adapterPath,
            'org.bluez.AdvertisementMonitorManager1', 'RegisterMonitor',
            new GLib.Variant('(o)', [MONITOR_ROOT]), null, Gio.DBusCallFlags.NONE, -1, null,
            (bus, result) => {
                try {
                    bus.call_finish(result);
                    this._monitors = true;
                } catch (e) {
                    this._dropMonitor();
                    if (this._monitors === null)
                        log(`advertisement monitors not offered, scan by discovery: ${e.message}`);
                    this._monitors = false;
                    if (this._scanning && this._scanBy === 'monitor')
                        this._startDiscovery();
                }
            });
    }

    _dropMonitor() {
        this._monitorServer?.set_connection(null);
        this._monitorServer = null;
    }

    _startDiscovery() {
        this._scanBy = 'discovery';
        // Every advertisement, also one that did not change: a lid that
        // opens again is a new opening.
        this._adapterCall('SetDiscoveryFilter', new GLib.Variant('(a{sv})', [{
            Transport: new GLib.Variant('s', 'le'),
            DuplicateData: new GLib.Variant('b', true),
            RSSI: new GLib.Variant('n', ADVERT_RSSI),
        }]));
        this._adapterCall('StartDiscovery', null);
    }

    _stopScan() {
        if (!this._scanning)
            return;
        this._scanning = false;
        const by = this._scanBy;
        this._scanBy = null;
        if (!this._adapterPath)
            return;
        if (by === 'discovery') {
            this._adapterCall('StopDiscovery', null);
        } else if (by === 'monitor') {
            Gio.DBus.system.call('org.bluez', this._adapterPath,
                'org.bluez.AdvertisementMonitorManager1', 'UnregisterMonitor',
                new GLib.Variant('(o)', [MONITOR_ROOT]), null, Gio.DBusCallFlags.NONE, -1,
                null, null);
            // Gone at once: a reload exports a new one at the same path.
            this._dropMonitor();
        }
    }

    _maybeAdvert(proxy) {
        if (!this._scanning)
            return;
        const data = proxy.get_cached_property('ManufacturerData')?.recursiveUnpack()?.[0x4c];
        if (!data)
            return;
        const advert = parseAdvert(Uint8Array.from(data));
        if (!advert)
            return;
        const address = proxy.get_cached_property('Address')?.deepUnpack() ?? '';
        const rssi = proxy.get_cached_property('RSSI')?.deepUnpack() ?? -127;
        // A monitor has no floor of its own.
        if (rssi < ADVERT_RSSI)
            return;
        for (const pods of this._pods.values()) {
            const keys = this.keysOf(pods);
            // Connected AirPods are followed only to see their lid close,
            // and only by their key.
            if (pods.open && !keys?.irk)
                continue;
            const mine = keys?.irk
                ? addressMatches(unhex(keys.irk), address)
                : advert.model === pods.advertModel && rssi >= ADVERT_RSSI_UNKEYED;
            if (!mine)
                continue;
            const change = pods.advertised(advert, keys);
            if (change || this.values.logAdverts) {
                log(`${pods.name}: advert ${hex(advert.entry.slice(0, 11))} rssi ${rssi}` +
                    `${keys?.irk ? '' : ' (no keys)'}${change ? `: ${change}` : ''}`);
            }
            if (pods.open) {
                // Opened again while both buds are back in the case and
                // still connected: the card of an opened case as well.
                if (change === 'closed' || change === 'out' ||
                    (change === 'opened' && advert.bothInCase))
                    this._emit(change, pods);
                if (change === 'closed' && advert.bothInCase)
                    pods.disconnectInCase('lid closed on both buds');
                return;
            }
            // Connecting first: the card says whether they connect.
            this._maybeConnect(pods, change === 'opened' ? 'lid' : 'advert');
            if (change)
                this._emit(change, pods);
            return;
        }
    }

    /**
     * Connect AirPods that their advertisement says are free: a bud out of
     * the open case, or worn, and with no other device. Not those another
     * device uses, or audio would jump away from it (EarPort's
     * autoconnect_allowed()). Not when only the case is open: connected in
     * the case, they take the sound before they are in an ear.
     *
     * As between Apple devices, AirPods go back to the device they were
     * last used with: free ones that another device took from here last
     * (leftForOther) are left to it, so its iPhone gets them when the case
     * opens. AirPods idle with another device are not taken either. Both
     * come here when something starts playing here, or when they are
     * chosen in their card. Taking idle ones while this computer was in
     * use took them from the iPhone with nothing to play, and again a
     * moment after the iPhone took them.
     */
    _maybeConnect(pods, trigger) {
        const a = pods.freshAdvert;
        if (!a || pods.connected || pods.sinceConnect < ADVERT_CONNECT_MS)
            return;
        const state = a.hostState & HOST_STATE_MASK;
        const free = state === HOST_STATE_NONE;
        const idle = state === HOST_STATE_IDLE;
        const worn = a.inEar && !a.bothInCase;
        const out = pods.kind === 'buds' && a.lidOpen && !a.bothInCase;
        if (!worn && !out)
            return;
        // Other AirPods are worn here: these connect once they are put in,
        // not when taken out. Connecting them broke the sound to the worn
        // ones.
        const otherWorn = [...this._pods.values()].some(p => p !== pods && p.open && p.inEar > 0);
        if (otherWorn && !worn)
            return;
        if (free && !pods.leftForOther) {
            log(`${pods.name}: free and ${worn ? 'worn' : 'out of the case'}, connecting`);
            pods.connect();
        } else if (trigger === 'playback' && a.inEar && (free || idle)) {
            log(`${pods.name}: worn and ${free ? 'free' : 'idle elsewhere'}, playback started here: connecting`);
            pods.leftForOther = false;
            pods.connect();
        }
    }

    // From Pods

    changed(_pods) {
        this._emit('changed');
        this._syncScan();
    }

    arrived(pods) {
        this._emit('arrived', pods);
    }

    takenOut(pods) {
        this._emit('out', pods);
    }

    connectFailed(pods) {
        this._emit('changed', pods);
    }

    earsChanged(pods, before) {
        const now = pods.inEar;
        log(`${pods.name}: ears ${hex(pods.ears)}, worn ${before} -> ${now}`);
        if (before === null && now === 0 && pods.outputBefore &&
            Volume.getMixerControl().get_default_sink() === this._sinkOf(pods))
            this._giveBack(pods, pods.outputBefore, 'not worn');
        pods.outputBefore = null;
        const c = this.values;
        // Just connected and worn: the output, whatever output WirePlumber
        // chose. It kept the one chosen last, also over AirPods that had
        // just connected. Not AirPods connected after a wake that are kept
        // off for another device (_defaultSinkChanged).
        if (before === null && now > 0 && c.switchOutput && !pods.keptOff)
            this._outputWhenThere(pods);
        if (now === null || before === null || now === before)
            return;
        if (now > before && c.switchOutput)
            this._makeOutput(pods);
        if (!c.earDetection)
            return;
        // Both buds were in and one came out, or AirPods Max came off.
        const full = pods.kind === 'max' ? 1 : 2;
        if (before === full && now < full)
            this.pauseFor('ears');
        else if (now === full)
            this.resumeFor('ears');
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

    /** Another device kept the AirPods. wasHere: they played from this computer before. */
    moved(pods, wasHere) {
        pods.leftForOther = true;
        if (!wasHere || !this.values.switching)
            return;
        const other = pods.otherDevice ?? 'another device';
        const source = MessageTray.getSystemSource();
        const notification = new MessageTray.Notification({
            source,
            title: pods.name,
            body: `Moved to ${other}`,
            gicon: airpodsIcon(pods),
            isTransient: true,
        });
        notification.addAction('Move Back', () => pods.claim());
        source.addNotification(notification);
    }

    /** A media player here is playing. */
    get playingHere() {
        return [...this._statuses.values()].includes('Playing');
    }

    _playbackStarted() {
        const open = this.connected;
        for (const pods of open) {
            this.useKeptOff(pods);
            pods.playbackStarted();
        }
        if (open.length > 0)
            return;
        // AirPods worn with another device that is idle come here, as on a Mac.
        for (const pods of this._pods.values())
            this._maybeConnect(pods, 'playback');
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

    /** Pause the players that play, remembered under reason. */
    pauseFor(reason, then = null) {
        const paused = this._paused[reason];
        // Called once, for the first player paused.
        const first = {then};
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
                        paused.add(name);
                        this._playerCall(name, 'Pause');
                        first.then?.();
                        first.then = null;
                    });
            }
        });
    }

    /** Play again the players paused under reason. */
    resumeFor(reason) {
        const paused = [...this._paused[reason]];
        this._paused[reason].clear();
        this._players(names => {
            for (const name of paused.filter(n => names.includes(n)))
                this._playerCall(name, 'Play');
        });
    }

    // Output

    /**
     * Give the AirPods the volume kept here as soon as they play from here
     * again, and for VOLUME_KEEP_MS after. The other device set theirs
     * while it had them and did not tell this computer, so the slider
     * showed one level and they played at another; and as they come back
     * they send that level, which PipeWire would show. A level they send
     * in that time is answered with the one kept here, and not shown.
     * Sent to the transport, as BlueZ sends it on: the output of PipeWire
     * may have that level already, and setting it there sends nothing.
     * Returns whether a level was sent.
     */
    resendVolume(pods) {
        const sink = this._sinkOf(pods);
        const address = pods.address;
        const max = Volume.getMixerControl().get_vol_max_norm();
        const volume = this._heldVolume?.get(address) ?? sink?.volume ?? null;
        if (volume === null || sink?.is_muted)
            return false;
        const level = Math.round(Math.min(1, volume / max) * TRANSPORT_VOLUME_MAX);
        this._keep ??= new Map();
        this._keep.set(pods, {level, until: GLib.get_monotonic_time() + VOLUME_KEEP_MS * 1000});
        log(`${pods.name}: playing from here: the volume here (${level}/${TRANSPORT_VOLUME_MAX})`);
        this._sendVolume(pods, level, true);
        return true;
    }

    /** Whether level (of TRANSPORT_VOLUME_MAX) is the one of the AirPods' output. */
    _isOutputLevel(pods, level) {
        const sink = this._sinkOf(pods);
        if (!sink || sink.is_muted)
            return false;
        const max = Volume.getMixerControl().get_vol_max_norm();
        return Math.abs(Math.round(Math.min(1, sink.volume / max) * TRANSPORT_VOLUME_MAX) - level) <= 1;
    }

    /** The level kept for pods by resendVolume, while it is kept. */
    _kept(pods) {
        const keep = this._keep?.get(pods);
        if (!keep)
            return null;
        if (GLib.get_monotonic_time() > keep.until) {
            this._keep.delete(pods);
            return null;
        }
        return keep.level;
    }

    /**
     * Set the volume of the AirPods' transport. BlueZ sends nothing to the
     * AirPods for the level it has already: after a connection it has the
     * level WirePlumber gave the new output, while the AirPods kept their
     * own, and on 2026-12-13 they played quieter than the slider until the
     * volume was changed. With force, a level BlueZ has already goes
     * through one step off first, then itself.
     */
    _sendVolume(pods, level, force = false) {
        const transport = this._objects?.get_objects().find(object =>
            object.get_object_path().startsWith(`${pods.path}/`) &&
            object.get_interface('org.bluez.MediaTransport1'));
        if (!transport)
            return;
        const set = (value, then = null) => Gio.DBus.system.call('org.bluez', transport.get_object_path(),
            'org.freedesktop.DBus.Properties', 'Set',
            new GLib.Variant('(ssv)', ['org.bluez.MediaTransport1', 'Volume',
                new GLib.Variant('q', value)]),
            null, Gio.DBusCallFlags.NONE, -1, null, (bus, result) => {
                try {
                    bus.call_finish(result);
                } catch (e) {
                    log(`${pods.name}: the volume could not be sent: ${e.message}`);
                    return;
                }
                then?.();
            });
        const now = transport.get_interface('org.bluez.MediaTransport1')
            .get_cached_property('Volume')?.deepUnpack();
        // The level itself VOLUME_NUDGE_MS after the step: sent at once it
        // was overwritten by WirePlumber passing the step back in 2 of 3
        // tries; 30 ms and 50 ms later it held in 10 of 10 (2026-12-13).
        if (force && now === level) {
            set(level > 0 ? level - 1 : level + 1, () => {
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, VOLUME_NUDGE_MS, () => {
                    set(level);
                    return GLib.SOURCE_REMOVE;
                });
            });
        } else {
            set(level);
        }
    }

    _sinkOf(pods) {
        const control = Volume.getMixerControl();
        const address = pods.address.replace(/:/g, '_');
        if (!address)
            return null;
        return control.get_sinks().find(s => (s.get_name() ?? '').includes(address)) ?? null;
    }

    /** AirPods the sound was kept off (_defaultSinkChanged) get it now. */
    useKeptOff(pods) {
        if (!pods.keptOff)
            return;
        pods.keptOff = false;
        log(`${pods.name}: wanted here: the sound goes to them`);
        this._makeOutput(pods);
    }

    /**
     * _makeOutput once their output is there: it can come after their
     * channel, so it is looked for every OUTPUT_WAIT_STEP_MS, for
     * OUTPUT_WAIT_MS at most.
     */
    _outputWhenThere(pods, waited = 0) {
        if (this._sinkOf(pods) || waited >= OUTPUT_WAIT_MS) {
            this._makeOutput(pods);
            return;
        }
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, OUTPUT_WAIT_STEP_MS, () => {
            if (pods.connected && !pods.keptOff)
                this._outputWhenThere(pods, waited + OUTPUT_WAIT_STEP_MS);
            return GLib.SOURCE_REMOVE;
        });
    }

    _makeOutput(pods) {
        const control = Volume.getMixerControl();
        const sink = this._sinkOf(pods);
        pods.outputBefore = null;
        if (sink && control.get_default_sink() !== sink)
            control.set_default_sink(sink);
    }

    /**
     * WirePlumber makes the output chosen last the default again as soon as
     * it comes, so AirPods that connect take the sound from what plays, also
     * in their case. AirPods that just connected and are not worn give it
     * back; a choice made later in the list of outputs is kept.
     */
    _defaultSinkChanged() {
        const control = Volume.getMixerControl();
        const sink = control.get_default_sink();
        const pods = [...this._pods.values()].find(p => p.open && this._sinkOf(p) === sink);
        const fresh = pods && GLib.get_monotonic_time() - pods.openedAt < OUTPUT_GIVE_BACK_MS * 1000;
        // Connected by BlueZ by itself after a wake while
        // another device had them last: they stay connected, and the sound
        // stays where it was until playback starts here or they are
        // claimed. Sound sent to them would take them from that device.
        // AirPods connected at another time (put in the ears, chosen on the
        // iPhone) are the output at once.
        // Their output can come before their channel opens.
        const coming = [...this._pods.values()].find(p => p.connected && this._sinkOf(p) === sink);
        const woke = GLib.get_monotonic_time() - this._wokeAt < WAKE_RECONNECT_MS * 1000;
        if (coming && woke && (fresh || !coming.open) && coming.leftForOther &&
            coming.sinceConnect > OUTPUT_GIVE_BACK_MS && !coming.keptOff &&
            this._giveBack(coming, this._output, 'another device had them last')) {
            coming.keptOff = true;
            return;
        }
        if (fresh && pods.inEar === null) {
            // Their ears come in a moment: see earsChanged().
            pods.outputBefore = this._output;
            return;
        }
        if (fresh && pods.inEar === 0 && this._giveBack(pods, this._output, 'not worn'))
            return;
        this._output = sink;
    }

    /** Make before the default again, if it is still there. */
    _giveBack(pods, before, why) {
        const control = Volume.getMixerControl();
        if (!before || !control.get_sinks().includes(before))
            return false;
        log(`${pods.name}: ${why}: the sound stays on ${before.get_description()}`);
        control.set_default_sink(before);
        return true;
    }

    /** Whether the sound to AirPods is being started again (RESTART_SCRIPT). */
    get restarting() {
        return !!this._restarting;
    }

    /** Start the sound to the AirPods again, see RESTART_SCRIPT. */
    /** on: hold back the sound to the AirPods (HOLD_SCRIPT), or let it go. */
    holdAudio(pods, on) {
        const address = pods.address.replace(/:/g, '_');
        this._held ??= new Set();
        if (!address || on === this._held.has(address))
            return;
        if (on)
            this._held.add(address);
        else
            this._held.delete(address);
        log(`${on ? 'holding back' : 'letting go'} the sound to ${pods.name}`);
        // The other device sets the AirPods' volume to its own, and they
        // send it here when they come back: the volume here is kept and
        // set again once they play from here, as a Mac does.
        this._heldVolume ??= new Map();
        const sink = this._sinkOf(pods);
        if (on && sink) {
            this._heldVolume.set(address, sink.volume);
        } else if (!on && this._heldVolume.has(address)) {
            const volume = this._heldVolume.get(address);
            this._heldVolume.delete(address);
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, HANDOFF_SETTLE_MS, () => {
                const now = this._sinkOf(pods);
                if (now && now.volume !== volume) {
                    now.volume = volume;
                    now.push_volume();
                }
                return GLib.SOURCE_REMOVE;
            });
        }
        // One at a time, in order: a release that ran before its hold
        // would leave the sound held.
        this._holdQueue ??= [];
        this._holdQueue.push([address, on ? 'hold' : 'release']);
        if (this._holdQueue.length === 1)
            this._nextHold();
    }

    _nextHold() {
        const job = this._holdQueue?.[0];
        if (!job)
            return;
        const done = () => {
            this._holdQueue.shift();
            this._nextHold();
        };
        try {
            const launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE,
            });
            launcher.setenv('LC_ALL', 'C', true);
            launcher.spawnv(['sh', '-c', HOLD_SCRIPT, 'kelpshell-airpods', ...job]).wait_async(null, done);
        } catch (e) {
            console.warn(`kelpshell: AirPods audio: ${e.message}`);
            done();
        }
    }

    restartAudio(pods, how) {
        // A second one may start once the first is done: the time after it
        // in which the sound is still taken for stopped by it is no reason
        // to wait.
        if (this._restartRunning || !pods.address)
            return;
        let proc;
        try {
            const launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE,
            });
            // pactl's output is read: not translated.
            launcher.setenv('LC_ALL', 'C', true);
            proc = launcher.spawnv(['sh', '-c', RESTART_SCRIPT, 'kelpshell-airpods',
                pods.address.replace(/:/g, '_'), how]);
        } catch (e) {
            console.warn(`kelpshell: AirPods audio: ${e.message}`);
            return;
        }
        this._restarting = (this._restarting ?? 0) + 1;
        this._restartRunning = true;
        log(`restarting the sound to ${pods.name} (${how})`);
        // The sound to them stops for a moment after the script too.
        proc.wait_async(null, () => {
            this._restartRunning = false;
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, HANDOFF_LOST_MS, () => {
                this._restarting--;
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    _lowerVolume() {
        const sink = Volume.getMixerControl().get_default_sink();
        if (!sink || this._ducked)
            return;
        const before = sink.get_volume();
        const lowered = Math.round(before * this.values.conversationVolume);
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
