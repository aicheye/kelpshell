// SPDX-License-Identifier: GPL-3.0-or-later

// The popups, drawn once after a login, before they are first opened.
//
// The first time a popup is shown the shell does work it never does again:
// St matches the stylesheet against every widget in it, draws their
// backgrounds and borders into textures, Pango shapes the text and the
// glyphs are drawn into the glyph cache. The animations wait for that
// (lib/settle.js), so they look the same every time, but the popup comes up
// later. Measured on a 144 Hz monitor with eight windows, as the time the
// shell runs nothing else right after the popup is asked for, the first
// time against the later ones: launcher 35 ms against 0 to 17, shortcuts 93
// against 0, calendar 34 against 0 to 14, quick settings 49 against 0.
//
// Here each popup is shown once before that, for the two frames the work
// takes, with a clip of one pixel at an opacity of 1 of 255: nothing of it
// can be seen, and a click anywhere else goes to the window under it. An
// opacity of 0 would not do: an actor at 0 is not drawn at all. Nor would a
// clip with no area: the buffers of the blur and of the fade were then made
// at the first opening (the shortcuts 23 ms in one frame, 8 with this). A
// Clutter.Clone of the hidden popup, which draws it without showing it, does
// half of the work only: St computes the styles of what was added in an idle
// callback, for widgets that are mapped, and a clone's source is mapped
// only while it is drawn.
//
// Measured the same way with it, first time against later: launcher 16 ms
// against 0 to 10, shortcuts 31 against 0. What is left is the code of
// open() running for the first time.
//
// One popup is shown at a time, when nothing has been pressed or moved for
// IDLE_MS, so the 10 to 60 ms each takes do not delay input, and the stage
// has drawn no frame for QUIET_MS, so they do not hold back a frame of an
// animation: one that no input started, a window an app opens, or one that
// runs longer than IDLE_MS after its input. None while a monitor shows a
// fullscreen window, a video whose frames they would drop. A popup that
// was opened before its turn is left out, and one that is opened during its
// turn is given back at once (endRehearsal).
//
// St drops every style it has computed when the stylesheet changes, which a
// change of the colour scheme does, and the styles of a card when its
// material changes, which a change of the wallpaper does. All of them are
// shown again after either (restart).

import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// ms after the session has started before the first popup is drawn. The
// shell and the apps that start with the session are busy for that time.
const START_MS = 2000;
// ms without input before a popup is drawn.
const IDLE_MS = 400;
// ms from one popup to the next.
const PAUSE_MS = 150;
// ms after which a popup is hidden again whatever has been drawn.
const LIMIT_MS = 500;
// ms without a frame drawn before a popup is drawn.
const QUIET_MS = 150;
// ms a popup waits for that at most: a window that draws all the time, a
// video that is not fullscreen, would hold it back for good.
const QUIET_WAIT_MS = 10000;

// The popup that is shown now: {actor, end()}.
let current = null;
// The Rehearsal that is enabled.
let active = null;

/** actor is about to be opened on the screen: its turn here ends now. */
export function endRehearsal(actor) {
    if (current?.actor === actor)
        current.end();
}

/**
 * The popup added as name has new content that has not been drawn: it is
 * shown once more, as after a login.
 */
export function rehearseAgain(name) {
    active?.again(name);
}

export class Rehearsal {
    constructor() {
        this._popups = [];     // {name, prepare}, all of them
        this._queue = [];      // those that wait for their turn
        this._sources = new Set();
        this._startId = 0;
        this._paintId = 0;
        this._watch = 0;
        this._enabled = false;
        this._lastPaint = 0;       // monotonic us of the last frame, while popups wait
        this._quietSince = 0;      // when the next popup began to wait for a still stage
        this._stillId = 0;
        this._stillWait = 0;
    }

    /**
     * prepare(): gives the popup the content, the size and the place it has
     * when it is shown, without showing it, and returns {actor, isOpen()},
     * or null when there is nothing to do. isOpen() tells whether the popup
     * has been opened meanwhile: it is then not hidden again at the end. With
     * inner, an actor inside actor that is hidden too while the popup is
     * closed: it is shown and hidden with it.
     */
    add(name, prepare) {
        this._popups.push({name, prepare});
    }

    enable() {
        this._enabled = true;
        active = this;
        this._monitor = global.backend.get_core_idle_monitor();
        if (Main.layoutManager._startingUp)
            Main.layoutManager.connectObject('startup-complete', () => this._start(), this);
        else
            this._start();
        St.ThemeContext.get_for_stage(global.stage).connectObject(
            'changed', () => this._start(), this);
        // Waiting for the end of a fullscreen window, see _next().
        global.display.connectObject('in-fullscreen-changed', () => {
            if (!this._anyFullscreen())
                this._next();
        }, this);
    }

    /** Whether a monitor shows a fullscreen window. */
    _anyFullscreen() {
        return Main.layoutManager.monitors.some(m => global.display.get_monitor_in_fullscreen(m.index));
    }

    /** The styles of the popups were dropped: all of them again. */
    restart() {
        if (this._enabled && !Main.layoutManager._startingUp)
            this._start();
    }

