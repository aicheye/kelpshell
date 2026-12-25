// SPDX-License-Identifier: GPL-3.0-or-later

// How loud the microphone is, for its slider in Control Center
// (lib/control.js). libgvc has the volume of a source and not its sound, so
// parec, of the same package as pactl, records it while the slider is on
// screen. The samples are measured here and kept nowhere.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const RATE = 8000;
// ms of sound in one reading, and the bytes that is, two for each sample.
const READ_MS = 32;
const READ_BYTES = RATE * READ_MS / 1000 * 2;
// The share of the level that is left after a quieter reading.
const FALL = 0.8;
// Levels are rounded to this many steps, and less than one is silence.
const STEPS = 200;

/**
 * The level after bytes (16-bit samples), from 0 to 1, where before is the
 * level until then. It is the cube root of the peak, as the volume is of
 * the gain: the loudest sound the source can give is at its volume.
 */
export function levelAfter(bytes, before = 0) {
    const samples = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length >> 1);
    let peak = 0;
    for (const sample of samples)
        peak = Math.max(peak, Math.abs(sample));
    const level = Math.max(Math.cbrt(peak / 32768), before * FALL);
    return Math.floor(level * STEPS) / STEPS;
}

export class MicLevel {
    /** onLevel(level): told each new level, from 0 to 1. */
    constructor(onLevel) {
        this._onLevel = onLevel;
        this._name = null;
        this._stop = null;
        this._level = 0;
    }

    /** name: the source to listen to, as PulseAudio names it, or null for none. */
    listen(name) {
        if (name === this._name)
            return;
        this._stop?.();
        this._stop = null;
        this._name = name;
        this._set(0);
        const program = name ? GLib.find_program_in_path('parec') : null;
        if (!program)
            return;
        let proc;
        try {
            proc = Gio.Subprocess.new([
                program, `--device=${name}`, '--format=s16ne', `--rate=${RATE}`, '--channels=1',
                `--latency-msec=${READ_MS}`, '--client-name=Kelpshell',
                // The id of a level meter, which GNOME and lib/privacy.js
                // do not show as an app that uses the microphone.
                '--property=application.id=org.gnome.VolumeControl',
                // WirePlumber keeps a Bluetooth headset in its music
                // profile for a stream that only monitors.
                '--property=stream.monitor=true',
            ], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            console.warn(`kelpshell: could not measure the microphone: ${e.message}`);
            return;
        }
        const cancellable = new Gio.Cancellable();
        this._stop = () => {
            cancellable.cancel();
            proc.force_exit();
        };
        this._read(proc.get_stdout_pipe(), cancellable);
    }

    _read(pipe, cancellable) {
        pipe.read_bytes_async(READ_BYTES, GLib.PRIORITY_DEFAULT, cancellable, (_pipe, result) => {
            let bytes = null;
            try {
                bytes = pipe.read_bytes_finish(result).toArray();
            } catch {
                // Stopped.
            }
            if (cancellable.is_cancelled())
                return;
            // Nothing to read: parec has ended.
            this._set(bytes?.length ? levelAfter(bytes, this._level) : 0);
            if (bytes?.length)
                this._read(pipe, cancellable);
        });
    }

    _set(level) {
        if (level === this._level)
            return;
        this._level = level;
        this._onLevel(level);
    }
}
