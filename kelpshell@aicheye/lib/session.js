// SPDX-License-Identifier: GPL-3.0-or-later

// The strips across logins.
//
// While the session runs, the columns of every strip are written to
// $XDG_STATE_HOME/kelpshell/session.json: per strip its monitor, its
// workspace and the name of that (lib/wsnames.js), and per column its width and the apps of its windows, top to
// bottom. At the first enable() of a new shell process, which is a login,
// the file is read, every app in it that has a desktop file and no window
// yet is started once, and each new window of a saved app takes the place
// of the first saved window of that app that has none yet: its workspace,
// its monitor, its width, its place among the other restored columns, and
// its stack. A window that opens RESTORE_MS after the login or later opens
// as any new window does.
//
// Windows close one after the other at a logout, and every close changes
// the strips. A save waits until QUIET_MS have passed since the last close,
// so the shell has quit before the strips without those windows are
// written. A window closed less than QUIET_MS before a logout comes back
// at the next login.

import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import {kept} from './kept.js';
import {workspaceName} from './wsnames.js';

const SAVE_DELAY_MS = 2000;
const QUIET_MS = 5000;
const RESTORE_MS = 120000;
// Time after enable() at a login before the apps are started, so the
// windows open on a shell that has laid out its sidebar.
const LAUNCH_DELAY_MS = 1000;

// One object per shell process: `login` is true until the first enable()
// has read the file. A lock or a reload of the code keeps it.
const store = kept('session', () => ({login: true, pending: [], until: 0}));

const now = () => GLib.get_monotonic_time() / 1000;

/** The desktop file id of a window's app, or null for a window-backed app. */
function appId(win) {
    const app = Shell.WindowTracker.get_default().get_window_app(win);
    return app && !app.is_window_backed() ? app.get_id() : null;
}

function wmClass(win) {
    return (win.get_wm_class() ?? '').toLowerCase();
}

/** The connector of each monitor, by its index. */
function connectors() {
    const out = [];
    for (const logical of global.backend.get_monitor_manager().get_logical_monitors())
        out[logical.get_number()] = logical.get_monitors()[0]?.get_connector() ?? '';
    return out;
}

export class Session {
    constructor(tiling) {
        this._tiling = tiling;
        this._dir = GLib.build_filenamev([GLib.get_user_state_dir(), 'kelpshell']);
        this.path = GLib.build_filenamev([this._dir, 'session.json']);
        this._saveId = 0;
        this._launchId = 0;
        this._quietUntil = 0;
        this._written = null;
    }

    get _on() {
        return this._tiling.config.values.layout.restoreSession;
    }

