// SPDX-License-Identifier: GPL-3.0-or-later

// Cards that blur the windows under them (theme.liveBlur).
//
// The material of lib/backdrop.js is a picture of the wallpaper. Over a
// window a card then shows wallpaper where the window is, and looks like a
// hole in the window. Here a card shows the windows under it, blurred and
// mixed towards the tint, over that material. Where no window is under a
// card, the card is the material and nothing else.
//
// One picture per monitor: the windows of that monitor, without the
// wallpaper, drawn at an eighth of their size and blurred there, across and
// then down, by a shader of 25 samples on each of two nested actors. The
// picture is see-through where there is no window. It is drawn again
// whenever a window is. The actor that holds it is hidden, and is only ever
// drawn through the clones in the cards.
//
// The width under the sidebar has three more pictures (setFineArea), at a
// quarter, a half and the whole of the size of the windows, each blurred
// half as wide as the one before. lib/edgefade.js draws all four there, so
// the blur lessens in steps towards the work area.
//
// The windows are in the picture as one Clutter.Clone each. A clone draws
// its window but not where the window is, so each clone is given the place,
// scale and opacity of its window. One clone of the whole window group
// would need none of that, but the wallpaper is in that group.
//
// A window is in a picture only while its frame lies under a layer that
// shows that picture. A clone is drawn again whenever its window is, and
// the picture and every layer that shows it with it: for a window that is
// not under the sidebar, that is 180 ms of processor time and 177 ms of
// graphics time in each second in which the window draws a frame, at 60
// frames (measured). So the first column, which starts where the sidebar's
// room ends, is in no picture, and its light does not spread into the cards
// next to it.
//
// Each card has a layer under its content with a clone of that picture,
// scaled back up and placed so that it lines up with the screen. The layer's
// shader tints it and cuts it to the card's rounded rectangle.
//
// The layers and the clones are placed again before the next frame after
// something they depend on has changed: a layer or an actor above it was
// laid out, moved or scaled (the sidebar slides over a fullscreen window by
// its translation), or a window was. Reading all of it before every frame
// takes 12 ms in each second at 60 frames with nothing moving (measured).
// While the shell slides the workspaces it is read before every frame: the
// copies it slides are moved by actors that are not watched.
//
// The material of such a card is drawn here too, by a second layer under
// the first (Film): the picture of lib/backdrop.js at the place of the
// monitor. The wallpaper slides with the workspaces (lib/wsslide.js), and
// for the time of a slide that layer shows the same picture moved as the
// wallpaper is: one copy for every workspace, and a join between two of
// them. The same layer draws the same picture before, during and after a
// slide, so a card is the same, pixel for pixel, in the last frame at rest
// and the first of a swipe. The windows of the slide are blurred over it
// as they are at rest.
//
// With the material at rest drawn by St (the pieces of ShadowBin) and only
// the sliding one drawn here, the corners of every card changed in those
// two frames, by up to 14 levels of 255: St and the shader of this file
// round an edge differently.
//
// The picture of the windows did hold the sliding wallpapers too, for that
// time. A card then showed the wallpaper blurred and tinted by this file,
// opaque, and not the material, which is blurred by lib/backdrop.js and has
// theme.opacity: every card got darker in the first frame of a swipe, from
// (31, 60, 71) to (30, 55, 64) on one wallpaper, and the card behind the
// media card, which is drawn at 59%, from (105, 75, 78) to (78, 56, 57).
//
// Three more reasons for how the picture is made:
//
//   - The tint of the blur has a strength of its own (theme.liveBlurTint)
//     and not the tint strength of the material. With theme.tintStrength at
//     1, which gives flat cards, the cards would show no blur at all.
//   - The blur is a shader of this file. The shell's own blur effect takes
//     0.9 ms of every frame in which a window moves, on a picture of
//     240 x 135 pixels (measured).
//   - theme.opacity does not apply to the blurred picture, which is opaque
//     where a window is. At 0.9 the text of a white window would show
//     through a card at a tenth of its strength, under the card's own text.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {later, onDisable} from './cleanup.js';
import {
    CornerEffect, EffectKind, HAVE_SNIPPETS, SHAPE_CODE, SHAPE_DECLARATIONS, bufferGeometry,
    effectIsNative, hookEffect, nativeShapes,
} from './corners.js';
import {nativeObject} from './native.js';

// The picture is 1/8 of the monitor at a display scale of 1, and the same
// number of pixels at any other scale.
const DIVISOR = 8;
// The sigma of the blur, as a share of the monitor's width: 24 px on a
// 1920 px monitor. The Gaussian has a sigma of SIGMA_SAMPLES samples, so the
// samples are 6 px apart there, three quarters of a pixel of the picture.
//
// A blur of 12 px leaves the lines of a text as separate bands. On a picture
// of 1/4 of the monitor, the samples of a blur of 24 px are one and a half
// pixels apart, and draw stripes as far apart as the picture's rows.
const SIGMA = 1 / 80;
const SIGMA_SAMPLES = 4;
// The sharper pictures (Glass.setFineArea): each has this many times the
// pixels across of the monitor's picture and a blur that is as many times
// narrower, so 12, 6 and 3 px on a 1920 px monitor. Their samples are three
// quarters of a pixel apart too.
const FINE = [2, 4, 8];
// The picture is this many of its pixels larger than the monitor on every
// side. A layer draws the picture enlarged, and at the picture's edge the
// enlarging mixes the outermost pixel with nothing, so without the margin
// the windows show sharp through the first 4 px at the edge of the monitor,
// as marks of text beside the sidebar's cards. The blur does not read the
// margin, so a window on the next monitor is not in it.
const PAD = 1;

export const HAVE_GLASS = HAVE_SNIPPETS;

/**
 * The sigma of the blur of a picture on a monitor of the given width, in
 * the units of that width. level: 0 for the monitor's picture, 1 and up for
 * the sharper ones, as in Glass.createLayer().
 */
export function blurSigma(level, monitorWidth) {
    return monitorWidth * SIGMA / (level > 0 ? FINE[level - 1] : 1);
}

// kelp_step: from one sample to the next, in texture coordinates.
// kelp_within: the first and the last texture coordinate of the picture
// along the blur. A sample past them takes the picture's edge, so the blur
// does not fade towards the edge of the monitor.
const BLUR_DECLARATIONS = `
uniform vec2 kelp_step;
uniform vec2 kelp_within;
`;
// 12 samples on either side reach 3 sigma: the weight is exp(-i * i / 32),
// a sigma of SIGMA_SAMPLES. The colours are premultiplied, and stay so.
const BLUR_CODE = `{
    vec4 kelp_sum = vec4(0.0);
    float kelp_total = 0.0;
    vec2 kelp_at = cogl_tex_coord_in[0].st;
    vec2 kelp_axis = kelp_step.x > 0.0 ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    float kelp_from = dot(kelp_at, kelp_axis);
    float kelp_pace = kelp_step.x + kelp_step.y;
    for (int kelp_i = -12; kelp_i <= 12; kelp_i++) {
        float kelp_w = exp(-0.03125 * float(kelp_i * kelp_i));
        float kelp_to = clamp(kelp_from + kelp_pace * float(kelp_i), kelp_within.x, kelp_within.y);
        kelp_sum += texture2D(cogl_sampler0, kelp_at + kelp_axis * (kelp_to - kelp_from)) * kelp_w;
        kelp_total += kelp_w;
    }
    cogl_color_out = kelp_sum / kelp_total * cogl_color_in.a;
}`;

