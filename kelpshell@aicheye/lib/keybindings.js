// SPDX-License-Identifier: GPL-3.0-or-later

// Keybindings from the config file.
//
// Mutter refuses to grab an accelerator that a GNOME setting already uses, so
// conflicting combos are removed from those settings while the extension is
// enabled and put back on disable. The originals are also written to
// ~/.local/state/kelpshell/keybindings.json, so a crash cannot lose them: the
// next enable restores from that file first.
//
// A reload of the code (dev/reload.sh) disables and enables at once. The
// settings are put back RESTORE_WAIT_MS after a disable, and an enable
// before that keeps them as they are: put back and taken again, the
// settings daemon grabbed a combo and did not let go of it in time for
// the grab of the new code.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {onDisable} from './cleanup.js';
import {kept as keptStore} from './kept.js';
import {privateFolder} from './private.js';

// ms after a disable before the settings are put back.
const RESTORE_WAIT_MS = 1000;
// ms before each try to grab the shortcuts, from the one before it. Mutter
// applies the settings changes from an idle and gnome-settings-daemon lets
// go of its grabs later still: in a busy login, more than 2.5 s later.
const GRAB_WAITS_MS = [80, 520, 1900, 2500, 5000, 10000];
// The put back that waits, across a reload: {id, restore}. It waits for the
// enable that follows a lock or a reload; when none does, it is done at once.
const pending = keptStore('keybindingRestore', () => ({id: 0}));

function putBack() {
    if (!pending.id)
        return;
    GLib.source_remove(pending.id);
    pending.id = 0;
    pending.restore?.();
    pending.restore = null;
}
onDisable(putBack);

const SCHEMAS = [
    'org.gnome.desktop.wm.keybindings',
    'org.gnome.mutter.keybindings',
    'org.gnome.mutter.wayland.keybindings',
    'org.gnome.shell.keybindings',
    'org.gnome.settings-daemon.plugins.media-keys',
    // The emoji typing of IBus is on Super+period and Super+semicolon. IBus
    // is given the keys of a window with a text field before Mutter looks
    // at its own shortcuts, so a combo left here never reaches the
    // extension while a text field has the focus: with Super+period for
    // the picker, the accelerator is held and never runs.
    'org.freedesktop.ibus.panel.emoji',
];

const MOD_ALIASES = {
    primary: 'ctrl', control: 'ctrl', ctrl: 'ctrl',
    super: 'super', mod4: 'super',
    alt: 'alt', mod1: 'alt',
    shift: 'shift', meta: 'meta', hyper: 'hyper',
};

/**
 * '<Super><Control>Left' and '<Primary><Super>left' both give
 * 'ctrl+super+left'. Above_Tab is Mutter's name for the key of the grave.
 */
export function normalizeAccel(accel) {
    const mods = [];
    const key = String(accel).replace(/<([^>]+)>/g, (_m, mod) => {
        const m = mod.toLowerCase();
        mods.push(MOD_ALIASES[m] ?? m);
        return '';
    }).trim().toLowerCase().replace(/^above_tab$/, 'grave');
    if (!key)
        return '';
    return [...new Set(mods)].sort().concat(key).join('+');
}

/**
 * Whether a key press is one of the accelerators of `name` in the config.
 * For a panel with a grab of its own, which Mutter's grabs do not reach.
 */
export function eventMatches(config, name, event) {
    const accels = config.values.keybindings?.[name];
    if (!Array.isArray(accels))
        return false;
    const state = event.get_state();
    const M = Clutter.ModifierType;
    const mods = [];
    if (state & (M.SUPER_MASK | M.MOD4_MASK))
        mods.push('super');
    if (state & M.CONTROL_MASK)
        mods.push('ctrl');
    if (state & M.SHIFT_MASK)
        mods.push('shift');
    if (state & M.MOD1_MASK)
        mods.push('alt');
    const held = mods.sort().join('+');
    const symbol = event.get_key_symbol();
    return accels.some(accel => {
        const parts = normalizeAccel(accel).split('+');
        const key = String(accel).replace(/<[^>]+>/g, '').trim();
        if (parts.slice(0, -1).join('+') !== held || !key)
            return false;
        // Clutter has KEY_a and KEY_A, KEY_Left, KEY_bracketleft.
        const variants = [key, key.toLowerCase(), key.toUpperCase(),
            key[0].toUpperCase() + key.slice(1).toLowerCase()];
        return variants.some(v => Clutter[`KEY_${v}`] === symbol);
    });
}

export class Keybindings {
    /**
     * @param {Config} config
     * @param {object} actions - name -> {run, modes?, repeat?}
     */
    constructor(config, actions) {
        this._config = config;
        this._actions = actions;
        this._grabs = new Map();     // mutter action id -> {name, run}
        this._timeouts = new Set();
        this._backupPath = GLib.build_filenamev(
            [GLib.get_user_state_dir(), 'kelpshell', 'keybindings.json']);
        this.failed = [];
    }

    enable() {
        if (pending.id) {
            // A reload: the settings are still without our combos.
            GLib.source_remove(pending.id);
            pending.id = 0;
        } else {
            this._restoreOverrides();
        }
        this._overrideConflicts();
        global.display.connectObject('accelerator-activated',
            (_d, action) => this._grabs.get(action)?.run(), this);
        this._tryGrabs([...GRAB_WAITS_MS]);
    }

