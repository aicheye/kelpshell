// SPDX-License-Identifier: GPL-3.0-or-later

// The motions of the desktop as a session or a lock begins and ends. A
// login and an unlock bring it in the same way, a log out and a lock take
// it away the same way:
//   - out: the sidebar slides off the left edge and fades, the darkening
//     under it goes, and the windows shrink to PEEL_SCALE and fade, over
//     PEEL_MS,
//   - in: the windows grow from PEEL_SCALE and fade in over PEEL_MS, and
//     from SIDEBAR_AT ms the sidebar slides in from the left edge over
//     SIDEBAR_IN_MS, with the darkening under it.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import St from 'gi://St';

import {dim} from './veil.js';

export const PEEL_MS = 320;
export const PEEL_SCALE = 0.96;
export const SIDEBAR_AT = 300;
export const SIDEBAR_IN_MS = 450;
const OUT_MODE = Clutter.AnimationMode.EASE_IN_OUT_QUAD;
const IN_MODE = Clutter.AnimationMode.EASE_OUT_CUBIC;

// A gap between two runs of the main loop longer than this is a stop.
const QUIET_GAP_MS = 12;

/**
 * Call fn once the main loop has run quietMs without a stop, or after
 * limitMs. A motion that starts while the shell is still busy with what
 * changed (a session or an unlock starting) skips most of its frames.
 * Returns what cancels it.
 */
export function whenQuiet(fn, quietMs, limitMs) {
    const start = GLib.get_monotonic_time();
    let last = start;
    let quietSince = start;
    let id = GLib.timeout_add(GLib.PRIORITY_HIGH, 2, () => {
        const now = GLib.get_monotonic_time();
        if (now - last > QUIET_GAP_MS * 1000)
            quietSince = now;
        last = now;
        if (now - quietSince < quietMs * 1000 && now - start < limitMs * 1000)
            return GLib.SOURCE_CONTINUE;
        id = 0;
        fn();
        return GLib.SOURCE_REMOVE;
    });
    return () => {
        if (id)
            GLib.source_remove(id);
        id = 0;
    };
}

function animated() {
    return St.Settings.get().enable_animations;
}

/** The translation that has the sidebar off the left edge of its monitor. */
function offEdge(sidebar) {
    const actor = sidebar.actor;
    return -(actor.x - (sidebar.monitor?.x ?? 0) + actor.width);
}

/**
 * The sidebar slides out. sidebar: the Sidebar, or null. Returns what
 * puts it back as it was, at once.
 */
export function sidebarOut(sidebar, ms = PEEL_MS) {
    const actor = sidebar?.actor;
    if (!actor)
        return () => {};
    const back = {translation_x: actor.translation_x, opacity: actor.opacity};
    actor.ease({
        translation_x: offEdge(sidebar),
        opacity: 0,
        duration: animated() ? ms : 0,
        mode: OUT_MODE,
    });
    sidebar.tiling?.fade?.fadeTo(0, animated() ? ms : 0);
    return () => {
        actor.remove_all_transitions();
        actor.set(back);
        sidebar.tiling?.fade?.fadeTo(1);
    };
}

// While a session opens, the sidebar is drawn in its place under the cover
// of the opening until its slide in starts (lib/tweaks.js). Cards beside
// it wait for it, see sidebarSettled().
let opening = false;

/** The session opens (true) until the sidebar starts to slide in (false). */
export function setOpening(value) {
    opening = value;
}

/**
 * Whether the sidebar is where it stays: not under the cover of an opening
 * session, not off screen, and not on its way in. Its position is NaN from
 * when it is made until its first layout.
 */
export function sidebarSettled(sidebar) {
    const actor = sidebar?.actor;
    return !opening && !!actor?.mapped && !Number.isNaN(actor.get_transformed_position()[0]) &&
        actor.translation_x === 0 &&
        actor.opacity === 255 && !actor.get_transition('translation-x');
}