let blurSnippet = null;

/** One direction of the blur, on what its actor draws. */
const BlurPass = GObject.registerClass(
class KelpBlurPass extends Clutter.OffscreenEffect {
    _init(params) {
        super._init(params);
        // Painted by the native module: the paint below is not called.
        this._native = effectIsNative(this.constructor) ? nativeShapes() : null;
        this._vertical = false;
        this._step = 0;
    }

    setVertical(vertical) {
        this._vertical = vertical;
        this._native?.emit('effect-blur', this, this._vertical, this._step);
    }

    /** step: from one sample to the next, in units of the actor. */
    setStep(step) {
        this._step = step;
        this._native?.emit('effect-blur', this, this._vertical, this._step);
    }

    vfunc_paint_target(node, paintContext) {
        const pipeline = this.get_pipeline();
        const geometry = pipeline ? bufferGeometry(this) : null;
        if (geometry) {
            // Clutter makes a new pipeline whenever the offscreen buffer is
            // resized.
            if (pipeline !== this._pipeline) {
                this._pipeline = pipeline;
                this._key = '';
                pipeline.add_snippet(blurSnippetOnce());
            }
            // The cards draw the picture many times its size. Clutter sets
            // the filter back to the nearest texel between paints.
            pipeline.set_layer_filters(0,
                Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
            const {left, top, scale, texWidth, texHeight} = geometry;
            const [width, height] = this.get_actor().get_size();
            const key = [left, top, scale, texWidth, texHeight, width, height].join(',');
            if (key !== this._key) {
                this._key = key;
                // In pixels of the buffer, the same in both directions.
                const step = this._step * scale;
                // The middles of the first and the last pixel of the monitor.
                const within = this._vertical
                    ? [((PAD - top) * scale + 0.5) / texHeight, ((height - PAD - top) * scale - 0.5) / texHeight]
                    : [((PAD - left) * scale + 0.5) / texWidth, ((width - PAD - left) * scale - 0.5) / texWidth];
                pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_step'), 2, 1,
                    this._vertical ? [0, step / texHeight] : [step / texWidth, 0]);
                pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_within'), 2, 1,
                    within);
            }
        }
        super.vfunc_paint_target(node, paintContext);
    }
});

function blurSnippetOnce() {
    blurSnippet ??= Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, BLUR_DECLARATIONS, BLUR_CODE);
    return blurSnippet;
}

hookEffect(BlurPass, EffectKind.BLUR, blurSnippetOnce, false);

// kelp_tint: the tint. kelp_look: its strength, the saturation, and 1 when
// the tint is light, 0 when it is dark. kelp_fade:
// the x, in pixels of the offscreen texture, from which nothing of the layer
// is drawn, and the x up to which all of it is. Two equal numbers draw all
// of it everywhere.
const DECLARATIONS = `${SHAPE_DECLARATIONS}
uniform vec3 kelp_tint;
uniform vec3 kelp_look;
uniform vec2 kelp_fade;
`;
// The picture is premultiplied: its alpha is how much of a window is under
// the pixel, times the paint opacity of the card. The colour is taken out of
// that, tinted, and put back, so the card's material shows where no window
// is.
//
// The saturation has the weights of gdk_pixbuf_saturate_and_pixelate(),
// which the wallpaper picture is made with.
//
// Under a light tint the lightness of the windows is taken around mid grey
// and not around the tint, as lib/backdrop.js does with the wallpaper: each
// pixel is raised by the tint's grey less one half before the mix, so a
// window shows through a light card as much as through a dark one. A
// result that would pass 0 or 1 is not cut, which would change its grey:
// its colour is brought toward the grey until it fits, as the luminosity
// blend mode of CSS and PDF does.
const CODE = `{
    float kelp_a = cogl_color_out.a;
    vec3 kelp_c = kelp_a > 0.0 ? cogl_color_out.rgb / kelp_a : vec3(0.0);
    float kelp_grey = dot(kelp_c, vec3(0.30, 0.59, 0.11));
    kelp_c = clamp(vec3(kelp_grey) + (kelp_c - vec3(kelp_grey)) * kelp_look.y, 0.0, 1.0);
    if (kelp_look.z > 0.5)
        kelp_c += vec3(dot(kelp_tint, vec3(0.30, 0.59, 0.11)) - 0.5);
    kelp_c = mix(kelp_c, kelp_tint, kelp_look.x);
    float kelp_l = clamp(dot(kelp_c, vec3(0.30, 0.59, 0.11)), 0.0, 1.0);
    float kelp_hi = max(kelp_c.r, max(kelp_c.g, kelp_c.b));
    float kelp_lo = min(kelp_c.r, min(kelp_c.g, kelp_c.b));
    if (kelp_hi > 1.0)
        kelp_c = vec3(kelp_l) + (kelp_c - vec3(kelp_l)) * (1.0 - kelp_l) / (kelp_hi - kelp_l);
    else if (kelp_lo < 0.0)
        kelp_c = vec3(kelp_l) + (kelp_c - vec3(kelp_l)) * kelp_l / (kelp_l - kelp_lo);
    cogl_color_out = vec4(kelp_c * kelp_a, kelp_a);
    if (kelp_fade.x != kelp_fade.y)
        cogl_color_out *= clamp((cogl_tex_coord_in[0].x * kelp_size.x - kelp_fade.x) / (kelp_fade.y - kelp_fade.x), 0.0, 1.0);
}
${SHAPE_CODE}`;

let snippet = null;
onDisable(() => {
    blurSnippet = snippet = null;
});

const GlassEffect = GObject.registerClass(
class KelpGlassEffect extends CornerEffect {
    _snippet() {
        snippet ??= Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, CODE);
        return snippet;
    }

    // A card is not a window.
    get _shaded() {
        return false;
    }

    /** tint: [r, g, b] from 0 to 1. */
    setLook(tint, strength, saturation) {
        const light = tint[0] * 0.30 + tint[1] * 0.59 + tint[2] * 0.11 > 0.5 ? 1 : 0;
        this._look = {tint, values: [strength, saturation, light]};
        this._lookPipeline = null;
        this._native?.emit('effect-look', this, ...tint, strength, saturation, light);
        this.queue_repaint();
    }

    /**
     * Draw less and less of the layer from x = to, and nothing from x =
     * from on, in the actor's own units. from is the larger. null: all of
     * it everywhere.
     */
    setFade(fade) {
        this._fade = fade;
        this._fadeKey = null;
        this._native?.emit('effect-fade', this, ...fade ?? [0, 0]);
        this.queue_repaint();
    }

    vfunc_paint_target(node, paintContext) {
        // Clutter makes a new pipeline whenever the offscreen buffer is
        // resized, and it has no uniforms yet. Cogl finds a uniform by its
        // name, so they can be set before the parent class adds the shader.
        const pipeline = this.get_pipeline();
        if (pipeline && this._look && pipeline !== this._lookPipeline)
            this._setLook(pipeline);
        super.vfunc_paint_target(node, paintContext);
    }

    _setUniforms(pipeline) {
        super._setUniforms(pipeline);
        const g = this._geometry;
        if (!g)
            return;
        const fade = (this._fade ?? [0, 0]).map(x => (x - g.left) * g.scale);
        const key = fade.join(',');
        if (key === this._fadeKey && pipeline === this._fadePipeline)
            return;
        this._fadeKey = key;
        this._fadePipeline = pipeline;
        pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_fade'), 2, 1, fade);
    }

    _setLook(pipeline) {
        this._lookPipeline = pipeline;
        pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_tint'), 3, 1,
            this._look.tint);
        pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_look'), 3, 1,
            this._look.values);
    }
});