    /** Grab after the first of waits (ms), and what failed after the next. */
    _tryGrabs(waits) {
        this._later(waits.shift(), () => {
            this._grabAll();
            if (!this.failed.length)
                return;
            if (waits.length) {
                this._tryGrabs(waits);
                return;
            }
            Main.notify('Kelpshell',
                `Shortcuts held by another extension or setting: ${this.failed.join(', ')}`);
        });
    }

    disable() {
        for (const id of this._timeouts)
            GLib.source_remove(id);
        this._timeouts.clear();
        global.display.disconnectObject(this);
        for (const [action, grab] of this._grabs) {
            global.display.ungrab_accelerator(action);
            Main.wm.allowKeybinding(grab.name, Shell.ActionMode.NONE);
        }
        this._grabs.clear();
        if (pending.id)
            GLib.source_remove(pending.id);
        pending.restore = () => this._restoreOverrides();
        pending.id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RESTORE_WAIT_MS, () => {
            putBack();
            return GLib.SOURCE_REMOVE;
        });
    }

    _later(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timeouts.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._timeouts.add(id);
    }

    _wanted() {
        const wanted = [];
        const bindings = this._config.values.keybindings;
        for (const [name, accels] of Object.entries(bindings)) {
            if (!this._actions[name] || !Array.isArray(accels))
                continue;
            for (const accel of accels) {
                if (typeof accel === 'string' && normalizeAccel(accel))
                    wanted.push({name, accel});
            }
        }
        return wanted;
    }

    _grabAll() {
        const held = new Set([...this._grabs.values()].map(g => g.accel));
        this.failed = [];
        for (const {name, accel} of this._wanted()) {
            if (held.has(accel))
                continue;
            const spec = this._actions[name];
            const flags = spec.repeat
                ? Meta.KeyBindingFlags.NONE : Meta.KeyBindingFlags.IGNORE_AUTOREPEAT;
            const action = global.display.grab_accelerator(accel, flags);
            if (action === Meta.KeyBindingAction.NONE) {
                this.failed.push(accel);
                continue;
            }
            const bindingName = Meta.external_binding_name_for_action(action);
            Main.wm.allowKeybinding(bindingName, spec.modes ?? Shell.ActionMode.NORMAL);
            this._grabs.set(action, {name: bindingName, accel, run: spec.run});
            held.add(accel);
        }
    }

    _overrideConflicts() {
        const ours = new Set(this._wanted().map(w => normalizeAccel(w.accel)));
        const source = Gio.SettingsSchemaSource.get_default();
        // The originals of what an enable before a reload took stay.
        const backup = this._readBackup() ?? {};
        const changes = [];
        for (const id of SCHEMAS) {
            const schema = source.lookup(id, true);
            if (!schema)
                continue;
            const settings = new Gio.Settings({settings_schema: schema});
            for (const key of schema.list_keys()) {
                if (schema.get_key(key).get_value_type().dup_string() !== 'as')
                    continue;
                const current = settings.get_strv(key);
                const kept = current.filter(a => !ours.has(normalizeAccel(a)));
                if (kept.length === current.length)
                    continue;
                backup[id] ??= {};
                backup[id][key] ??= {
                    value: current,
                    user: settings.get_user_value(key) !== null,
                };
                changes.push(() => settings.set_strv(key, kept));
            }
        }
        if (changes.length === 0)
            return;
        // Write the backup before touching anything. Shortcuts that cannot
        // be put back later are left with the apps that have them.
        try {
            privateFolder(GLib.path_get_dirname(this._backupPath));
            GLib.file_set_contents(this._backupPath, JSON.stringify(backup, null, 2));
        } catch (e) {
            console.warn('kelpshell: conflicting shortcuts left unchanged, ' +
                `no backup at ${this._backupPath}: ${e.message}`);
            return;
        }
        for (const change of changes)
            change();
        Gio.Settings.sync();
    }

    /** The originals in the backup file, or null. */
    _readBackup() {
        try {
            const [ok, bytes] = GLib.file_get_contents(this._backupPath);
            const backup = ok ? JSON.parse(new TextDecoder().decode(bytes)) : null;
            return backup !== null && typeof backup === 'object' && !Array.isArray(backup) ? backup : null;
        } catch {
            return null;
        }
    }

    _restoreOverrides() {
        const backup = this._readBackup();
        if (!backup)
            return;
        const source = Gio.SettingsSchemaSource.get_default();
        const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
        for (const [id, keys] of Object.entries(isObject(backup) ? backup : {})) {
            const schema = source.lookup(id, true);
            if (!schema || !isObject(keys))
                continue;
            const settings = new Gio.Settings({settings_schema: schema});
            for (const [key, saved] of Object.entries(keys)) {
                if (!schema.has_key(key) || !isObject(saved))
                    continue;
                try {
                    if (saved.user && Array.isArray(saved.value))
                        settings.set_strv(key, saved.value.map(String));
                    else
                        settings.reset(key);
                } catch (e) {
                    console.warn(`kelpshell: cannot restore ${id} ${key}: ${e.message}`);
                }
            }
        }
        Gio.Settings.sync();
        GLib.unlink(this._backupPath);
    }
}
