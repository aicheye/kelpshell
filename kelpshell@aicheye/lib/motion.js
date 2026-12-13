// SPDX-License-Identifier: GPL-3.0-or-later

// The one motion of everything that comes out of the sidebar and goes back
// into it: a notification banner by the notification card, the AirPods
// card, the window preview and the media details. It moves SLIDE px to the
// right while it fades in, and back while it fades out, over the shell's
// banner time. A card beside the sidebar's cards goes back into them,
// under them, until its left edge is at theirs (goUnder).

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {easeSettled} from './settle.js';

// px, logical: how far it moves.
export const SLIDE = 16;
export const MOTION_MS = MessageTray.ANIMATION_TIME;
// ms of every change the pointer makes by coming onto an element or leaving
// it, as $motion of the stylesheet (style/_theme.scss).
export const HOVER_MS = 120;
const MODE = Clutter.AnimationMode.EASE_OUT_CUBIC;

// Actors on their way back in.
const leaving = new WeakSet();

function slide() {
    return SLIDE * St.ThemeContext.get_for_stage(global.stage).scale_factor;
}

/**
 * actor comes out of the sidebar to translation_x x. One that is not shown
 * starts SLIDE px left of it and see-through; one that is shown, or on its
 * way in, moves on from where it is. The move starts once the actor has been drawn
 * (settle.js). fresh: start SLIDE px left of x also when shown.
 * onComplete: when it is there.
 */
export function comeOut(actor, x = 0, {fresh = false, onComplete} = {}) {
    const hidden = fresh || !actor.visible || actor.opacity === 0;
    leaving.delete(actor);
    actor.remove_all_transitions();
    actor.show();
    if (hidden) {
        actor.translation_x = x - slide();
        // A rehearsal (lib/warm.js) leaves the actor opaque.
        actor.opacity = 0;
    }
    easeSettled(actor, {
        opacity: 255,
        translation_x: x,
        duration: MOTION_MS,
        mode: MODE,
        onComplete,
    });
}

/**
 * actor goes back into the sidebar and fades out. onStopped(finished):
 * finished is false when comeOut() took it out again first. animate false:
 * at once.
 */
export function goIn(actor, {onStopped, animate = true} = {}) {
    actor.remove_all_transitions();
    leaving.add(actor);
    actor.ease({
        opacity: 0,
        translation_x: actor.translation_x - slide(),
        duration: animate ? MOTION_MS : 0,
        mode: MODE,
        onStopped: finished => {
            if (finished)
                leaving.delete(actor);
            onStopped?.(finished);
        },
    });
}

/**
 * actor, placed under the cards, slides distance px to the left into
 * them and fades out as it goes, as goIn() over a longer way. onStopped as
 * for goIn().
 */
export function goUnder(actor, distance, {onStopped} = {}) {
    actor.remove_all_transitions();
    leaving.add(actor);
    actor.ease({
        opacity: 0,
        translation_x: actor.translation_x - distance,
        duration: MOTION_MS,
        mode: MODE,
        onStopped: finished => {
            if (finished)
                leaving.delete(actor);
            onStopped?.(finished);
        },
    });
}

/** Whether actor is on its way back into the sidebar. */
export function isLeaving(actor) {
    return leaving.has(actor);
}