hookEffect(GlassEffect, EffectKind.GLASS, () => GlassEffect.prototype._snippet());

// The size steps of a layer's offscreen buffer, in units of the layer.
const BUFFER_STEP = 64;

/**
 * Rounds the paint volume of a layer up to BUFFER_STEP, for the effect that
 * follows it. Clutter makes a new offscreen buffer, framebuffer and pipeline
 * whenever the paint volume of an effect's actor changes its size by a
 * pixel, and a card whose width or height eases made new ones in every
 * frame: 106 in one collapse of the sidebar. The shader cuts the layer to
 * its own size (see _shape), so what is drawn is the same.
 */
const ScriptBufferSteps = GObject.registerClass(
class KelpBufferSteps extends Clutter.Effect {
    vfunc_modify_paint_volume(volume) {
        const step = n => Math.ceil(n / BUFFER_STEP) * BUFFER_STEP;
        volume.set_width(Math.max(step(this.floor?.[0] ?? 0), step(volume.get_width())));
        volume.set_height(Math.max(step(this.floor?.[1] ?? 0), step(volume.get_height())));
        return true;
    }
});

/**
 * Give a native KelpBufferSteps its floor. False with a module built
 * before it had one, which a shell keeps until the next login.
 */
function stepsFloor(steps, width, height) {
    const shapes = nativeShapes();
    if (!shapes || !GObject.signal_lookup('steps-floor', shapes.constructor.$gtype))
        return false;
    shapes.emit('steps-floor', steps, width, height);
    return true;
}

/**
 * The picture as a layer shows it. A clone has the paint volume of its
 * source, here the whole picture at the size of the monitor, and a redraw is
 * asked for with that volume, whatever clips the actors above it. With that
 * volume, every time a picture changes, the whole primary monitor is drawn
 * again, and 8 px of the next one (measured). The volume given here is the
 * part inside the layer.
 */
const PictureView = GObject.registerClass(
class KelpPictureView extends Clutter.Clone {
    vfunc_get_paint_volume(volume) {
        const parent = this.get_parent();
        const k = this.scale_x;
        if (!parent || !(k > 0))
            return false;
        const [width, height] = parent.get_size();
        // The view is moved by its translation (GlassLayer.place).
        volume.set_origin(new Graphene.Point3D({
            x: -this.translation_x / k, y: -this.translation_y / k, z: 0,
        }));
        volume.set_width(width / k);
        volume.set_height(height / k);
        return true;
    }
});

/** Whether two rectangles {x1, y1, x2, y2} share more than half a pixel each way. */
function overlap(a, b) {
    return a.x1 < b.x2 - 0.5 && a.x2 > b.x1 + 0.5 && a.y1 < b.y2 - 0.5 && a.y2 > b.y1 + 0.5;
}

/**
 * Where the frame of a window is drawn on the stage, {x1, y1, x2, y2}, from
 * its actor. The actor is larger than the frame by the shadow the client
 * draws, which lib/corners.js cuts off. Also from a copy of a window's
 * actor, as the shell slides them between workspaces: where the copy is
 * drawn. null for an actor that is neither.
 */
function drawnFrame(actor) {
    const win = actor.meta_window ?? actor.source?.meta_window;
    if (!win)
        return null;
    const frame = win.get_frame_rect();
    const buffer = win.get_buffer_rect();
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    if (!Number.isFinite(x) || !Number.isFinite(y) || !(buffer.width > 0) || !(buffer.height > 0))
        return null;
    const kx = width / buffer.width;
    const ky = height / buffer.height;
    const x1 = x + (frame.x - buffer.x) * kx;
    const y1 = y + (frame.y - buffer.y) * ky;
    return {x1, y1, x2: x1 + frame.width * kx, y2: y1 + frame.height * ky};
}

/**
 * Clones of actors that are drawn where their sources are on the stage. The
 * actor of this object has the coordinates of the stage.
 */
class Mirrors {
    /**
     * nested: the sources are not children of an actor that has the
     * coordinates of the stage, so the transforms of their parents count
     * too. The window actors are such children: their parent is the window
     * group, which is not moved or scaled.
     */
    constructor(nested = false) {
        this._nested = nested;
        this.actor = new Clutter.Actor({reactive: false});
        this._clones = [];   // {source, clone, matrix, opacity, size}
    }

    /** sources: the actors to show, the lowest first. */
    set(sources) {
        const have = new Map(this._clones.map(c => [c.source, c]));
        this._clones = sources.map(source => {
            const kept = have.get(source);
            if (kept) {
                have.delete(source);
                return kept;
            }
            const clone = new Clutter.Clone({source, reactive: false, visible: false});
            this.actor.add_child(clone);
            const entry = {source, clone, matrix: null, opacity: -1, size: '', destroyId: 0};
            // Nothing is read of a source after it was destroyed: the
            // copies of a slide go one by one, a window that closes
            // during it first.
            entry.destroyId = source.connect('destroy', () => {
                entry.destroyId = 0;
                this._clones = this._clones.filter(c => c !== entry);
                clone.destroy();
            });
            return entry;
        });
        for (const gone of have.values()) {
            if (gone.destroyId)
                gone.source.disconnect(gone.destroyId);
            gone.clone.destroy();
        }
        // Clutter takes a child out and puts it back at every call, and
        // lays the picture out again: only the clones out of their place.
        this._clones.forEach(({clone}, i) => {
            if (this.actor.get_child_at_index(i) !== clone)
                this.actor.set_child_at_index(clone, i);
        });
    }

    /**
     * Put every clone where its source is now. under: the places on the
     * stage where the picture is shown, [{x1, y1, x2, y2}], and frameOf
     * gives the frame of a window's actor there. A window whose frame is
     * under none of them is left out. Without the two, every source is in.
     * readings: a Map that keeps what was read of each source in this
     * frame, shared by the pictures, which hold clones of the same windows.
     */
    sync(under = null, frameOf = null, readings = new Map()) {
        let changed = false;
        for (const c of this._clones) {
            const {source, clone} = c;
            const read = this._read(source, readings);
            let shown = read.visible;
            if (shown && under && frameOf) {
                const frame = frameOf(source);
                shown = !frame || under.some(place => overlap(frame, place));
            }
            if (!shown) {
                if (clone.visible) {
                    clone.hide();
                    changed = true;
                }
                continue;
            }
            if (!clone.visible) {
                clone.show();
                changed = true;
            }
            // A clone draws its source into its own size.
            const {width, height, matrix, opacity} = read;
            const size = `${width}x${height}`;
            if (size !== c.size) {
                c.size = size;
                clone.set_size(width, height);
            }
            if (!c.matrix || !matrix.equal(c.matrix)) {
                c.matrix = matrix;
                clone.set_transform(matrix);
            }
            if (opacity !== c.opacity) {
                c.opacity = opacity;
                clone.opacity = opacity;
            }
        }
        return changed;
    }