    enable() {
        if (!store.login)
            return;
        store.login = false;
        if (!this._on)
            return;
        const saved = this._read();
        if (!saved)
            return;
        // One entry per saved window, in the order of the strips. A strip
        // of a monitor without workspaces has a spare workspace after the
        // saved ones, for when its windows land on a monitor that has
        // workspaces (its monitor is not there, or is the primary one now).
        store.pending = [];
        let spare = Math.max(-1, ...saved.strips.map(st => st.workspace ?? -1)) + 1;
        for (const [s, strip] of saved.strips.entries()) {
            const own = strip.workspace === null ? spare++ : null;
            for (const [c, col] of strip.columns.entries()) {
                for (const [row, win] of col.windows.entries()) {
                    store.pending.push({
                        strip: s, column: c, row,
                        workspace: strip.workspace,
                        name: typeof strip.name === 'string' ? strip.name : '',
                        spare: own,
                        connector: strip.connector,
                        key: strip.key ?? null,
                        proportion: col.proportion,
                        id: win.id, wmClass: win.wmClass,
                    });
                }
            }
        }
        store.until = now() + RESTORE_MS;
        this._launchId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LAUNCH_DELAY_MS, () => {
            this._launchId = 0;
            this._launch();
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        if (this._launchId)
            GLib.source_remove(this._launchId);
        this._launchId = 0;
        if (this._saveId)
            GLib.source_remove(this._saveId);
        this._saveId = 0;
    }

    _read() {
        try {
            const [ok, bytes] = GLib.file_get_contents(this.path);
            if (!ok)
                return null;
            const parsed = JSON.parse(new TextDecoder().decode(bytes));
            return Array.isArray(parsed?.strips) ? parsed : null;
        } catch (e) {
            if (!e.matches?.(GLib.FileError, GLib.FileError.NOENT))
                console.warn(`kelpshell: ${this.path}: ${e.message}`);
            return null;
        }
    }

    /** Start each saved app that has no window yet, once. */
    _launch() {
        const system = Shell.AppSystem.get_default();
        const started = new Set();
        for (const e of store.pending) {
            if (!e.id || started.has(e.id))
                continue;
            started.add(e.id);
            const app = system.lookup_app(e.id);
            if (!app || app.get_n_windows() > 0)
                continue;
            try {
                app.open_new_window(-1);
            } catch (err) {
                console.warn(`kelpshell: could not start ${e.id}: ${err.message}`);
            }
        }
    }

    get restoring() {
        if (store.pending.length && now() > store.until)
            store.pending = [];
        return store.pending.length > 0;
    }

    /**
     * The saved place for a new window, taken out of the list, or null:
     * {workspace, name, spare, monitor, key, column, row, proportion, strip}.
     * workspace is an index or null for a strip of a monitor that shows
     * all workspaces, spare the workspace for such a strip's windows on a
     * monitor with workspaces, monitor an index or null when the screen is
     * not there now, key the screen's make, model and serial number.
     */
    claim(win) {
        if (!this.restoring)
            return null;
        const id = appId(win);
        const cls = wmClass(win);
        const i = store.pending.findIndex(e =>
            (id && e.id === id) || (cls && e.wmClass === cls));
        if (i < 0)
            return null;
        const [e] = store.pending.splice(i, 1);
        // By the screen's make, model and serial number, else by its
        // connector.
        let monitor = e.key ? this._tiling.monitorIndex(e.key) : -1;
        if (monitor < 0 && !e.key)
            monitor = connectors().indexOf(e.connector);
        return {
            strip: e.strip,
            column: e.column,
            row: e.row,
            proportion: e.proportion,
            workspace: e.workspace,
            name: e.name,
            spare: e.spare,
            key: e.key,
            monitor: monitor >= 0 ? monitor : null,
        };
    }

    /** A window closed: no save for QUIET_MS. */
    closed() {
        this._quietUntil = now() + QUIET_MS;
        this.changed();
    }

    /** The strips changed: save them a little later. */
    changed() {
        if (this._saveId || !this._on)
            return;
        this._saveId = GLib.timeout_add(GLib.PRIORITY_LOW, SAVE_DELAY_MS, () => {
            const wait = this._quietUntil - now();
            if (wait > 0) {
                this._saveId = GLib.timeout_add(GLib.PRIORITY_LOW, Math.ceil(wait), () => {
                    this._saveId = 0;
                    this.changed();
                    return GLib.SOURCE_REMOVE;
                });
                return GLib.SOURCE_REMOVE;
            }
            this._saveId = 0;
            this.save();
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Write the strips now, unless a restore is still placing windows. */
    save() {
        if (!this._on || this.restoring)
            return;
        const names = connectors();
        const strips = [];
        for (const strip of this._tiling.strips.values()) {
            const columns = strip.columns.filter(col => !col.pending).map(col => ({
                proportion: Math.round(col.proportion * 1e5) / 1e5,
                windows: col.tiles.map(t => ({id: appId(t.win), wmClass: wmClass(t.win)}))
                    .filter(w => w.id || w.wmClass),
            })).filter(col => col.windows.length);
            if (!columns.length)
                continue;
            strips.push({
                workspace: strip.workspace ? strip.workspace.index() : null,
                name: strip.workspace ? workspaceName(strip.workspace) : '',
                connector: names[strip.monitor] ?? '',
                key: this._tiling.monitorKey(strip.monitor),
                columns,
            });
        }
        strips.sort((a, b) => (a.workspace ?? -1) - (b.workspace ?? -1) ||
            a.connector.localeCompare(b.connector));
        const text = `${JSON.stringify({version: 1, strips}, null, 2)}\n`;
        if (text === this._written)
            return;
        try {
            GLib.mkdir_with_parents(this._dir, 0o755);
            GLib.file_set_contents(this.path, text);
            this._written = text;
        } catch (e) {
            console.warn(`kelpshell: could not write ${this.path}: ${e.message}`);
        }
    }
}

/** Make sure workspace index exists, adding workspaces at the end. */
export function ensureWorkspace(index) {
    const wm = global.workspace_manager;
    while (wm.get_n_workspaces() <= index)
        wm.append_new_workspace(false, global.get_current_time());
    return wm.get_workspace_by_index(index);
}
