// SPDX-License-Identifier: GPL-3.0-or-later

// The text of every label is redrawn with a margin of one pixel.
//
// Clutter redraws the part of the screen that a text actor's paint volume
// covers when the text changes or moves, and that volume is Pango's ink
// rectangle of the layout, rounded out to whole logical pixels. At scale 2
// the glyphs reach one device pixel past it, at the top and at the left: in
// the media card's title and times, 14 of 18 texts measured had a row of
// glyph pixels above the volume, of up to 209 of 255 (plain St.Label and
// steadyLine() alike). A frame that redraws only that volume leaves the old
// text's top row and left column on the screen and cuts the new text's top
// row off, until a larger redraw or a full one covers the place (a
// screenshot, a hover nearby).
//
// An effect may make an actor's paint volume larger, and a Clutter.Effect
// that is not an OffscreenEffect draws nothing of its own. Each label's text
// gets one that adds a logical pixel on every side. Labels made from now on
// get it in St.Label's constructor, the ones already on the stage when the
// extension is enabled.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

const NAME = 'kelp-text-pad';
// Logical px added on each side of the text's paint volume.
const PAD = 1;

const TextPad = GObject.registerClass(
class KelpTextPad extends Clutter.Effect {
    vfunc_modify_paint_volume(volume) {
        const o = volume.get_origin();
        volume.set_origin(new Graphene.Point3D({x: o.x - PAD, y: o.y - PAD, z: o.z}));
        volume.set_width(volume.get_width() + 2 * PAD);
        volume.set_height(volume.get_height() + 2 * PAD);
        return true;
    }
});

function pad(label) {
    const text = label.clutter_text;
    if (text && !text.get_effect(NAME))
        text.add_effect_with_name(NAME, new TextPad());
}

function forEachLabel(fn) {
    const walk = actor => {
        if (actor === global.window_group)
            return;
        if (actor instanceof St.Label)
            fn(actor);
        for (const child of actor.get_children())
            walk(child);
    };
    walk(Main.uiGroup);
}

export class TextPadding {
    enable() {
        this._injections = new InjectionManager();
        // The label being made is `this` of the replaced constructor.
        /* eslint-disable no-invalid-this */
        this._injections.overrideMethod(St.Label.prototype, '_init',
            original => function (...args) {
                original.apply(this, args);
                pad(this);
            });
        /* eslint-enable no-invalid-this */
        forEachLabel(pad);
    }

    disable() {
        this._injections?.clear();
        this._injections = null;
        forEachLabel(label => {
            const effect = label.clutter_text?.get_effect(NAME);
            if (effect)
                label.clutter_text.remove_effect(effect);
        });
    }
}