    /** The popup added as name, after those that wait. */
    again(name) {
        const popup = this._popups.find(p => p.name === name);
        if (!popup || this._queue.includes(popup) || Main.layoutManager._startingUp)
            return;
        this._queue.push(popup);
        // Its turn comes after a pause, as it would after another popup.
        if (!current && !this._startId)
            this._later(PAUSE_MS, () => this._next());
    }

    /** All of them, START_MS from now. */
    _start() {
        if (this._startId) {
            GLib.source_remove(this._startId);
            this._sources.delete(this._startId);
        }
        this._startId = this._later(START_MS, () => {
            this._startId = 0;
            this._queue = [...this._popups];
            this._next();
        });
    }

    disable() {
        this._enabled = false;
        if (active === this)
            active = null;
        Main.layoutManager.disconnectObject(this);
        St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
        global.display.disconnectObject(this);
        current?.end();
        for (const id of this._sources)
            GLib.source_remove(id);
        this._sources.clear();
        if (this._watch)
            this._monitor.remove_watch(this._watch);
        this._watch = 0;
        this._startId = 0;
        this._stillWait = 0;
        this._queue = [];
        this._stopWatchingFrames();
    }

    _later(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._sources.delete(id);
            if (this._enabled)
                fn();
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(id);
        return id;
    }

    /** No popup waits: the frames need not be watched. */
    _stopWatchingFrames() {
        if (this._stillId)
            global.stage.disconnect(this._stillId);
        this._stillId = 0;
        this._quietSince = 0;
    }

    _next() {
        if (this._queue.length === 0) {
            if (!current)
                this._stopWatchingFrames();
            return;
        }
        if (current)
            return;
        // Not over a fullscreen window: nothing pressed for a while there
        // is a video, and a rehearsal of up to 60 ms dropped its frames.
        // The end of the fullscreen window calls this again.
        if (this._anyFullscreen())
            return;
        if (!this._still())
            return;
        if (this._monitor.get_idletime() < IDLE_MS) {
            // Called once, when nothing was pressed or moved for IDLE_MS.
            if (!this._watch) {
                this._watch = this._monitor.add_idle_watch(IDLE_MS, () => {
                    this._monitor.remove_watch(this._watch);
                    this._watch = 0;
                    if (this._enabled)
                        this._next();
                });
            }
            return;
        }
        this._quietSince = 0;
        const {name, prepare} = this._queue.shift();
        let popup = null;
        try {
            popup = prepare();
        } catch (e) {
            console.warn(`kelpshell: rehearsal, ${name}: ${e.message}`);
        }
        const actor = popup?.actor;
        // Shown already: it was opened first. A clip of its own is left alone.
        if (!actor || actor.visible || actor.has_clip || !actor.get_stage()) {
            this._later(PAUSE_MS, () => this._next());
            return;
        }
        this._show(actor, popup.isOpen, popup.inner && popup.inner !== actor ? popup.inner : null);
    }

    /**
     * Whether the stage has drawn no frame for QUIET_MS, or a popup has
     * waited QUIET_WAIT_MS for that. If not, _next() is called again later.
     */
    _still() {
        if (!this._stillId) {
            this._stillId = global.stage.connect('after-paint', () => {
                this._lastPaint = GLib.get_monotonic_time();
            });
        }
        const now = GLib.get_monotonic_time();
        this._quietSince ||= now;
        const quiet = (now - this._lastPaint) / 1000;
        if (quiet >= QUIET_MS || (now - this._quietSince) / 1000 >= QUIET_WAIT_MS)
            return true;
        // One call waits at a time.
        if (!this._stillWait) {
            this._stillWait = this._later(Math.max(1, Math.ceil(QUIET_MS - quiet)), () => {
                this._stillWait = 0;
                this._next();
            });
        }
        return false;
    }

    _show(actor, isOpen, inner) {
        const entry = current = {
            actor,
            end: () => {
                if (current !== entry)
                    return;
                current = null;
                if (this._paintId)
                    global.stage.disconnect(this._paintId);
                this._paintId = 0;
                actor.disconnectObject(this);
                if (!entry.destroyed) {
                    if (!isOpen()) {
                        inner?.hide();
                        actor.hide();
                    }
                    actor.remove_clip();
                    actor.set_opacity_override(-1);
                }
                if (this._enabled)
                    this._later(PAUSE_MS, () => this._next());
            },
        };
        actor.connectObject('destroy', () => {
            entry.destroyed = true;
            entry.end();
        }, this);
        actor.set_clip(0, 0, 1, 1);
        actor.set_opacity_override(1);
        actor.show();
        inner?.show();
        // A frame lays it out and draws it. St then computes the styles of
        // what was added, in an idle callback, and the frame after that has
        // the layout that follows: the same course as in lib/settle.js.
        this._afterPaint(() => {
            const id = GLib.idle_add(GLib.PRIORITY_LOW, () => {
                this._sources.delete(id);
                if (current !== entry)
                    return GLib.SOURCE_REMOVE;
                actor.queue_redraw();
                this._afterPaint(entry.end);
                return GLib.SOURCE_REMOVE;
            });
            this._sources.add(id);
        });
        this._later(LIMIT_MS, entry.end);
    }

    _afterPaint(fn) {
        if (this._paintId)
            global.stage.disconnect(this._paintId);
        this._paintId = global.stage.connect('after-paint', () => {
            global.stage.disconnect(this._paintId);
            this._paintId = 0;
            fn();
        });
    }
}