    /** What a clone of source takes from it, read once in a frame. */
    _read(source, readings) {
        const key = this._nested ? 'nested' : 'own';
        let read = readings.get(source)?.[key];
        if (read)
            return read;
        // This runs before the stage lays its actors out for the
        // frame. A window whose client has just drawn a new size has
        // its new place, and the scale and translation the tile gave
        // it for that, but still the box of the old one. Reading the
        // box makes the stage lay out now if this actor waits for it.
        //
        // With the clone placed from the old box and the new scale, a
        // window that leaves the full width (maximize-column, or
        // cycle-width from 2/3) would be drawn across the whole width
        // under the sidebar for one frame.
        source.get_allocation_box();
        const [width, height] = source.get_size();
        // From the source's own coordinates to those of the stage: its
        // place, scale and translation, and those of its parents.
        let matrix = source.get_transform();
        if (this._nested) {
            const stage = source.get_stage();
            for (let p = source.get_parent(); p && p !== stage; p = p.get_parent()) {
                const above = p.get_transform();
                if (!above.is_identity())
                    matrix = matrix.multiply(above);
            }
        }
        read = {visible: source.visible, width, height, matrix, opacity: source.opacity};
        const both = readings.get(source) ?? {};
        both[key] = read;
        readings.set(source, both);
        return read;
    }
}

/** The blurred picture of the windows in one part of a monitor. */
class Picture {
    /**
     * area: the part of the stage it shows, {x, y, width, height}, inside
     * one monitor. scale: the display scale of that monitor. divisor: the
     * picture is 1/divisor of the area at a display scale of 1. sigma: of
     * the blur, in stage pixels.
     */
    constructor(area, scale, divisor, sigma) {
        this.area = {x: area.x, y: area.y, width: area.width, height: area.height};
        // Stage units per unit of the picture.
        this.divisor = divisor * Math.max(1, scale);
        this.pad = PAD;
        this.width = Math.ceil(area.width / this.divisor) + 2 * PAD;
        this.height = Math.ceil(area.height / this.divisor) + 2 * PAD;
        const size = {width: this.width, height: this.height, reactive: false};
        // On its monitor, so that its buffers have that monitor's scale.
        this.actor = new Clutter.Actor({...size, x: area.x, y: area.y, visible: false});
        this._inner = new Clutter.Actor({...size, clip_to_allocation: true});
        for (const [actor, vertical] of [[this._inner, false], [this.actor, true]]) {
            const pass = new BlurPass();
            pass.setVertical(vertical);
            pass.setStep(sigma / SIGMA_SAMPLES / this.divisor);
            actor.add_effect(pass);
        }
        this.actor.add_child(this._inner);
        // The windows, and over them what the shell shows in their place
        // while the workspaces slide.
        this.windows = new Mirrors();
        this.sliding = new Mirrors(true);
        for (const mirrors of [this.windows, this.sliding]) {
            mirrors.actor.set_pivot_point(0, 0);
            mirrors.actor.set_scale(1 / this.divisor, 1 / this.divisor);
            mirrors.actor.set_position(
                PAD - this.area.x / this.divisor, PAD - this.area.y / this.divisor);
            this._inner.add_child(mirrors.actor);
        }
        this.sliding.actor.hide();
        // Where the layers that show this picture are on the stage.
        this.under = [];
        Main.uiGroup.add_child(this.actor);
    }

    /**
     * The shell slides the workspaces of this monitor. copies: the copies
     * of the windows it slides, the lowest first, null when it is over.
     */
    setSliding(copies) {
        this.sliding.set(copies ?? []);
        this.sliding.actor.visible = copies !== null;
        // An actor of a hidden picture loses its box as it is hidden, and
        // Clutter before GNOME 50 then reads that box and complains, unless
        // a new one is due.
        if (copies)
            this.windows.actor.queue_relayout();
        this.windows.actor.visible = copies === null;
        this._redraw();
    }

    /**
     * frameOf: see Mirrors.sync(). A copy is in the picture while its
     * frame is under a layer, as a window is: the copy of a window in the
     * first column, next to the cards, would spread its light into them
     * from the first frame of a slide.
     */
    sync(frameOf, readings) {
        let changed = false;
        if (this.windows.actor.visible)
            changed = this.windows.sync(this.under, frameOf, readings);
        if (this.sliding.actor.visible)
            changed = this.sliding.sync(this.under, frameOf, readings) || changed;
        if (changed)
            this._redraw();
    }

    /**
     * Draw the picture again. The actor is hidden and only drawn through
     * the clones in the layers, and a window that left the picture, or the
     * end of a slide, sometimes left the last blurred picture on the
     * screen: a band of the wallpaper of the slide under the sidebar,
     * until a window moved there.
     */
    _redraw() {
        this._inner.queue_redraw();
        this.actor.queue_redraw();
    }

    destroy() {
        // The handlers on the sources go with the clones.
        this.windows.set([]);
        this.sliding.set([]);
        this.actor.destroy();
        this.actor = null;
    }
}

/**
 * The copies of the windows in the groups of a slide, the lowest first. A
 * group of the shell (WorkspaceGroup) keeps a record for each window, with
 * the copy it slides. An actor that is no such group is taken whole: what
 * lib/edgefade.js gives for the overview.
 */
function copiesIn(groups) {
    return groups.flatMap(group => {
        if (!Array.isArray(group._windowRecords))
            return [group];
        const copies = new Set(group._windowRecords.map(record => record.clone));
        return group.get_children().filter(child => copies.has(child));
    });
}

/**
 * The x of the middle of what is drawn of a box on the stage, which goes
 * from x to x + width. An actor above it can cut it: the sidebar's box is
 * cut at the left edge of its monitor while it slides off that edge
 * (SidebarBox in lib/sidebar.js). The middle of the whole box is then on
 * the monitor next to it.
 */
function shownMiddle(actor, x, width) {
    let x1 = x, x2 = x + width;
    for (let a = actor; a && a !== global.stage; a = a.get_parent()) {
        if (!a.has_clip)
            continue;
        const [from, , across] = a.get_clip();
        const [ax] = a.get_transformed_position();
        const [aw] = a.get_transformed_size();
        const scale = a.width > 0 ? aw / a.width : 1;
        x1 = Math.max(x1, ax + from * scale);
        x2 = Math.min(x2, ax + (from + across) * scale);
    }
    return x2 > x1 ? (x1 + x2) / 2 : x + width / 2;
}

/**
 * Stage position of an actor from allocations only. Scale and translation
 * are left out, so the result is where the actor rests, also while it is in
 * the middle of an open or close animation.
 */
export function restingPosition(actor) {
    let x = 0, y = 0;
    for (let a = actor; a && a !== global.stage; a = a.get_parent()) {
        const box = a.get_allocation_box();
        x += box.x1;
        y += box.y1;
    }
    return [x, y];
}

/**
 * The join between the material of two workspaces, as a texture: `rows`
 * lines of pixels across the picture (vertical: the workspaces are one
 * under the other) or `rows` columns. The picture past its end, mirrored
 * there, goes over into the picture before its start, mirrored too, as the
 * join of the wallpapers does (seam in lib/wsslide.js).
 *
 * pixels: the picture, RGBA, `stride` bytes to a line.
 */
