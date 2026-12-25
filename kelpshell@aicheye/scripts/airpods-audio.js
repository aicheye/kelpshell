#!/usr/bin/env -S gjs -m
// SPDX-License-Identifier: GPL-3.0-or-later

// The sound to the AirPods, moved with pactl. A program of its own, run by
// lib/airpods.js, so that it runs to its end when the shell stops.
//
//   airpods-audio.js ADDRESS ACTION
//
// ADDRESS is the one in PipeWire's sink names, with "_". The name of a
// loopback that WirePlumber puts before the sink has ":". ACTION:
//
//   output    start the sound again, so that it comes from this computer
//             (EarPort's audio_route.c): the sink is suspended for a moment,
//             which brought the AirPods back in about 0.4 s
//   streams   the same, but what plays to them goes to a muted sink for a
//             moment, so nothing plays on the speakers meanwhile
//   hold      another device has them: everything that plays to them goes to
//             a muted sink. Pausing the players is not enough: a browser tab
//             or Easy Effects keeps a stream open, PipeWire opens the
//             AirPods' audio again for it, and they come back to this
//             computer and cut the other device off
//   release   what was held goes back to them, or to the default sink if
//             they left

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

const HELD = 'kelpshell_held';
const HANDOFF = 'kelpshell_handoff';

const [address, action] = System.programArgs;

// What pactl prints is read here, so it must not be translated.
const launcher = new Gio.SubprocessLauncher({
    flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
});
launcher.setenv('LC_ALL', 'C', true);

/** What pactl prints, or null when it fails. */
function pactl(...args) {
    const proc = launcher.spawnv(['pactl', ...args]);
    const [, out] = proc.communicate_utf8(null, null);
    return proc.get_successful() ? out : null;
}

function sleep(ms) {
    GLib.usleep(ms * 1000);
}

/** [{id, name}] of "pactl list KIND short". For a module, name is all of its line. */
function list(kind) {
    return (pactl('list', kind, 'short') ?? '').split('\n').filter(line => line).map(line => {
        const [id, name] = line.split('\t');
        return {id, name: kind === 'modules' ? line : name};
    });
}

/** [{id, sink, plays}] of the streams that play to a sink. */
function streams() {
    return (pactl('list', 'sink-inputs') ?? '').split(/^Sink Input #/m).slice(1).map(text => ({
        id: /^\d+/.exec(text)[0],
        sink: /^\tSink: (\d+)/m.exec(text)?.[1],
        plays: /^\tCorked: no/m.test(text),
    }));
}

function move(ids, sink) {
    for (const id of ids)
        pactl('move-sink-input', id, sink);
}

/** A muted sink. Returns the id of its module, or null. */
function loadSink(name) {
    return pactl('load-module', 'module-null-sink', `sink_name=${name}`,
        'sink_properties=device.description=Kelpshell')?.trim() ?? null;
}

function restartOutput(sink) {
    if (pactl('suspend-sink', sink.id, '1') === null)
        return 4;
    sleep(150);
    return pactl('suspend-sink', sink.id, '0') === null ? 4 : 0;
}

function restartStreams(sink) {
    const ids = streams().filter(s => s.sink === sink.id && s.plays).map(s => s.id);
    if (ids.length === 0)
        return 3;
    const module = loadSink(HANDOFF);
    if (module === null)
        return 4;
    sleep(150);
    move(ids, HANDOFF);
    sleep(150);
    move(ids, sink.id);
    sleep(300);
    pactl('unload-module', module);
    return 0;
}

function hold(sink) {
    if (!list('sinks').some(s => s.name === HELD) && loadSink(HELD) === null)
        return 4;
    move(streams().filter(s => s.sink === sink.id).map(s => s.id), HELD);
    return 0;
}

function release(sink) {
    const held = list('sinks').find(s => s.name === HELD);
    if (!held)
        return 0;
    move(streams().filter(s => s.sink === held.id).map(s => s.id), sink?.name ?? '@DEFAULT_SINK@');
    for (const {id, name} of list('modules')) {
        if (name.includes(`sink_name=${HELD}`))
            pactl('unload-module', id);
    }
    return 0;
}

const actions = {output: restartOutput, streams: restartStreams, hold, release};
const airpods = list('sinks').find(s => `${s.name.replace(/:/g, '_')}.`.startsWith(`bluez_output.${address}.`));
if (!Object.hasOwn(actions, action))
    System.exit(1);
System.exit(airpods || action === 'release' ? actions[action](airpods) : 2);
