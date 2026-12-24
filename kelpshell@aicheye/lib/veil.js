// SPDX-License-Identifier: GPL-3.0-or-later

// How much of a window is seen. Several things hide a window or fade it: it
// waits for its monitor, a copy of it moves in its place, it is dragged into
// the sidebar, the desktop goes at a lock. Two of them can do it at once, and
// the one that ends first must not show a window the other still hides. So
// each gives its own reason here, and the opacity of the window's actor is
// what they leave of it together. Nothing else in lib/ writes that opacity.

import Clutter from 'gi://Clutter';
import St from 'gi://St';

const veils = new WeakMap();   // window actor -> Map of reason -> {level, hidden, timeline}

/** The part of the actor its reasons leave, from 0 to 1. */
function levelOf(actor) {
    let level = 1;
    for (const veil of veils.get(actor)?.values() ?? [])
        level *= veil.level;
    return level;
}

function apply(actor) {
    const level = levelOf(actor);
    // The shell fades a window it maps or minimizes: that ends here for a
    // window that is hidden meanwhile, and else goes on.
    if (level < 1)
        actor.remove_transition('opacity');
    actor.opacity = Math.round(255 * level);
}

/** The entry of a reason, with no fade of it running. */
function entry(actor, reason, make) {
    let reasons = veils.get(actor);
    if (!reasons && make)
        veils.set(actor, reasons = new Map());
    let veil = reasons?.get(reason);
    if (!veil && make)
        reasons.set(reason, veil = {level: 1, hidden: false, timeline: null});
    const timeline = veil?.timeline;
    if (timeline) {
        veil.timeline = null;
        timeline.stop();
    }
    return veil ?? null;
}

function drop(actor, reason) {
    const reasons = veils.get(actor);
    reasons?.delete(reason);
    if (reasons?.size === 0)
        veils.delete(actor);
}

/** The level of a reason goes to level, over ms. */
function go(actor, reason, veil, level, ms, mode) {
    const end = () => {
        veil.level = level;
        if (level >= 1)
            drop(actor, reason);
        apply(actor);
    };
    const settings = ms > 0 ? St.Settings.get() : null;
    if (!settings?.enable_animations) {
        end();
        return;
    }
    const from = veil.level;
    const timeline = new Clutter.Timeline({
        actor, duration: ms * settings.slow_down_factor, progress_mode: mode,
    });
    veil.timeline = timeline;
    timeline.connect('new-frame', () => {
        veil.level = from + (level - from) * timeline.get_progress();
        apply(actor);
    });
    timeline.connect('completed', () => {
        if (veil.timeline !== timeline)
            return;
        veil.timeline = null;
        end();
    });
    apply(actor);
    timeline.start();
}

/**
 * Hide a window's actor for reason, at once or over ms, until show() with
 * the same reason. reason: a string, or an object that only its owner has.
 */
export function hide(actor, reason, ms = 0, mode = Clutter.AnimationMode.EASE_OUT_QUAD) {
    const veil = entry(actor, reason, true);
    veil.hidden = true;
    go(actor, reason, veil, 0, ms, mode);
}

/** reason hides the window no more. It fades in over ms, if nothing else hides it. */
export function show(actor, reason, ms = 0, mode = Clutter.AnimationMode.EASE_OUT_QUAD) {
    const veil = entry(actor, reason, false);
    if (!veil)
        return;
    veil.hidden = false;
    go(actor, reason, veil, 1, ms, mode);
}

/** Draw the window at level, 0 to 1, for reason. A window dimmed to 0 is not hidden. */
export function dim(actor, reason, level) {
    const veil = entry(actor, reason, level < 1);
    if (!veil)
        return;
    veil.hidden = false;
    go(actor, reason, veil, level, 0);
}

/** Whether something hides the window, see hide(). */
export function isHidden(actor) {
    return [...veils.get(actor)?.values() ?? []].some(veil => veil.hidden);
}

/** Whether the window is on its way in after show(). */
export function isFadingIn(actor) {
    return [...veils.get(actor)?.values() ?? []].some(veil => veil.timeline && !veil.hidden);
}