function joinContent(pixels, width, height, stride, rows, vertical) {
    const w = vertical ? width : rows;
    const h = vertical ? rows : height;
    const data = new Uint8Array(w * h * 4);
    const length = vertical ? height : width;
    for (let j = 0; j < rows; j++) {
        const t = (j + 0.5) / rows;
        const share = t * t * (3 - 2 * t);
        // The line this far past the end, and the one as far before the
        // start as the join still has to go.
        const before = Math.max(0, length - 1 - j);
        const after = Math.min(length - 1, rows - 1 - j);
        const across = vertical ? width : height;
        for (let i = 0; i < across; i++) {
            const a = vertical ? before * stride + i * 4 : i * stride + before * 4;
            const b = vertical ? after * stride + i * 4 : i * stride + after * 4;
            const to = vertical ? (j * w + i) * 4 : (i * w + j) * 4;
            for (let c = 0; c < 4; c++)
                data[to + c] = Math.round(pixels[a + c] * (1 - share) + pixels[b + c] * share);
        }
    }
    const content = St.ImageContent.new_with_preferred_size(w, h);
    content.set_bytes(global.stage.context.get_backend().get_cogl_context(),
        new GLib.Bytes(data), Cogl.PixelFormat.RGBA_8888, w, h, w * 4);
    return content;
}

/**
 * The material of the cards of one monitor: the picture of lib/backdrop.js
 * at the place of the monitor. A card shows it as it shows a Picture: the
 * actor is hidden and drawn through the clones in the layers.
 *
 * While the shell slides the workspaces of the monitor it is the picture
 * once for every workspace, at the places of the wallpapers that slide,
 * with a join between two of them and the picture mirrored before the
 * first and after the last (a swipe past an end goes on by a rubber band).
 */
class Film {
    /**
     * monitor: {x, y, width, height}. material: of that monitor, see
     * Glass.setMaterial(). slide: {container, places, vertical}, the actor
     * the shell moves, the places of the workspaces in it as [{x, y}] in
     * their order, and whether they are one under the other. null for the
     * picture at rest.
     */
    constructor(monitor, material, slide = null) {
        const {x, y, width, height} = monitor;
        this.area = {x, y, width, height};
        // What a GlassLayer reads of a picture: the whole size, no margin.
        this.width = width;
        this.height = height;
        this.divisor = 1;
        this.pad = 0;
        this.actor = new Clutter.Actor({
            x, y, width, height, reactive: false, visible: false, clip_to_allocation: true,
        });
        this._strip = new Clutter.Actor({reactive: false});
        this.actor.add_child(this._strip);
        this._container = slide?.container ?? null;
        const {places, vertical} = slide ?? {places: [{x: 0, y: 0}], vertical: true};
        const length = vertical ? height : width;
        const piece = (content, at, size, flip = false) => {
            const actor = new Clutter.Actor({
                reactive: false, content,
                x: at.x, y: at.y,
                width: vertical ? width : size, height: vertical ? size : height,
            });
            if (flip) {
                actor.set_pivot_point(0.5, 0.5);
                actor.set_scale(vertical ? 1 : -1, vertical ? -1 : 1);
            }
            this._strip.add_child(actor);
        };
        const along = (place, by) => vertical
            ? {x: place.x, y: place.y + by} : {x: place.x + by, y: place.y};
        places.forEach((place, i) => {
            piece(material.content, place, length);
            const next = places[i + 1];
            const gap = next
                ? Math.round((vertical ? next.y - place.y : next.x - place.x) - length) : 0;
            if (gap > 0)
                piece(material.join(gap, length, vertical), along(place, length), gap);
        });
        if (slide) {
            piece(material.content, along(places[0], -length), length, true);
            piece(material.content, along(places.at(-1), length), length, true);
        }
        Main.uiGroup.add_child(this.actor);
        this.follow();
    }

    /** Put the pictures where the wallpapers of the slide are now. */
    follow() {
        const c = this._container;
        if (!c)
            return;
        const x = c.x + c.translation_x;
        const y = c.y + c.translation_y;
        if (x === this._x && y === this._y)
            return;
        this._x = x;
        this._y = y;
        this._strip.set_position(x, y);
    }

    destroy() {
        this.actor.destroy();
        this.actor = null;
    }
}

/**
 * What a card draws under its content. It belongs to a ShadowBin, which
 * gives it the card's box.
 */
export const GlassLayer = GObject.registerClass(
class KelpGlassLayer extends Clutter.Actor {
    _init() {
        super._init({reactive: false, clip_to_allocation: true, visible: false});
        this._effect = new GlassEffect();
        this._steps = nativeObject('KelpBufferSteps') ?? new ScriptBufferSteps();
        this.add_effect(this._steps);
        this.add_effect(this._effect);
        this._picture = null;
        this._view = null;
        this._radius = 0;
        this._at = '';
        // Which picture it shows: 0 for the one of its monitor, 1 and up
        // for the sharper ones of Glass.setFineArea(), the sharpest last.
        this.level = 0;
    }

    setLook(tint, strength, saturation) {
        this._effect.setLook(tint, strength, saturation);
    }

    /**
     * Keep the offscreen buffer at least width by height, in the layer's
     * own units, 0 for none. A card whose width eases across the steps of
     * BUFFER_STEP got a new buffer, framebuffer and pipeline at each: 19
     * in one expansion of the sidebar, 6 of them in one frame.
     */
    setBufferFloor(width, height) {
        if (this._steps instanceof ScriptBufferSteps)
            this._steps.floor = [width, height];
        else if (!stepsFloor(this._steps, width, height))
            return;
        // The paint volume is kept until the layout changes.
        this.queue_relayout();
    }

    /**
     * Draw nothing of the layer from x = from on, and all of it up to x =
     * to, which is the smaller, in the layer's own units.
     */
    setFade(from, to) {
        this._effect.setFade([from, to]);
    }

    /** radius: of the card's corners, in stage pixels. */
    setRadius(radius) {
        if (radius === this._radius)
            return;
        this._radius = radius;
        this._shape();
    }

    _shape() {
        const [width, height] = this.get_size();
        this._effect.setShape([0, 0, width, height], this._radius);
    }

    vfunc_allocate(box) {
        super.vfunc_allocate(box);
        this._shape();
    }

    /**
     * Show a picture (null for none) so that it lines up with the screen.
     * x, y: the layer's place on the stage. scale: its scale there.
     */
    place(picture, x, y, scale = 1) {
        if (picture !== this._picture) {
            this._view?.destroy();
            this._view = null;
            this._picture = picture;
            this._at = '';
            if (picture) {
                this._view = new PictureView({
                    source: picture.actor,
                    width: picture.width, height: picture.height, reactive: false,
                });
                this._view.set_pivot_point(0, 0);
                this._view.set_scale(picture.divisor, picture.divisor);
                this.add_child(this._view);
            }
        }
        if (!picture)
            return;
        const at = `${x},${y},${scale}`;
        if (at === this._at)
            return;
        this._at = at;
        // In the layer's own units, which are the stage's divided by scale.
        // A translation and not a position: a new position queues a new
        // layout of the stage, a translation only a redraw. The view
        // follows the picture in every frame of a workspace slide.
        const margin = picture.pad * picture.divisor;
        this._view.set_scale(picture.divisor / scale, picture.divisor / scale);
        this._view.set_translation(
            (picture.area.x - margin - x) / scale, (picture.area.y - margin - y) / scale, 0);
    }
});

// What moves an actor on the stage without laying out the actors in it.
const MOVES = ['notify::allocation', 'notify::translation-x', 'notify::translation-y',
    'notify::scale-x', 'notify::scale-y'];
