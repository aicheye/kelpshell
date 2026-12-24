// SPDX-License-Identifier: GPL-3.0-or-later

// The drop-down terminal: one window that a key brings down from the top of
// the monitor in use, over any workspace, and sends up again.
//
// Ghostty runs as a process of its own for it, with no tabs, splits, second
// window or title bar. It is started before the key is first pressed, as it
// takes 0.7 s to open, and waits minimized. Any other dropdown.command is
// started by the first press as it is, and the window it opens is taken.
//
// The window is on all workspaces, above the others while it is down, and on
// no strip. Hidden, it is minimized, so the focus goes to the window under it
// at the press. A copy of it moves meanwhile: a minimized window is not drawn.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop?version=4.0';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {onDisable} from './cleanup.js';
import {kept} from './kept.js';

const SLIDE_MS = 160;
// The longest the window of dropdown.command takes to open.
const OPEN_MS = 10000;
// From a login, and from the end of the last terminal, to the next one that
// waits for the key.
const LOGIN_MS = 4000;
const AGAIN_MS = 1000;
// The time an app gets to answer with a size, see _aim().
const ANSWER_MS = 250;
const AIM_MS = 1500;
// After a disable that no enable follows, the window is an ordinary one.
const RELEASE_MS = 1000;

// Across a lock and a reload. win: the window. pid: the process whose window
// it will be, 0 for none. shown: whether the key has shown the window.
const store = kept('dropdown', () => ({win: null, releaseId: 0}));
store.pid ??= 0;
store.shown ??= true;
store.watches ??= new Set();   // the waits for programs to end, source ids

/** The window as an ordinary one, or closed if the key has never shown it. */
function release() {
    if (store.releaseId)
        GLib.source_remove(store.releaseId);
    store.releaseId = 0;
    const win = store.win;
    store.win = null;
    if (!win || !global.display.list_all_windows().includes(win))
        return;
    if (store.shown) {
        win.unmake_above();
        win.unstick();
        win.unminimize();
    } else {
        win.delete(global.get_current_time());
    }
}
onDisable(() => {
    release();
    store.watches.forEach(id => GLib.source_remove(id));
    store.watches.clear();
    store.pid = 0;
});

// What a terminal of one window has no use for.
const GHOSTTY_ACTIONS = /^(new_tab|new_split|new_window|toggle_command_palette|toggle_tab_overview)\b/;
const GHOSTTY_ARGS = [
    '--gtk-single-instance=false',
    '--quit-after-last-window-closed=true',
    // The title bar has a button for tabs, and the menu has items for them.
    '--window-decoration=none',
    '--right-click-action=copy-or-paste',
];

function isGhostty(argv) {
    return GLib.path_get_basename(argv[0] ?? '') === 'ghostty';
}

