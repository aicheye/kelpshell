// SPDX-License-Identifier: GPL-3.0-or-later

// Which of what lib/ draws is over which. The shell keeps the windows, its
// own chrome and what an extension adds in one group (uiGroup), or on the
// stage, in the order they were added in, and the shell raises some of them
// itself. A part that needs a place between the others takes a layer of the
// list here with setLayer(). No part moves itself or another one next to a
// sibling it knows of: the sibling moves, or is made again after a lock, and
// the two are the wrong way round.

import {debug} from './debug.js';

// From the bottom to the top. at: where in the group an actor of the layer
// goes. 'over' is right over the layer under it that has an actor, 'under'
// right under the one over it, so the shell's actors between two layers stay
// on the side they are on; 'top' is over everything. An actor of a layer
// with none of these stays where its owner or the shell has added it, and
// the others go around it.
const LAYERS = [
    {name: 'windows'},
    {name: 'blur', at: 'over'},                // of the windows under the sidebar, lib/edgefade.js
    {name: 'darkening', at: 'over'},
    {name: 'overview-wallpaper', at: 'under'},
    // The two of them while the overview is open: over the picture of the
    // wallpaper, so that they are seen as they slide.
    {name: 'overview-blur', at: 'over'},
    {name: 'overview-darkening', at: 'over'},
    // The sidebar slides out over the overview and back in over it, as it
    // is over the windows.
    {name: 'overview', at: 'under'},
    // The blur as the overview closes: its copies of the windows are over
    // the windows.
    {name: 'overview-closing-blur', at: 'over'},
    // Cards that come out of the sidebar. Their shadow, 36 px wide, reaches
    // over the cards of the sidebar 8 px to their left, and darkened them.
    {name: 'beside-sidebar', at: 'under'},
    {name: 'sidebar'},
    // The lock screen while it comes down and while it waits to go up. Only
    // the lock screen moves: under it, the sidebar was also under other
    // chrome that covers the screen, and a drop on it found that chrome in
    // its place.
    {name: 'lock-screen', at: 'over'},
    // Under the dialogs of the shell, so a dialog opened from a menu
    // (Restart… on the power page) dims it with the rest of the screen,
    // and the menu is there as it was once the dialog closes.
    {name: 'menu', at: 'under'},
    {name: 'dialogs'},
    {name: 'dragged', at: 'top'},              // the icon under the pointer
    {name: 'drop-mark', at: 'top'},            // which that icon would cover
    {name: 'blank-screen', at: 'top'},         // over everything, the cursor aside

    // On the stage, over uiGroup.
    {name: 'recorded-area', at: 'top'},        // the darkening around it and its outline
    {name: 'unrecorded', at: 'top'},           // what the native module paints, see lib/privacy.js
    {name: 'session-end', at: 'top'},
];

const INDEX = new Map(LAYERS.map((layer, i) => [layer.name, i]));
const placed = new Map();   // actor -> index in LAYERS

/** The actors of the layers from first to last that are children of parent, by layer. */
function among(parent, first, last) {
    const found = [];
    for (let i = first; i <= last; i++) {
        for (const [actor, index] of placed) {
            if (index === i && actor.get_parent() === parent)
                found.push(actor);
        }
    }
    return found;
}

function put(actor, index) {
    const parent = actor.get_parent();
    const {at} = LAYERS[index];
    const order = parent.get_children();
    const by = (a, b) => order.indexOf(a) - order.indexOf(b);
    const lower = among(parent, 0, index - 1).sort(by).at(-1);
    const upper = among(parent, index + 1, LAYERS.length - 1).sort(by)[0];
    if (at === 'top')
        parent.set_child_above_sibling(actor, null);
    else if (at === 'over' ? lower : !upper && lower)
        parent.set_child_above_sibling(actor, lower);
    else if (upper)
        parent.set_child_below_sibling(actor, upper);
}

/** The first actor that is on the wrong side of another one and can move, or null. */
function misplaced(parent) {
    const order = parent.get_children();
    const actors = among(parent, 0, LAYERS.length - 1);
    for (const [i, low] of actors.entries()) {
        for (const high of actors.slice(i + 1)) {
            const [l, h] = [LAYERS[placed.get(low)], LAYERS[placed.get(high)]];
            if (l === h || order.indexOf(low) < order.indexOf(high))
                continue;
            if (h.at === 'top')
                return high;
            if (l.at || h.at)
                return l.at ? low : high;
        }
    }
    return null;
}

/** Put the actors that a new one is on the wrong side of back in the order of the list. */
function mend(parent) {
    // Each move settles one actor. The count ends it if the shell's own
    // actors are not in the order the list has them in.
    for (let left = 4 * placed.size; left > 0; left--) {
        const actor = misplaced(parent);
        if (!actor)
            return;
        put(actor, placed.get(actor));
    }
    debug('layers: the order of the list cannot be kept');
}

/**
 * Give actor, which has a parent, the layer of that name: at once, and again
 * whenever another one is placed on the wrong side of it, until it is
 * destroyed or gets another layer.
 */
export function setLayer(actor, name) {
    const index = INDEX.get(name);
    const {at} = LAYERS[index];
    if (!placed.has(actor))
        actor.connect('destroy', () => placed.delete(actor));
    if (at && (at === 'top' || placed.get(actor) !== index)) {
        placed.delete(actor);      // the last of its layer
        placed.set(actor, index);
        put(actor, index);
    }
    placed.set(actor, index);
    mend(actor.get_parent());
}