// The same for a window's actor, and what else its clone copies.
const WINDOW_MOVES = [...MOVES, 'notify::pivot-point', 'notify::visible', 'notify::opacity'];

// The file in the runtime directory that has the state logged, see _dump().
const DUMP_FILE = 'kelpshell-glass-dump';

export class Glass {
    constructor() {
        this._layers = new Set();
        this._pictures = [];
        // The same for the layers of popups, menus and dialogs: a window
        // under one of those is in its picture, and its light, spread by
        // the blur, would darken the cards of the sidebar beside it.
        this._floats = [];
        this._fine = [];       // the pictures of _fineArea, the least sharp first
        this._fineArea = null;
        this._look = null;
        this._laterId = 0;
        this._followId = 0;
        this._wanted = false;
        this._stale = true;    // the list of windows has changed
        this._layersDirty = true;    // a layer may have moved on the stage
        this._windowsDirty = true;   // a window may have moved, or a layer has
        this._used = new Set();      // the pictures a mapped layer shows
        this._slides = 0;            // workspace slides of the shell that are running
        this._sliding = new Set();   // those slides: {monitor, groups, film}, see setSliding
        this._filmLayers = new Set();   // the layers that show a Film: the material of a card
        this._restFilms = [];        // the Film of each monitor that has a picture, at rest
        this._materials = [];        // see setMaterial
        this._textures = new Map();  // file of a material picture -> its texture
        this._watched = new Map();   // actor -> ids of the handlers on it
        // Called after the layers were placed again: something above a
        // card has moved it on the stage.
        this.onPlaced = null;
        this._onLayerMoved = () => this.moved();
        this._onWindowMoved = () => {
            this._windowsDirty = true;
            this._schedule();
        };
    }

    /** Whether the cards show the pictures. The caller draws its own material if not. */
    get _all() {
        return [...this._pictures, ...this._floats, ...this._fine];
    }

    get active() {
        return this._wanted && this._pictures.length > 0;
    }