/** The arguments for a Ghostty of one terminal, its keys for more taken off. */
async function ghosttyAlone([program, ...rest]) {
    let keys = '';
    try {
        const list = Gio.Subprocess.new([program, '+list-keybinds'],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        keys = await new Promise((resolve, reject) => {
            list.communicate_utf8_async(null, null, (_p, result) => {
                try {
                    resolve(list.communicate_utf8_finish(result)[1]);
                } catch (e) {
                    reject(e);
                }
            });
        });
    } catch (e) {
        console.warn(`kelpshell: the keys of Ghostty: ${e.message}`);
    }
    const unbind = keys.split('\n')
        .map(line => /^keybind = (.+?)=([a-z_]+.*)$/.exec(line))
        .filter(match => match && GHOSTTY_ACTIONS.test(match[2]))
        .map(match => `--keybind=${match[1]}=unbind`);
    return [program, ...GHOSTTY_ARGS, ...unbind, ...rest];
}

/** Run a program as the shell's Util.trySpawn does: its process id. */
function spawn(argv, ended) {
    const pid = Shell.util_spawn_async(null, argv,
        global.create_app_launch_context(0, -1).get_environment(),
        GLib.SpawnFlags.SEARCH_PATH | GLib.SpawnFlags.DO_NOT_REAP_CHILD);
    GnomeDesktop.start_systemd_scope(argv[0], pid, null, null, null, () => {});
    const id = GLib.child_watch_add(GLib.PRIORITY_DEFAULT, pid, () => {
        store.watches.delete(id);
        ended(pid);
    });
    store.watches.add(id);
    return pid;
}

function share(value, fallback) {
    return typeof value === 'number' && value > 0 ? Math.min(1, Math.max(0.2, value)) : fallback;
}

export class Dropdown {
    /** command(): what opens the window. */
    constructor(config, tiling, command) {
        this._config = config;
        this._tiling = tiling;
        this._command = command;
        this._readyId = 0;
        this._starting = false;
        this._wanted = false;  // the key was pressed for a window that is not there yet
        this._until = 0;       // ms: a new window can be the one, see claim()
        this._slide = null;    // {clone, cut} while a copy moves
        this._aimed = null;    // {monitor, until}, see _aim()
        this._aimId = 0;
    }

    enable() {
        if (store.releaseId)
            GLib.source_remove(store.releaseId);
        store.releaseId = 0;
        this._tiling.dropdown = this;
        const win = store.win;
        store.win = null;
        if (win && global.display.list_all_windows().includes(win))
            this._adopt(win);
        else
            this._readyLater(LOGIN_MS);
    }

    /** lock: the screen locks, and enable() runs again at the unlock. */
    disable(lock = false) {
        this._endSlide();
        this._dropAim();
        this._dropReady();
        const win = store.win;
        win?.disconnectObject(this);
        this._tiling.dropdown = null;
        if (!win || lock)
            return;
        store.releaseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RELEASE_MS, () => {
            release();
            return GLib.SOURCE_REMOVE;
        });
    }

    get win() {
        return store.win;
    }

    /** Whether win is the drop-down window. */
    is(win) {
        return !!win && store.win === win;
    }

    /** Whether win is the drop-down window and has not been shown yet. */
    waits(win) {
        return this.is(win) && !store.shown;
    }

    /** The key: show the window, give it the focus, or hide it. */
    toggle() {
        const win = store.win;
        if (!win) {
            this._wanted = true;
            this._run();
        } else if (win.minimized) {
            this._show();
        } else if (win.has_focus()) {
            this._hide();
        } else {
            win.activate(global.get_current_time());
        }
    }

    _argv() {
        try {
            return GLib.shell_parse_argv(this._command())[1];
        } catch {
            return [];
        }
    }

    /** Start the program, unless it is on its way. */
    async _run() {
        if (this._starting || GLib.get_monotonic_time() / 1000 < this._until)
            return;
        this._dropReady();
        this._starting = true;
        this._until = GLib.get_monotonic_time() / 1000 + OPEN_MS;
        try {
            const argv = this._argv();
            const own = isGhostty(argv);
            const pid = spawn(own ? await ghosttyAlone(argv) : argv, ended => {
                if (store.pid === ended)
                    store.pid = 0;
                this._until = 0;
            });
            // Another program can hand the window to a process it has.
            store.pid = own ? pid : 0;
        } catch (e) {
            this._until = 0;
            this._wanted = false;
            Main.notifyError('Kelpshell', `Could not run "${this._command()}": ${e.message}`);
        } finally {
            this._starting = false;
        }
    }

    /** Have the terminal wait for the key, if the key is in use. */
    _readyLater(ms) {
        this._dropReady();
        this._readyId = GLib.timeout_add(GLib.PRIORITY_LOW, ms, () => {
            this._readyId = 0;
            if (!store.win && !store.pid && isGhostty(this._argv()) &&
                this._config.values.keybindings['drop-down']?.length > 0)
                this._run();
            return GLib.SOURCE_REMOVE;
        });
    }

    _dropReady() {
        if (this._readyId)
            GLib.source_remove(this._readyId);
        this._readyId = 0;
    }

    /**
     * A new window, before it has a place: whether it is the one the key
     * waits for. The window has its app by then, and gives its class.
     */
    claim(win) {
        if (this.is(win))
            return true;
        if (store.win || win.get_window_type() !== Meta.WindowType.NORMAL || win.get_transient_for())
            return false;
        if (store.pid) {
            if (win.get_pid() !== store.pid)
                return false;
        } else if (!this._wanted || GLib.get_monotonic_time() / 1000 >= this._until || !this._opened(win)) {
            return false;
        }
        this._until = 0;
        store.pid = 0;
        store.shown = this._wanted;
        this._adopt(win);
        // Not on the screen, and it does not take the focus.
        if (!this._wanted)
            win.minimize();
        this._wanted = false;
        return true;
    }

    /** The place the window gets when it opens: {x, y, width, height}. */
    get openPlace() {
        return this._place(this._tiling.activeMonitor);
    }

    /** The shell has mapped the new window. */
    mapped() {
        if (store.win.minimized || this._slide)
            return;
        this._move(this._tiling.activeMonitor);
        this._start(true);
    }

    /** Whether win is of the program that the command starts. */
    _opened(win) {
        const program = GLib.path_get_basename(this._argv()[0] ?? '').toLowerCase();
        const app = Shell.WindowTracker.get_default().get_window_app(win);
        const executable = app?.get_app_info()?.get_executable();
        if (executable && GLib.path_get_basename(executable).toLowerCase() === program)
            return true;
        // A program with no desktop file can have any class.
        return !app || app.is_window_backed() ||
            [win.get_wm_class(), app.get_id()].some(name => name?.toLowerCase().includes(program));
    }

    _adopt(win) {
        store.win = win;
        this._tiling.keepOffStrip(win);
        win.stick();
        this._syncAbove();
        win.connectObject(
            'notify::minimized', () => this._syncAbove(),
            'size-changed', () => this._align(),
            'unmanaging', () => {
                this._endSlide();
                this._dropAim();
                win.disconnectObject(this);
                store.win = null;
                // One that closed before it was shown is not started again.
                if (store.shown)
                    this._readyLater(AGAIN_MS);
            }, this);
    }

    /**
     * On top only while it is down: Mutter refuses the focus to a new window
     * that one always on top would cover, and counts minimized ones too.
     */
    _syncAbove() {
        const win = store.win;
        if (win.minimized === !win.is_above())
            return;
        if (win.minimized)
            win.unmake_above();
        else
            win.make_above();
    }

    _place(monitor) {
        const {area, gap} = this._tiling.viewOf(monitor);
        const {width, height} = this._config.values.dropdown;
        const w = Math.round((area.width - 2 * gap) * share(width, 0.6));
        return {
            x: area.x + Math.round((area.width - w) / 2),
            y: area.y + gap,
            width: w,
            height: Math.round((area.height - 2 * gap) * share(height, 0.6)),
        };
    }

    _move(monitor) {
        const win = store.win;
        const r = this._place(monitor);
        if (win.get_monitor() !== monitor)
            win.move_to_monitor(monitor);
        win.move_resize_frame(true, r.x, r.y, r.width, r.height);
        this._aim(monitor);
    }

    /**
     * An app with a smallest size of its own can answer with another size
     * than the one asked for, and Mutter then leaves the window where it
     * was. It is put in its place again once it has its size.
     */
    _aim(monitor) {
        this._dropAim();
        this._aimed = {monitor, until: GLib.get_monotonic_time() / 1000 + AIM_MS};
        this._aimId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ANSWER_MS, () => {
            this._aimId = 0;
            this._align();
            return GLib.SOURCE_REMOVE;
        });
    }

    _dropAim() {
        if (this._aimId)
            GLib.source_remove(this._aimId);
        this._aimId = 0;
        this._aimed = null;
    }

    _align() {
        const aimed = this._aimed;
        const win = store.win;
        if (!aimed || !win || GLib.get_monotonic_time() / 1000 > aimed.until)
            return;
        const {area, gap} = this._tiling.viewOf(aimed.monitor);
        const frame = win.get_frame_rect();
        const x = area.x + Math.round((area.width - frame.width) / 2);
        const y = area.y + gap;
        if (frame.x !== x || frame.y !== y)
            win.move_frame(true, x, y);
    }

    _show() {
        const win = store.win;
        const monitor = this._tiling.activeMonitor;
        const actor = win.get_compositor_private();
        if (actor)
            Main.wm.skipNextEffect(actor);
        win.unminimize();
        // Where it was left, but on the monitor in use.
        if (win.get_monitor() !== monitor || !store.shown)
            this._move(monitor);
        store.shown = true;
        win.activate(global.get_current_time());
        this._start(true);
    }

    _hide() {
        const win = store.win;
        // Before it is minimized: the copy is of what is drawn.
        this._start(false);
        const actor = win.get_compositor_private();
        if (actor)
            Main.wm.skipNextEffect(actor);
        win.minimize();
    }

    /**
     * Move a copy of the window down to its place (shows) or up out of the
     * monitor. A press while it moves turns it round where it is.
     */
    _start(shows) {
        const win = store.win;
        const actor = win.get_compositor_private();
        if (!actor)
            return;
        if (!St.Settings.get().enable_animations) {
            this._endSlide();
            return;
        }
        if (!this._slide) {
            const {clone, cut, sync} = this._tiling.copyOf(win);
            this._slide = {clone, cut};
            this._tiling.holdFlying(win, true);
            win.connectObject('position-changed', sync, 'size-changed', sync, clone);
            actor.connectObject('destroy', () => this._endSlide(), clone);
            clone.translation_y = shows ? -this._way() : 0;
        }
        const {clone} = this._slide;
        clone.remove_all_transitions();
        clone.ease({
            translation_y: shows ? 0 : -this._way(),
            duration: SLIDE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => this._endSlide(),
        });
    }

    /** px from the place of the copy to over the top of its monitor. */
    _way() {
        // Not the height of the copy: that is 0 until it is laid out.
        const {clone} = this._slide;
        return Math.max(1, clone.y + store.win.get_buffer_rect().height * clone.scale_y);
    }

    _endSlide() {
        const slide = this._slide;
        this._slide = null;
        if (!slide)
            return;
        slide.clone.remove_all_transitions();
        slide.cut.destroy();
        if (store.win)
            this._tiling.holdFlying(store.win, false);
    }
}
