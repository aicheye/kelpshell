// SPDX-License-Identifier: GPL-3.0-or-later

// The drop-down window: one window that a key brings down from the top of
// the monitor in use, over any workspace, and sends up again.
//
// The first press starts dropdown.command, the terminal by default, and
// takes the window it opens. set-drop-down takes the focused window in its
// place, a notes app for example, or puts the drop-down window back among
// the others.
//
// The window is on all workspaces, above the others and on no strip. Hidden,
// it is minimized, so the focus goes to the window under it at the press. A
// copy of it moves meanwhile: a minimized window is not drawn.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {kept} from './kept.js';

const SLIDE_MS = 250;
// The longest the window of dropdown.command takes to open.
const OPEN_MS = 10000;
// The time an app gets to answer with a size, see _aim().
const ANSWER_MS = 250;
const AIM_MS = 1500;
// After a disable that no enable follows, the window is an ordinary one.
const RELEASE_MS = 1000;

// win: the window, across a lock and a reload.
const store = kept('dropdown', () => ({win: null, releaseId: 0}));

function share(value, fallback) {
    return typeof value === 'number' && value > 0 ? Math.min(1, Math.max(0.2, value)) : fallback;
}

export class Dropdown {
    /** command(): what opens the window. spawn(command): run it. */
    constructor(config, tiling, command, spawn) {
        this._config = config;
        this._tiling = tiling;
        this._command = command;
        this._spawn = spawn;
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
    }

    /** lock: the screen locks, and enable() runs again at the unlock. */
    disable(lock = false) {
        this._endSlide();
        this._dropAim();
        const win = store.win;
        win?.disconnectObject(this);
        this._tiling.dropdown = null;
        if (!win || lock)
            return;
        store.releaseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RELEASE_MS, () => {
            store.releaseId = 0;
            store.win = null;
            if (global.display.list_all_windows().includes(win)) {
                win.unmake_above();
                win.unstick();
                win.unminimize();
            }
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

    /** The key: show the window, give it the focus, or hide it. */
    toggle() {
        const win = store.win;
        if (!win) {
            if (GLib.get_monotonic_time() / 1000 < this._until)
                return;
            this._until = GLib.get_monotonic_time() / 1000 + OPEN_MS;
            this._spawn(this._command());
        } else if (win.minimized) {
            this._show();
        } else if (win.has_focus()) {
            this._hide();
        } else {
            win.activate(global.get_current_time());
        }
    }

    /** The other key: the focused window is the drop-down one, or is no longer. */
    set() {
        const win = global.display.focus_window;
        if (!win || win.get_window_type() !== Meta.WindowType.NORMAL || win.get_transient_for())
            return;
        if (this.is(win)) {
            // Which takes it back with release().
            this._tiling.toggleFloat();
            return;
        }
        const old = store.win;
        if (old) {
            this.release(old);
            old.unminimize();
            this._tiling.tileAgain(old);
        }
        this._until = 0;
        if (win.is_fullscreen())
            win.unmake_fullscreen();
        this._adopt(win);
        this._tiling.floatTo(win, this._place(this._tiling.activeMonitor));
        this._aim(this._tiling.activeMonitor);
    }

    /** win is an ordinary window again. The caller finds a place for it. */
    release(win) {
        if (!this.is(win))
            return;
        this._endSlide();
        this._dropAim();
        win.disconnectObject(this);
        store.win = null;
        win.unmake_above();
        win.unstick();
    }

    /**
     * A new window, before it has a place: whether it is the one the key
     * waits for. The window has its app by then, and gives its class.
     */
    claim(win) {
        if (this.is(win))
            return true;
        if (store.win || GLib.get_monotonic_time() / 1000 >= this._until ||
            win.get_window_type() !== Meta.WindowType.NORMAL || win.get_transient_for() ||
            !this._opened(win))
            return false;
        this._until = 0;
        this._adopt(win);
        return true;
    }

    /** The place the window gets when it opens: {x, y, width, height}. */
    get openPlace() {
        return this._place(this._tiling.activeMonitor);
    }

    /** The shell has mapped the new window. */
    mapped() {
        this._move(this._tiling.activeMonitor);
        this._start(true);
    }

    /** Whether win is of the program that the command starts. */
    _opened(win) {
        const program = GLib.path_get_basename(this._command().trim().split(/\s+/)[0]).toLowerCase();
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
        win.make_above();
        win.connectObject(
            'size-changed', () => this._align(),
            'unmanaging', () => {
                this._endSlide();
                this._dropAim();
                win.disconnectObject(this);
                store.win = null;
            }, this);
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
        if (win.get_monitor() !== monitor)
            this._move(monitor);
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
        const {clone} = this._slide;
        return Math.max(1, clone.y + clone.height * clone.scale_y);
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