    enable() {
        Main.layoutManager.connectObject(
            'monitors-changed', () => this._rebuild(), this);
        const stale = () => {
            this._stale = true;
            this._schedule();
        };
        // A window was opened, closed or raised.
        global.display.connectObject('restacked', stale, this);
        global.window_manager.connectObject('map', stale, 'destroy', stale, this);
        // dev/glass-dump.sh: a file made here has the state logged, without
        // the reload that would rebuild it (lib/ is reloaded by dev/reload.sh).
        try {
            const file = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_runtime_dir(), DUMP_FILE]));
            this._dumpMonitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
            this._dumpMonitor.connectObject('changed', (_m, _f, _o, event) => {
                if (event === Gio.FileMonitorEvent.CREATED)
                    this._dump();
            }, this);
        } catch (e) {
            console.warn(`kelpshell: glass dump: ${e.message}`);
        }
    }

    /** Log what each picture shows and where its layers are. */
    _dump() {
        const name = actor => actor.meta_window?.get_wm_class() ?? actor.constructor.name;
        console.log(`kelpshell glass: active ${this.active} slides ${this._slides} stale ${this._stale} ` +
            `layersDirty ${this._layersDirty} windowsDirty ${this._windowsDirty} used ${this._used.size}`);
        for (const {group} of this._sliding) {
            console.log(`kelpshell glass: slide group ${group.constructor.name} visible ${group.visible} mapped ${group.mapped} ` +
                `parent ${group.get_parent()?.constructor.name} switchData ${!!Main.wm._workspaceAnimation?._switchData}`);
        }
        for (const picture of this._all) {
            const shown = mirrors => [...mirrors._clones]
                .filter(c => c.clone.visible)
                .map(c => `${name(c.source)}(src vis ${c.source.visible} ws ${c.source.meta_window?.get_workspace()?.index()})`);
            console.log(`kelpshell glass: picture ${picture.area.x},${picture.area.y} ${picture.area.width}x${picture.area.height} ` +
                `used ${this._used.has(picture)} windows shown [${shown(picture.windows).join(', ')}] ` +
                `sliding ${picture.sliding.actor.visible} [${shown(picture.sliding).join(', ')}] ` +
                `under ${picture.under.map(u => `${Math.round(u.x1)},${Math.round(u.y1)}..${Math.round(u.x2)},${Math.round(u.y2)}`).join(' ')}`);
        }
        for (const actor of global.get_window_actors()) {
            if (!actor.visible)
                continue;
            const frame = drawnFrame(actor);
            console.log(`kelpshell glass: window ${name(actor)} frame ${frame ? `${Math.round(frame.x1)},${Math.round(frame.y1)}..${Math.round(frame.x2)},${Math.round(frame.y2)}` : 'none'}`);
        }
    }

    disable() {
        this._dumpMonitor?.disconnectObject(this);
        this._dumpMonitor?.cancel();
        this._dumpMonitor = null;
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        global.window_manager.disconnectObject(this);
        if (this._laterId)
            global.compositor.get_laters().remove(this._laterId);
        this._laterId = 0;
        this._slides = 0;
        for (const slide of this._sliding)
            slide.film?.destroy();
        this._sliding.clear();
        this.setActive(false);
        this._textures.clear();
        this._follow();
        for (const [actor, ids] of this._watched) {
            for (const id of ids)
                actor.disconnect(id);
        }
        this._watched.clear();
        this._layers.clear();
    }

    /**
     * Keep the buffers of the layers inside within at least width wide, 0
     * for none: for cards whose width eases (GlassLayer.setBufferFloor).
     * Each is kept as high as the layer has been in any of these: a card
     * has another height in the other form of the sidebar, and takes it in
     * one frame of the motion.
     */
    holdBuffers(within, width) {
        for (const layer of [...this._layers, ...this._filmLayers]) {
            if (!within.contains(layer))
                continue;
            layer.tallest = Math.max(layer.tallest ?? 0, layer.height);
            layer.setBufferFloor(width, width > 0 ? layer.tallest : 0);
        }
    }

    /**
     * A layer for a card. It shows nothing until the glass is active.
     * look: [tint as [r, g, b], strength, saturation] for a layer that
     * keeps a look of its own, whatever setLook() gives the cards. level:
     * 0 for the picture of the layer's monitor, 1 to FINE.length for a
     * sharper one of the area given to setFineArea(). apart: the layer
     * is on a popup, a menu or a dialog, and shows pictures apart from
     * those of the cards.
     */
    createLayer(look = null, level = 0, apart = false) {
        const layer = new GlassLayer();
        layer.level = level;
        layer.apart = apart;
        layer.ownLook = look !== null;
        this._layers.add(layer);
        layer.connect('destroy', () => this._layers.delete(layer));
        layer.connect('notify::allocation', this._onLayerMoved);
        layer.connect('notify::mapped', () => {
            if (layer.mapped)
                this._watchAbove(layer);
            this.moved();
        });
        if (look ?? this._look)
            layer.setLook(...look ?? this._look);
        layer.visible = this.active;
        return layer;
    }

    /**
     * A layer for the same card, under the one of createLayer(): it shows
     * the material of the card (Film). It is hidden while there is none
     * to show: the glass is not active, or the monitor has no picture.
     * Its 'notify::visible' tells the card when to draw the material
     * itself.
     */
    createFilmLayer() {
        // No tint and the colours as they are: the picture is the material.
        const layer = new GlassLayer();
        layer.setLook([0, 0, 0], 0, 1);
        this._filmLayers.add(layer);
        layer.connect('destroy', () => this._filmLayers.delete(layer));
        return layer;
    }

    /**
     * The material of the cards: [{x, y, width, height, path}], one for
     * each monitor, path the picture of lib/backdrop.js or null for a
     * monitor whose cards have a flat colour.
     */
    setMaterial(images) {
        this._materials = images.map(image => ({...image}));
        const paths = new Set(images.map(image => image.path).filter(path => path));
        for (const path of [...this._textures.keys()]) {
            if (!paths.has(path))
                this._textures.delete(path);
        }
        this._buildRestFilms();
    }

    /** One Film at rest for each monitor that has a picture, while the glass is wanted. */
    _buildRestFilms() {
        for (const layer of this._filmLayers)
            layer.place(null);
        for (const film of this._restFilms)
            film.destroy();
        this._restFilms = [];
        if (this._wanted) {
            for (const image of this._materials) {
                const texture = image.path ? this._texture(image.path) : null;
                if (!texture)
                    continue;
                try {
                    this._restFilms.push(new Film(image, texture));
                } catch (e) {
                    console.warn(`kelpshell: live blur: ${e.message}`);
                }
            }
        }
        this._placeFilms();
    }

    /** The picture in a file as {content, join()}, null for one that cannot be read. */
    _texture(path) {
        if (this._textures.has(path))
            return this._textures.get(path);
        let texture = null;
        try {
            let pixbuf = GdkPixbuf.Pixbuf.new_from_file(path);
            if (!pixbuf.get_has_alpha())
                pixbuf = pixbuf.add_alpha(false, 0, 0, 0);
            const width = pixbuf.get_width();
            const height = pixbuf.get_height();
            const stride = pixbuf.get_rowstride();
            const pixels = pixbuf.get_pixels();
            const content = St.ImageContent.new_with_preferred_size(width, height);
            content.set_bytes(global.stage.context.get_backend().get_cogl_context(),
                new GLib.Bytes(pixels), Cogl.PixelFormat.RGBA_8888, width, height, stride);
            const joins = new Map();
            texture = {
                content,
                // gap: of the join, in the units of length, the length
                // of the monitor along the slide.
                join(gap, length, vertical) {
                    const pixelsAlong = vertical ? height : width;
                    const rows = Math.max(1, Math.min(pixelsAlong, Math.round(gap * pixelsAlong / length)));
                    const key = `${rows},${vertical}`;
                    if (!joins.has(key))
                        joins.set(key, joinContent(pixels, width, height, stride, rows, vertical));
                    return joins.get(key);
                },
            };
        } catch (e) {
            console.warn(`kelpshell: live blur: material ${path}: ${e.message}`);
        }
        this._textures.set(path, texture);
        return texture;
    }

    /** tint: 0xrrggbb. */
    setLook(tint, strength, saturation) {
        this._look = [
            [(tint >> 16) / 255, ((tint >> 8) & 255) / 255, (tint & 255) / 255],
            strength, saturation,
        ];
        for (const layer of this._layers) {
            if (!layer.ownLook)
                layer.setLook(...this._look);
        }
    }

    setActive(active) {
        active = active && HAVE_GLASS;
        if (active === this._wanted)
            return;
        this._wanted = active;
        this._rebuild();
    }

    /**
     * Keep sharper pictures of one part of a monitor, for the layers with
     * a level over 0. area: {x, y, width, height} on the stage, null for
     * none. A picture of the whole monitor at these sizes would cost 4, 16
     * and 64 times the blur of the monitor's own picture.
     */
    setFineArea(area) {
        const key = JSON.stringify(area);
        if (key === this._fineKey)
            return;
        this._fineKey = key;
        this._fineArea = area;
        this._buildFine();
        this._applySliding();
        this._layersDirty = true;
        this._place();
    }

    _buildFine() {
        for (const layer of this._layers) {
            if (layer.level > 0)
                layer.place(null);
        }
        for (const picture of this._fine)
            picture.destroy();
        this._fine = [];
        const area = this._fineArea;
        if (!this._wanted || !area)
            return;
        const cx = area.x + area.width / 2, cy = area.y + area.height / 2;
        const monitor = Main.layoutManager.monitors.find(m =>
            cx >= m.x && cx < m.x + m.width && cy >= m.y && cy < m.y + m.height);
        if (!monitor)
            return;
        const scale = global.display.get_monitor_scale(monitor.index);
        const sigma = monitor.width * SIGMA;
        try {
            this._fine = FINE.map(times => {
                // As far past the area as the blur reads from there.
                const reach = Math.ceil(3 * sigma / times);
                const width = Math.min(area.width + reach, monitor.x + monitor.width - area.x);
                return new Picture({...area, width}, scale, DIVISOR / times, sigma / times);
            });
        } catch (e) {
            console.warn(`kelpshell: live blur: ${e.message}`);
            this._fine = [];
        }
        this._stale = true;
    }

    /**
     * A layer may have moved on the stage: a card has been laid out, or an
     * actor above a layer was moved. The layers are placed before the next
     * frame.
     */
    moved() {
        this._layersDirty = true;
        this._schedule();
    }

    _schedule() {
        if (!this.active || this._laterId)
            return;
        this._laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            this._place();
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Call fn when one of the signals says that actor has moved. */
    _watch(actor, signals, fn) {
        if (this._watched.has(actor))
            return;
        const ids = signals.map(signal => actor.connect(signal, fn));
        ids.push(actor.connect('destroy', () => this._watched.delete(actor)));
        this._watched.set(actor, ids);
    }

    /** Every actor above a layer moves the layer when it moves. */
    _watchAbove(layer) {
        const stage = layer.get_stage();
        for (let a = layer.get_parent(); a && a !== stage; a = a.get_parent())
            this._watch(a, MOVES, this._onLayerMoved);
    }

    /**
     * The shell is sliding the workspaces of a monitor. group: the actor it
     * does that in, which ends the slide when it is destroyed. groups: the
     * actors in it that hold the copies of the windows. wallpapers: where
     * the wallpapers of the slide are, see Film, null when none slides.
     */
    setSliding(group, monitor, groups, wallpapers = null) {
        const slide = {monitor, groups, group, film: null};
        slide.end = () => {
            if (!this._sliding.delete(slide))
                return;
            // The cards have their own material again in the frame in
            // which the shell's group is gone.
            slide.film?.destroy();
            slide.film = null;
            this._placeFilms();
            this._applySliding();
            this._slides = Math.max(0, this._slides - 1);
            this._follow();
            this._onWindowMoved();
        };
        if (wallpapers && this.active) {
            try {
                const image = this._materials.find(m => m.path && m.x === monitor.x &&
                    m.y === monitor.y && m.width === monitor.width && m.height === monitor.height);
                const texture = image ? this._texture(image.path) : null;
                if (texture && wallpapers.places.length > 0)
                    slide.film = new Film(monitor, texture, wallpapers);
            } catch (e) {
                console.warn(`kelpshell: live blur: ${e.message}`);
            }
        }
        this._sliding.add(slide);
        this._layersDirty = true;
        this._applySliding();
        this._slides++;
        this._follow();
        group.connect('destroy', slide.end);
        // A slide that is still in the set a moment after its group left
        // the stage is ended then.
        group.connect('notify::mapped', () => {
            if (!group.mapped)
                later(500, () => this._pruneSlides());
        });
    }

    /**
     * Show every picture the copies the shell slides on its monitor, or
     * its windows when no slide runs there. Also for pictures that are
     * made while a slide runs: the sharper ones (setFineArea) are made
     * when the monitor leaves fullscreen, which a switch away from a
     * workspace with a fullscreen window does at its start or its end.
     *
     * A picture made during a slide must not show the windows. The window
     * actors of both workspaces are visible under the shell's group until
     * the slide is over, so the width under the sidebar would show the
     * fullscreen window, blurred and still, over the workspaces that
     * slide.
     */
    _applySliding() {
        for (const picture of this._all) {
            if (!picture.actor)
                continue;
            const {x, y} = picture.area;
            const slide = [...this._sliding].find(({monitor: m}) =>
                x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height);
            picture.setSliding(slide ? copiesIn(slide.groups) : null);
        }
    }

    /**
     * End the slides whose group is no longer on the stage: one whose
     * destroy did not come kept the pictures on its copies.
     */
    _pruneSlides() {
        for (const slide of [...this._sliding]) {
            if (slide.group.mapped)
                continue;
            console.warn('kelpshell: live blur: a workspace slide left the stage without its end');
            slide.end();
        }
    }

    /** Before every frame while the shell slides the workspaces, and not otherwise. */
    _follow() {
        const on = this._slides > 0 && this.active;
        if (on && !this._followId) {
            this._followId = global.stage.connect('before-update', () => this._place());
        } else if (!on && this._followId) {
            global.stage.disconnect(this._followId);
            this._followId = 0;
        }
    }

    _rebuild() {
        for (const layer of this._layers)
            layer.place(null);
        for (const picture of [...this._pictures, ...this._floats])
            picture.destroy();
        this._pictures = [];
        this._floats = [];
        if (this._wanted) {
            try {
                const make = () => Main.layoutManager.monitors.map(m => new Picture(
                    m, global.display.get_monitor_scale(m.index), DIVISOR, m.width * SIGMA));
                this._pictures = make();
                this._floats = make();
            } catch (e) {
                console.warn(`kelpshell: live blur: ${e.message}`);
                for (const picture of [...this._pictures, ...this._floats])
                    picture.destroy();
                this._pictures = [];
                this._floats = [];
            }
        }
        this._buildRestFilms();
        this._buildFine();
        this._applySliding();
        this._stale = true;
        this._layersDirty = true;
        this._used = new Set();
        for (const layer of this._layers) {
            layer.visible = this.active;
            if (layer.mapped)
                this._watchAbove(layer);
        }
        this._follow();
        this._place();
    }

    _pictureAt(pictures, x, y) {
        return pictures.find(p => {
            const m = p.area;
            return x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height;
        }) ?? null;
    }

    /** Give every mapped layer its picture, lined up with the screen. */
    _placeLayers() {
        const used = new Set();
        for (const picture of this._all)
            picture.under = [];
        for (const layer of this._layers) {
            if (!layer.mapped)
                continue;
            // The box the stage gives the layer in this frame: reading it
            // makes the stage lay out now if the layer waits for it, as
            // for a window in Mirrors.sync(). A layer that waits answers
            // get_size() with its natural size. With that size, a card
            // whose content changes with the windows (the minimap, when a
            // column changes its width) would be taken to be 224 px wide
            // for one frame, not 164, so the first column would count as
            // under it and its light would show at the edge of the cards
            // in that frame.
            //
            // The size on the stage, with the scale of the layer and its
            // parents: the card behind the media card is drawn at 0.92, and
            // with the size of its box it reached 7 px further right than it
            // is drawn, over a window with focus 6 px right of the cards.
            // That window was then in the picture, and its light darkened
            // the right edge of every card.
            layer.get_allocation_box();
            const [x, y] = layer.get_transformed_position();
            const [width, height] = layer.get_transformed_size();
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height))
                continue;
            // The picture of the monitor on which the layer is drawn. A
            // card that slides off the left edge of its monitor has its
            // middle on the monitor next to it for half of the way, and
            // showed the windows of that one.
            const pictures = layer.apart ? this._floats : this._pictures;
            const picture = layer.level > 0
                ? this._fine[layer.level - 1]
                : this._pictureAt(pictures, shownMiddle(layer, x, width), y + height / 2) ?? pictures[0];
            // The scale on the stage: the card behind the media card is
            // drawn at 0.92 of its box.
            const boxWidth = layer.get_allocation_box().get_width();
            const scale = boxWidth > 0 ? width / boxWidth : 1;
            layer.place(picture ?? null, Math.round(x), Math.round(y), scale);
            if (picture) {
                used.add(picture);
                picture.under.push({x1: x, y1: y, x2: x + width, y2: y + height});
            }
        }
        this._used = used;
    }

    /**
     * Give every card the Film of its monitor: the one of a slide that
     * runs there, else the one at rest. It is at the place the card's
     * material has in lib/backdrop.js: where the card rests, without its
     * scale. So the card behind the media card, drawn at 0.92, shows what
     * it shows with the material drawn by St.
     *
     * The layer of a card that is not on the screen is left as it is, and
     * placed when the card is shown: where it rests is not known before.
     */
    _placeFilms() {
        const active = this.active;
        const slides = active ? [...this._sliding].map(slide => slide.film).filter(f => f?.actor) : [];
        const rest = active ? this._restFilms : [];
        const at = (films, x, y) => films.find(({area: m}) =>
            x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height) ?? null;
        for (const layer of this._filmLayers) {
            if (slides.length + rest.length === 0) {
                layer.place(null);
                layer.visible = false;
                continue;
            }
            const bin = layer.get_parent();
            if (!bin?.mapped)
                continue;
            const [x, y] = restingPosition(bin);
            const [width, height] = bin.get_allocation_box().get_size();
            const cx = x + width / 2, cy = y + height / 2;
            if (!Number.isFinite(cx) || !Number.isFinite(cy))
                continue;
            const film = at(slides, cx, cy) ?? at(rest, cx, cy);
            if (film)
                layer.place(film, Math.round(x), Math.round(y));
            else
                layer.place(null);
            layer.visible = film !== null;
        }
    }

    _place() {
        if (!this.active)
            return;
        for (const slide of this._sliding)
            slide.film?.follow();
        if (this._layersDirty) {
            this._layersDirty = false;
            this._placeFilms();
            this._placeLayers();
            this.onPlaced?.();
            // Which windows are under a layer has changed with it.
            this._windowsDirty = true;
        }
        // Only the pictures a card shows follow their windows.
        if (this._used.size === 0)
            return;
        if (this._stale) {
            this._stale = false;
            // Every window is in every picture: each picture is cut to its
            // monitor, and a window can lie across two.
            const actors = global.get_window_actors();
            for (const picture of this._all)
                picture.windows.set(actors);
            for (const actor of actors)
                this._watch(actor, WINDOW_MOVES, this._onWindowMoved);
            this._windowsDirty = true;
        }
        if (!this._windowsDirty && this._slides === 0)
            return;
        this._windowsDirty = false;
        // One reading of each window for all the pictures.
        const frames = new Map();
        const frameOf = actor => {
            let frame = frames.get(actor);
            if (frame === undefined) {
                frame = drawnFrame(actor);
                frames.set(actor, frame);
            }
            return frame;
        };
        const readings = new Map();
        for (const picture of this._used)
            picture.sync(frameOf, readings);
    }
}
