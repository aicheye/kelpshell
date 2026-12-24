// SPDX-License-Identifier: GPL-3.0-or-later
// Turn off and on monitors of a test shell, as a lid that closes and opens
// does: dev/headless.sh exec gjs dev/fakes/monitors.js 0 1 leaves the first two on,
// side by side, with the first as the primary one.
const {Gio, GLib} = imports.gi;

const call = (method, args) => Gio.DBus.session.call_sync('org.gnome.Mutter.DisplayConfig',
    '/org/gnome/Mutter/DisplayConfig', 'org.gnome.Mutter.DisplayConfig', method, args, null,
    Gio.DBusCallFlags.NONE, -1, null);

const [serial, monitors] = call('GetCurrentState', null).recursiveUnpack();
monitors.sort((a, b) => a[0][0].localeCompare(b[0][0], 'en', {numeric: true}));
let x = 0;
const logical = ARGV.map((index, i) => {
    const [[connector], modes] = monitors[index];
    const [mode, width] = modes.find(m => m[6]['is-current']) ?? modes[0];
    const at = x;
    x += width;
    return [at, 0, 1, 0, i === 0, [[connector, mode, {}]]];
});
call('ApplyMonitorsConfig', new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})', [serial, 1, logical, {}]));