/** The sidebar off the left edge and clear at once, as sidebarIn() starts it. */
export function sidebarAway(sidebar) {
    const actor = sidebar?.actor;
    if (!actor || !animated())
        return;
    actor.remove_all_transitions();
    actor.translation_x = offEdge(sidebar);
    actor.opacity = 0;
    sidebar.tiling?.fade?.fadeTo(0);
}

/**
 * The sidebar slides in from off the left edge, from delay ms on. Returns
 * what stops the darkening from coming in, for a sidebar that is taken
 * down first.
 */
export function sidebarIn(sidebar, delay = SIDEBAR_AT) {
    const actor = sidebar?.actor;
    if (!actor)
        return () => {};
    const fade = sidebar.tiling?.fade;
    if (!animated()) {
        actor.remove_all_transitions();
        actor.translation_x = 0;
        actor.opacity = 255;
        fade?.fadeTo(1);
        return () => {};
    }
    actor.translation_x = offEdge(sidebar);
    actor.opacity = 0;
    fade?.fadeTo(0);
    actor.ease({
        translation_x: 0,
        opacity: 255,
        delay,
        duration: SIDEBAR_IN_MS,
        mode: IN_MODE,
    });
    let id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
        id = 0;
        fade?.fadeTo(1, SIDEBAR_IN_MS);
        return GLib.SOURCE_REMOVE;
    });
    return () => {
        if (id)
            GLib.source_remove(id);
        id = 0;
    };
}

/**
 * The windows, drawn smaller around their middles and faded. The scale is
 * the actors' child transform: lib/tiling.js writes their own scale for
 * windows without focus (windows.unfocusedScale), and the two multiply.
 * level 1 is the windows as they are, 0 is PEEL_SCALE and clear.
 */
class WindowsPeel {
    constructor(actors) {
        this._actors = new Set(actors);
        for (const actor of actors)
            actor.connectObject('destroy', () => this._actors.delete(actor), this);
        this._level = 1;
        this._timeline = null;
    }

    _apply(level) {
        this._level = level;
        const k = PEEL_SCALE + (1 - PEEL_SCALE) * level;
        for (const actor of this._actors) {
            if (level >= 1) {
                actor.set_child_transform(null);
                dim(actor, 'peel', 1);
                continue;
            }
            const cx = actor.width / 2, cy = actor.height / 2;
            const m = new Graphene.Matrix().init_translate(new Graphene.Point3D({x: -cx, y: -cy, z: 0}));
            m.scale(k, k, 1);
            m.translate(new Graphene.Point3D({x: cx, y: cy, z: 0}));
            actor.set_child_transform(m);
            dim(actor, 'peel', level);
        }
    }

    /** To level over ms, from where it is. */
    to(level, ms, mode) {
        this._timeline?.stop();
        this._timeline = null;
        if (!ms || !animated()) {
            this._apply(level);
            this._end(level);
            return;
        }
        const from = this._level;
        const timeline = new Clutter.Timeline({actor: global.stage, duration: ms, progress_mode: mode});
        timeline.connect('new-frame', () => this._apply(from + (level - from) * timeline.get_progress()));
        timeline.connect('completed', () => {
            this._timeline = null;
            this._apply(level);
            this._end(level);
        });
        this._timeline = timeline;
        timeline.start();
    }

    _end(level) {
        if (level < 1)
            return;
        for (const actor of this._actors)
            actor.disconnectObject(this);
        this._actors.clear();
    }
}

/**
 * The windows shrink and fade. Returns {back(ms)}, which brings them back
 * over ms, or at once with 0.
 */
export function windowsOut(ms = PEEL_MS) {
    const peel = new WindowsPeel(global.get_window_actors());
    peel.to(0, ms, OUT_MODE);
    return {back: (backMs = 0) => peel.to(1, backMs, IN_MODE)};
}

/** The windows grow back from PEEL_SCALE and fade in. */
export function windowsIn(ms = PEEL_MS) {
    if (!animated())
        return;
    const peel = new WindowsPeel(global.get_window_actors().filter(a => a.visible));
    peel._apply(0);
    peel.to(1, ms, IN_MODE);
}
