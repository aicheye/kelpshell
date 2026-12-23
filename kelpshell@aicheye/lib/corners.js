// SPDX-License-Identifier: GPL-3.0-or-later

// One corner radius for every window.
//
// Clients round their own corners, each with its own radius: 15 px in
// libadwaita, 8 px and square bottom corners in GTK 3, something else in each
// Electron app. The focus ring has one radius, so it only fits the windows
// that happen to share it.
//
// Here every window is cut to the rounded rectangle of its frame, with the
// radius the focus ring is drawn with. Whatever the client drew outside that
// shape is not drawn, and that includes the shadow a client draws around its
// own frame.
//
// A window with a rule in windows.crop (see crop.js) is cut further in, to
// leave out the frame its client draws inside the window.
//
// Every window that is cut gets a one pixel outline along the edge of the
// shape (windows.outline). Without it a window with dark content and no
// border of its own, a browser on a black page, has no visible edge on a
// dark wallpaper. A cropped window has one in any case: the client's own
// border went with its frame.
//
// The same shader darkens the part of a window that is under the sidebar
// (theme.shade, see setShade below).
//
// A Wayland window with one surface is cut by a mask on its texture
// (MetaShapedTexture.set_mask_texture): an 8-bit picture of the shape at the
// size of the buffer, drawn by a shader on the GPU whenever that size or the
// shape changes. The outline and the shade are drawn over the window by an
// actor in the window actor (CornerOverlay), with the same shader code and
// the same result for every opaque pixel. Mutter draws the window and the
// mask in one pass.
//
// Mutter draws the part of a window that its client calls opaque without
// the mask, so a corner the client draws square would stay square. The
// native module (native/opaque.c) gives Mutter the client's opaque region
// without the corners and without what a clip cuts away: the surface keeps
// an opacity of 255, and Mutter still draws nothing under the window.
// Without the module the surface has 254, where Mutter ignores the opaque
// region: no pixel changes by more than one level of 255, but Mutter then
// draws the wallpaper and the windows under the window on every frame it
// changes (771 against 330 us of graphics time per frame for a window that
// drew each frame, measured). Clutter would draw an actor with an opacity
// under 255 into a buffer of its own (offscreen-redirect), which is turned
// off for the surface: it has one child, so there is nothing that could
// overlap.
//
// Every other window, an X11 one (Mutter gives a shaped X11 window a mask of
// its own), one with a subsurface (a video drawn by the GPU, which the mask
// of the main surface does not reach) and one with a drawn title bar, is cut
// by a fragment shader on an offscreen effect. The effect sits on the
// window's surface actor and not on the window actor, so that anything else
// in the window actor is left alone: the shadow Mutter draws for an X11
// window with a server-side frame, and the strip clip from tiling.js.
//
// The offscreen effect keeps a copy of the window and a depth and stencil
// buffer of the same size: seven windows of 1210 x 1453 pixels held 164 MB
// of graphics memory in their effects (measured), where each mask is 1.7
// MB. A window with the mask also takes a fifth less graphics time for each
// frame it draws. Either way the window is no longer opaque to Mutter,
// which then draws what is under it too.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {onDisable} from './cleanup.js';
import {isLight} from './config.js';
import {cropOf, drawnFrame, isCropped} from './crop.js';
import {nativeObject} from './native.js';

const EFFECT = 'kelp-corners';
// The outline, as a premultiplied colour: white at 16%, mixed into whatever
// the window shows at its edge.
export const OUTLINE = [0.16, 0.16, 0.16, 0.16];
// In the light style it is black at 22%. The white one is not there on a
// white window, and a white window that lies on another white window, or
// beside one, has no edge to see.
export const OUTLINE_LIGHT = [0, 0, 0, 0.22];
// The outline of a window with a drawn title bar (lib/titlebar.js) is one
// opaque colour instead, and the bar's border has the same one: 16% white
// over the bar's #2e2e32. Mixed into the content, the line would be 51 on
// Spotify's black and 73 on the bar, with a third line where the two meet,
// so the window would look as if only its title bar had a border.
const BAR_LINE_RGB = [79, 79, 83];
export const BAR_LINE_CSS = `rgb(${BAR_LINE_RGB.join(', ')})`;
const BAR_LINE = [...BAR_LINE_RGB.map(v => v / 255), 1];

// Distance to a rounded rectangle, negative inside. kelp_bounds is the shape
// in pixels of the offscreen texture (x1, y1, x2, y2) and kelp_size is the
// size of that texture. kelp_line is the outline's colour, premultiplied,
// and kelp_width its width in pixels. A transparent colour draws none.
export const SHAPE_DECLARATIONS = `
uniform vec4 kelp_bounds;
uniform vec2 kelp_size;
uniform vec2 kelp_radius;
uniform vec4 kelp_line;
uniform float kelp_width;

// kelp_radius is the radius of the top corners, then of the bottom ones.
float kelp_distance(vec2 p) {
    vec2 centre = (kelp_bounds.xy + kelp_bounds.zw) * 0.5;
    float r = p.y < centre.y ? kelp_radius.x : kelp_radius.y;
    vec2 inner = (kelp_bounds.zw - kelp_bounds.xy) * 0.5 - vec2(r);
    vec2 q = abs(p - centre) - inner;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
`;
// The distance is turned into coverage over one pixel. The colour is
// premultiplied, so every channel is scaled. The outline is the band of
// kelp_width pixels inside the edge, where kelp_line is drawn over the window.
export const SHAPE_CODE = `{
    float kelp_d = kelp_distance(cogl_tex_coord_in[0].xy * kelp_size);
    float kelp_cover = clamp(0.5 - kelp_d, 0.0, 1.0);
    float kelp_band = kelp_cover * clamp(0.5 + kelp_d + kelp_width, 0.0, 1.0);
    cogl_color_out = cogl_color_out * kelp_cover * (1.0 - kelp_band * kelp_line.a) + kelp_line * kelp_band;
}`;

// The shade: a window is mixed towards a colour where it lies under the
// sidebar, fully from the edge of the monitor on, less and less from
// kelp_shade_ramp on, and not at all where the work area starts. kelp_shade
// is that range in pixels of the offscreen texture (x of the edge of the
// monitor, x of none, top, bottom), kelp_shade_ramp an x between the two,
// kelp_shade_color the colour and, in its fourth part, the strength. A
// strength of 0 draws none.
const SHADE_DECLARATIONS = `
uniform vec4 kelp_shade;
uniform float kelp_shade_ramp;
uniform vec4 kelp_shade_color;
`;
const SHADE_CODE = `{
    vec2 kelp_p = cogl_tex_coord_in[0].xy * kelp_size;
    float kelp_k = kelp_shade_color.a
        * (1.0 - smoothstep(kelp_shade_ramp, kelp_shade.y, kelp_p.x))
        * step(kelp_shade.x, kelp_p.x) * step(kelp_shade.z, kelp_p.y) * step(kelp_p.y, kelp_shade.w);
    cogl_color_out.rgb = mix(cogl_color_out.rgb, kelp_shade_color.rgb * cogl_color_out.a, kelp_k);
}`;

// {x0, ramp, x1, y0, y1, color: [r, g, b], strength} in stage pixels, or null.
let shade = null;

/**
 * Where windows are darkened: fully from stage x0 to ramp, not at x1 and
 * past it, between stage y0 and y1. null for nowhere. Corners.syncAll()
 * draws the windows again.
 */
export function setShade(value) {
    shade = value;
    nativeShapes()?.emit('shade', !!value,
        ...value ? [value.x0, value.ramp, value.x1, value.y0, value.y1, ...value.color, value.strength]
            : [0, 0, 0, 0, 0, 0, 0, 0, 0]);
}

// The KelpShapes of the native module (native/shapes.c), which paints the
// overlays and the effects of this file and lib/glass.js in C. null
// without the module.
let shapes;

export function nativeShapes() {
    shapes ??= nativeObject('KelpShapes');
    return shapes;
}

// Classes of offscreen effects whose paint_target the module takes over:
// class -> {kind, snippet, lookup, native}. See hookEffect().
const hookedClasses = new Map();

/** Kinds of effects of the native module. */
export const EffectKind = {WINDOW: 0, CARD: 1, GLASS: 2, BLUR: 3};

/**
 * Have the native module paint the effects of klass: kind is one of
 * EffectKind, snippet() gives the fragment shader, lookup whether the
 * texture lookup of LOOKUP_CODE goes with it. The class is hooked when its
 * first effect is made, see effectIsNative().
 */
export function hookEffect(klass, kind, snippet, lookup = true) {
    hookedClasses.set(klass, {kind, snippet, lookup, native: undefined});
}

/** Whether the module paints the effects of klass, hooking it the first time. */
export function effectIsNative(klass) {
    const hook = hookedClasses.get(klass);
    if (!hook)
        return false;
    if (hook.native === undefined) {
        const module = nativeShapes();
        if (!module)
            return false;
        hook.native = !!module.emit('hook', klass.$gtype, hook.kind, hook.snippet(),
            hook.lookup ? lookupSnippetOnce() : null);
    }
    return hook.native;
}

function lookupSnippetOnce() {
    if (!lookupSnippet) {
        lookupSnippet = Cogl.Snippet.new(Cogl.SnippetHook.TEXTURE_LOOKUP,
            LOOKUP_DECLARATIONS, null);
        lookupSnippet.set_pre(LOOKUP_CODE);
    }
    return lookupSnippet;
}

/**
 * Where the actor of an offscreen effect lies in the effect's texture:
 * {left, top, scale, texWidth, texHeight}, or null before the first paint.
 * A point (x, y) of the actor is at ((x - left) * scale, (y - top) * scale)
 * in the texture.
 *
 * The arithmetic is that of clutter_offscreen_effect_pre_paint() and
 * _clutter_actor_box_enlarge_for_effects() in Mutter 51: the buffer covers
 * the actor's paint volume plus 3 px, and one unit of the actor is `scale`
 * pixels of the buffer.
 */
export function bufferGeometry(effect) {
    const actor = effect.get_actor();
    const texture = effect.get_texture();
    if (!actor || !texture)
        return null;
    let x = 0, y = 0;
    let [width, height] = actor.get_size();
    const volume = actor.get_paint_volume();
    if (volume) {
        const origin = volume.get_origin();
        x = origin.x;
        y = origin.y;
        width = volume.get_width();
        height = volume.get_height();
    }
    const boxWidth = Math.round(width) + 3;
    const boxHeight = Math.round(height) + 3;
    const texWidth = texture.get_width();
    return {
        left: Math.ceil(Math.fround(x + width + 0.75)) - boxWidth,
        top: Math.ceil(Math.fround(y + height + 0.75)) - boxHeight,
        scale: Math.max(1, Math.round(texWidth / boxWidth)),
        texWidth,
        texHeight: texture.get_height(),
    };
}

export const HAVE_SNIPPETS = typeof Cogl.Snippet?.new === 'function' &&
    typeof Clutter.OffscreenEffect.prototype.get_pipeline === 'function' &&
    typeof Cogl.Pipeline.prototype.set_uniform_float === 'function';

// One snippet for every pipeline. Cogl compiles one program for all the
// pipelines that hold the same snippet object.
let snippet = null;

// The texture is read no higher than kelp_top, a y of the texture from 0 to
// 1. Under a drawn title bar that is the middle of the content's top row. A
// window without focus is drawn at windows.unfocusedScale with linear
// filtering, and the content's top row then lands between two pixels of the
// screen: read from the buffer, the pixel on that line would be half the
// content and half the clear row above it, and show as a line between the
// bar and the content.
const LOOKUP_DECLARATIONS = 'uniform float kelp_top;\n';
const LOOKUP_CODE = 'cogl_tex_coord.y = max(cogl_tex_coord.y, kelp_top);\n';
let lookupSnippet = null;

// More than 0 while a window is painted by itself: a Thumbnail, or the
// picture of a window for a recording of it (paintAlone). The window is
// drawn without the shade in it then. The other clones of a window, those
// of lib/glass.js, show it where it is: a window with a thumbnail is
// darkened in them as every other window is.
let alonePaints = 0;

/** Run a paint of a window that shows the window by itself. */
export function paintAlone(paint) {
    alonePaints++;
    shapes?.emit('alone', 1);
    try {
        paint();
    } finally {
        alonePaints--;
        shapes?.emit('alone', -1);
    }
}

// Clutter samples the offscreen buffer with the nearest texel, which is
// exact at full size. A Clutter.Clone that draws the surface at a third of
// its size then keeps one texel in nine, and text breaks up. So every clone
// is drawn with trilinear filtering, and Cogl makes the mipmaps for that
// whenever the buffer has been redrawn.
//
// That is for every clone and not for the thumbnails alone. The pictures of
// lib/glass.js draw each window through a clone at an eighth of its size.
// With the nearest texel that keeps one texel in 64, and another one after
// each pixel the window moves: under the sidebar a pixel of blurred text
// then changes by 1.7 to 3 levels of 255 for each pixel of travel, and one
// of 1 px stripes by 30 to 70 (measured).

// Minification and magnification filters for the offscreen buffer.
const NEAREST = [Cogl.PipelineFilter.NEAREST, Cogl.PipelineFilter.NEAREST];
const LINEAR = [Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR];
const TRILINEAR = [Cogl.PipelineFilter.LINEAR_MIPMAP_LINEAR, Cogl.PipelineFilter.LINEAR];

/** A clone that shows a window by itself, as a picture of it. */
export const Thumbnail = GObject.registerClass(
class KelpThumbnail extends Clutter.Clone {
    vfunc_paint(paintContext) {
        paintAlone(() => super.vfunc_paint(paintContext));
    }
});

// Coverage of the shape at a pixel of the mask: the texture coordinates of
// layer 0 are pixels of the mask.
const MASK_CODE = `{
    float kelp_d = kelp_distance(cogl_tex_coord_in[0].xy);
    cogl_color_out = vec4(clamp(0.5 - kelp_d, 0.0, 1.0));
}`;
// The outline and the shade as a colour to draw over the window,
// premultiplied: the texture coordinates of layer 0 are pixels of the
// window. For a pixel the window covers fully this is what SHADE_CODE and
// SHAPE_CODE make of it.
const OVERLAY_CODE = `{
    vec2 kelp_p = cogl_tex_coord_in[0].xy;
    float kelp_d = kelp_distance(kelp_p);
    float kelp_cover = clamp(0.5 - kelp_d, 0.0, 1.0);
    float kelp_band = kelp_cover * clamp(0.5 + kelp_d + kelp_width, 0.0, 1.0);
    float kelp_k = kelp_shade_color.a
        * (1.0 - smoothstep(kelp_shade_ramp, kelp_shade.y, kelp_p.x))
        * step(kelp_shade.x, kelp_p.x) * step(kelp_shade.z, kelp_p.y) * step(kelp_p.y, kelp_shade.w);
    vec4 kelp_out = vec4(kelp_shade_color.rgb, 1.0) * kelp_k * kelp_cover;
    cogl_color_out = kelp_out * (1.0 - kelp_band * kelp_line.a) + kelp_line * kelp_band;
}`;

let maskSnippet = null;
let overlaySnippet = null;
// A white pixel: layer 0 of the mask and overlay pipelines, which only use
// its texture coordinates.
let whitePixel = null;
// A mask that cuts nothing, for a window that goes back to the effect:
// set_mask_texture takes no null from JavaScript.
let fullMask = null;
onDisable(() => {
    snippet = lookupSnippet = maskSnippet = overlaySnippet = whitePixel = fullMask = null;
});

// The masks windows have, by their size and shape, with the number of
// windows that have each: windows of the same size share one. Six windows
// of one size given a new size in the same frame drew six masks, 4 to 6 ms
// (2880x1920, 120 Hz): the first draw into a new framebuffer in a frame
// waits for the GL thread, 1.6 ms, and each further mask took 0.3 to 0.8 ms.
const sharedMasks = new Map();   // key -> {texture, users}

/** The mask for key, drawn by draw() if no window has it. */
function takeMask(key, draw) {
    let mask = sharedMasks.get(key);
    if (!mask)
        sharedMasks.set(key, mask = {texture: draw(), users: 0});
    mask.users++;
    return mask.texture;
}

/** A window no longer has the mask for key. */
function dropMask(key) {
    const mask = sharedMasks.get(key);
    if (mask && --mask.users === 0)
        sharedMasks.delete(key);
}

function coglContext() {
    return global.stage.context.get_backend().get_cogl_context();
}

function white() {
    whitePixel ??= Cogl.Texture2D.new_from_data(coglContext(), 1, 1,
        Cogl.PixelFormat.RGBA_8888_PRE, 4, new Uint8Array([255, 255, 255, 255]));
    return whitePixel;
}

export const HAVE_MASKS = HAVE_SNIPPETS &&
    typeof Meta.ShapedTexture?.prototype.set_mask_texture === 'function' &&
    typeof Cogl.Offscreen?.new_with_texture === 'function' &&
    typeof Cogl.Texture2D?.new_with_format === 'function' &&
    typeof Clutter.PipelineNode?.new === 'function';

/**
 * The mask of a window: width x height pixels, opaque inside the rounded
 * rectangle bounds [x1, y1, x2, y2] with corner radii [top, bottom], all in
 * pixels of the mask.
 */
/**
 * Whether the window shows the whole of its buffer, so that a mask at the
 * size of the buffer lines up with the window. Mutter samples the mask with
 * the same viewport as the buffer (meta-shaped-texture.c), and a client
 * that shows a part of a larger buffer (a 1Password prompt: a buffer of
 * 1280 x 1280 pixels for a window of 432 x 412 at scale 2) gives a part
 * whose place GJS cannot read (get_unscaled_width is not introspected).
 * Such a window is cut by CornerEffect, which cuts what is drawn. The
 * buffer is whole when it has the surface's size times the scale of its
 * monitor, also at a fractional scale.
 */
function wholeBuffer(actor) {
    const stex = actor.get_texture();
    const content = stex?.get_texture();
    const win = actor.meta_window;
    if (!content || !win)
        return false;
    const scale = global.display.get_monitor_scale(win.get_monitor());
    const near = (pixels, units) => units > 0 && Math.abs(pixels - units * scale) <= Math.max(2, scale);
    const [, w, h] = stex.get_preferred_size();
    return near(content.get_width(), w) && near(content.get_height(), h);
}

function drawMask(width, height, bounds, radii) {
    const context = coglContext();
    const texture = Cogl.Texture2D.new_with_format(context, width, height, Cogl.PixelFormat.A_8);
    const target = Cogl.Offscreen.new_with_texture(texture);
    target.orthographic(0, 0, width, height, -1, 1);
    maskSnippet ??= Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, SHAPE_DECLARATIONS, MASK_CODE);
    const pipeline = Cogl.Pipeline.new(context);
    pipeline.set_layer_texture(0, white());
    pipeline.add_snippet(maskSnippet);
    pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_bounds'), 4, 1, bounds);
    pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_radius'), 2, 1, radii);
    target.draw_textured_rectangle(pipeline, 0, 0, width, height, 0, 0, width, height);
    target.flush();
    return texture;
}

/**
 * Draws the outline of a window and the shade over it, as a child of its
 * window actor above the surface. The shape is in the actor's units, and
 * the shader works in pixels of the monitor (the resource scale), as the
 * offscreen buffer of CornerEffect does. An overlay made with alone: true
 * is of a picture of the window, a thumbnail, and draws no shade.
 */
function overlayPipeline() {
    overlaySnippet ??= Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT,
        SHAPE_DECLARATIONS + SHADE_DECLARATIONS, OVERLAY_CODE);
    const pipeline = Cogl.Pipeline.new(coglContext());
    pipeline.set_layer_texture(0, white());
    pipeline.add_snippet(overlaySnippet);
    return pipeline;
}

/**
 * The overlay. With the native module its content (a KelpOverlay) paints
 * it, and the actor has no paint of its own in JavaScript: Clutter paints
 * every actor in the redraw clip on every frame, and a paint vfunc in
 * JavaScript took about 200 us of CPU time per frame with seven windows
 * (see native/shapes.c). CornerOverlay.create() makes the one there is.
 */
export const CornerOverlay = GObject.registerClass(
class KelpCornerOverlay extends Clutter.Actor {
    static create(params = {}) {
        if (nativeShapes())
            return new CornerOverlay(params);
        return new ScriptOverlay(params);
    }

    _init({alone = false} = {}) {
        super._init({reactive: false});
        this._alone = alone;
        this._shape = null;
        if (this.constructor === CornerOverlay) {
            this._native = nativeObject('KelpOverlay');
            this._native.emit('setup', overlayPipeline(), alone);
            this.set_content(this._native);
        }
    }

    /** As CornerEffect.setShape. */
    setShape(frame, radius, line, outlineWidth = 1, topRadius = radius) {
        this._shape = {frame, radius, topRadius, line: line ?? [0, 0, 0, 0], outlineWidth};
        this._uniformKey = null;
        this._native?.emit('shape', ...frame, radius, topRadius, ...this._shape.line, outlineWidth);
        this.queue_redraw();
    }
});

/** The overlay without the native module, painted here. */
const ScriptOverlay = GObject.registerClass(
class KelpScriptOverlay extends CornerOverlay {
    vfunc_paint_node(root, _paintContext) {
        const shape = this._shape;
        if (!shape)
            return;
        this._pipeline ??= overlayPipeline();
        const pipeline = this._pipeline;
        const f = shape.frame;
        const scale = Math.max(1, Math.round(this.get_resource_scale()));
        // Pixels of the screen for a unit of the actor. A thumbnail is drawn
        // at a third of its size or less, and its outline is then as the
        // window's seen from as far: a line of one pixel, as much fainter.
        const [drawnWidth] = this.get_transformed_size();
        const zoom = this.width > 0 && drawnWidth > 0 ? drawnWidth / this.width : 1;
        const unit = scale * zoom;
        const width = shape.outlineWidth * unit;
        const line = width < 1 ? shape.line.map(c => c * width) : shape.line;
        const key = `${f.join(',')},${shape.radius},${shape.topRadius},${line.join(',')},${width},${unit}`;
        if (key !== this._uniformKey) {
            this._uniformKey = key;
            const limit = r => Math.max(0, Math.min(r, (f[2] - f[0]) / 2, (f[3] - f[1]) / 2));
            pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_bounds'), 4, 1,
                f.map(v => v * unit));
            pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_radius'), 2, 1,
                [limit(shape.topRadius) * unit, limit(shape.radius) * unit]);
            pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_line'), 4, 1, line);
            pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_width'), 1, 1,
                [Math.max(1, width)]);
        }
        // The shaded part within the frame. A shade that ends left of the
        // frame covers none of it: the side band is drawn then as without
        // a shade, or the left side had no outline (a window that starts
        // where the work area does, with the sidebar's shade ending
        // before it).
        let shaded = this._setShade(pipeline, unit);
        if (shaded) {
            shaded = [Math.max(shaded[0], f[0]), Math.min(shaded[1], f[2])];
            if (shaded[1] <= shaded[0])
                shaded = null;
        }
        const node = Clutter.PipelineNode.new(pipeline);
        root.add_child(node);
        // Only where there is something to draw: the band along the edge
        // that holds the corners and the outline, and the shaded part.
        const edge = Math.max(shape.radius, shape.topRadius, shape.outlineWidth) + 2;
        const add = (x1, y1, x2, y2) => {
            x1 = Math.max(x1, f[0]);
            y1 = Math.max(y1, f[1]);
            x2 = Math.min(x2, f[2]);
            y2 = Math.min(y2, f[3]);
            if (x2 <= x1 || y2 <= y1)
                return;
            node.add_texture_rectangle(new Clutter.ActorBox({x1, y1, x2, y2}),
                x1 * unit, y1 * unit, x2 * unit, y2 * unit);
        };
        if (shaded) {
            const [x1, x2] = shaded;
            add(x1, f[1], x2, f[3]);
            add(f[0], f[1], x1, f[1] + edge);
            add(f[0], f[3] - edge, x1, f[3]);
            add(x2, f[1], f[2], f[1] + edge);
            add(x2, f[3] - edge, f[2], f[3]);
            add(f[0], f[1] + edge, Math.min(x1, f[0] + edge), f[3] - edge);
            add(Math.max(x2, f[2] - edge), f[1] + edge, f[2], f[3] - edge);
        } else {
            add(f[0], f[1], f[2], f[1] + edge);
            add(f[0], f[3] - edge, f[2], f[3]);
            add(f[0], f[1] + edge, f[0] + edge, f[3] - edge);
            add(f[2] - edge, f[1] + edge, f[2], f[3] - edge);
        }
    }

    /**
     * The shade for this paint, as in CornerEffect._setShade. Returns the
     * part of the actor it covers, [x1, x2], or null for none.
     */
    _setShade(pipeline, scale) {
        let range = [0, 1, 0, 0];
        let ramp = 0;
        let color = [0, 0, 0, 0];
        let covered = null;
        if (shade && alonePaints === 0 && !this._alone) {
            const [ax, ay] = this.get_transformed_position();
            const [aw, ah] = this.get_transformed_size();
            const kx = aw > 0 ? this.width / aw : 1;
            const ky = ah > 0 ? this.height / ah : 1;
            const lx = x => (x - ax) * kx;
            const ly = y => (y - ay) * ky;
            const none = lx(shade.x1);
            if (none > 0 && Number.isFinite(none)) {
                range = [lx(shade.x0) * scale, none * scale, ly(shade.y0) * scale, ly(shade.y1) * scale];
                ramp = lx(shade.ramp) * scale;
                color = [...shade.color, shade.strength];
                if (shade.strength > 0)
                    covered = [Math.max(0, lx(shade.x0)), none];
            }
        }
        const key = `${range.join(',')},${ramp},${color.join(',')}`;
        if (key !== this._shadeKey) {
            this._shadeKey = key;
            pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_shade'), 4, 1, range);
            pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_shade_ramp'), 1, 1, [ramp]);
            pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_shade_color'), 4, 1, color);
        }
        return covered;
    }
});

// Mutter skips drawing whatever lies under a window's opaque area, and it
// does that without looking at the actor's clip (lib/tiling.js clips a
// window at the edge of its strip). Under the clipped-away part of a window
// nothing would be drawn at all. An actor that has any effect is left out of
// that optimisation, so clipped windows carry this empty one, unless the
// native module takes the clip out of the opaque region (see below).
export const CLIP_EFFECT = 'kelp-clip';
export const PassEffect = GObject.registerClass(
class KelpPassEffect extends Clutter.Effect {});

// The native module (native/opaque.c) that gives Mutter the opaque region
// of a masked window without its corners and without what its clip cuts
// away: the surface then keeps its opacity of 255, Mutter draws nothing
// under the window, and a clipped window needs no PassEffect. null without
// the module, or until it is first looked for.
let opaque;

function opaqueModule() {
    if (opaque === undefined) {
        opaque = nativeObject('KelpOpaque');
        opaque?.emit('attach', global.stage);
    }
    return opaque;
}

/** Where the window's main surface lies in the window actor: [x, y]. */
function surfaceOffset(actor, container) {
    const child = container.get_first_child();
    let x = 0, y = 0;
    for (let a = child ?? container; a && a !== actor; a = a.get_parent()) {
        x += a.x;
        y += a.y;
    }
    return [x, y];
}

// Window actor -> MaskedWindow whose opaque region the module cuts.
const cutWindows = new WeakMap();

/**
 * The window actor is clipped to [x, y, width, height] of its own units, or
 * not at all (null). True when the native module leaves the clip out of the
 * window's opaque region, so that no PassEffect is needed.
 */
export function clipOpaque(actor, clip) {
    const masked = cutWindows.get(actor);
    if (!masked)
        return false;
    return masked.setClip(clip);
}

/**
 * The cut of a Wayland window with one surface: the mask on its texture
 * and the overlay over it.
 */
class MaskedWindow {
    constructor(actor, surface) {
        this._actor = actor;
        this._texture = actor.get_texture();
        this._overlay = CornerOverlay.create();
        this._overlay.add_constraint(new Clutter.BindConstraint({
            source: actor, coordinate: Clutter.BindCoordinate.SIZE,
        }));
        actor.insert_child_above(this._overlay, surface);
        this._surface = surface;
        this._redirect = surface.offscreen_redirect;
        surface.offscreen_redirect = 0;
        // 254 until the module has cut the opaque region, see _syncMask.
        surface.opacity = 254;
        this._cut = false;
        this._clip = null;
        this._shape = null;
        this._maskKey = null;
        this._maskLater = 0;
        this._texture.connectObject('size-changed', () => this._syncMask(), this);
        actor.connectObject('notify::width', () => this._syncMask(), this);
    }

    /** As CornerEffect.setShape. */
    setShape(frame, radius, line, outlineWidth, topRadius) {
        const key = `${frame.join(',')},${radius},${line?.join('/')},${outlineWidth},${topRadius}`;
        if (key === this._shapeKey)
            return;
        this._shapeKey = key;
        this._shape = {frame, radius, topRadius};
        this._overlay.setShape(frame, radius, line, outlineWidth, topRadius);
        this._syncMask();
    }

    /**
     * The mask at the size of the buffer the window has now, made before
     * the next frame. Made at once, from the 'size-changed' of a texture
     * that Mutter emits while it applies a commit of the client, the mask
     * of a new window had no effect: the window kept its square corners,
     * which showed outside the outline (test shell, a GTK dialog at scale
     * 2, every time), until the next change of its size made the mask again.
     */
    _syncMask() {
        if (this._maskLater)
            return;
        this._maskLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._maskLater = 0;
            this._drawMask();
            return GLib.SOURCE_REMOVE;
        });
    }

    _drawMask() {
        const shape = this._shape;
        const content = this._texture.get_texture();
        // The surface's size, MetaShapedTexture's dst size.
        const [, ...units] = this._texture.get_preferred_size();
        if (!shape || !content || !(units[0] > 0) || !(units[1] > 0))
            return;
        const width = content.get_width();
        const height = content.get_height();
        // Pixels of the buffer for each unit of the surface, from the
        // surface's own size: the actor of a window on the strip can be
        // laid out at another width than its buffer for a while, and a
        // mask made from that width was cut in the wrong place.
        const sx = width / units[0];
        const sy = height / units[1];
        // A pixel in from the frame on each side. A window drawn at
        // another scale than 1 (the strip draws one without focus at 0.99)
        // falls between pixels, and Mutter samples the buffer and the mask
        // each on its own: the pixel at the edge took half of the row the
        // client draws past its frame, a black line along the sides of
        // Ghostty and 1Password. The outline stays on the frame and covers
        // that pixel.
        const f = shape.frame.map((v, i) => v * (i % 2 ? sy : sx) + (i < 2 ? 1 : -1));
        const limit = r => Math.max(0, Math.min(r * sx, (f[2] - f[0]) / 2, (f[3] - f[1]) / 2));
        const radii = [limit(shape.topRadius), limit(shape.radius)];
        const key = `${width},${height},${f.join(',')},${radii.join(',')}`;
        if (key === this._maskKey)
            return;
        const mask = takeMask(key, () => drawMask(width, height, f, radii));
        if (this._maskKey)
            dropMask(this._maskKey);
        this._maskKey = key;
        this._texture.set_mask_texture(mask);
        this._syncCut(mask);
    }

    /**
     * Hand the shape to the native module, which cuts the opaque region:
     * then the surface is opaque to Mutter at 255. Without the module it
     * stays at 254, where Mutter applies the mask everywhere.
     */
    _syncCut(mask) {
        const shape = this._shape;
        const module = opaqueModule();
        const [ox, oy] = surfaceOffset(this._actor, this._surface);
        // A unit in from the frame, past the pixel the mask leaves out
        // (_drawMask). Mutter draws the opaque part without the mask, and
        // at a scale other than 1 its edge took in the row the client
        // draws past its frame, solid, as far as the square of each corner.
        const f = shape.frame;
        this._cut = !!module?.emit('cut', this._texture, mask,
            f[0] - ox + 1, f[1] - oy + 1, f[2] - ox - 1, f[3] - oy - 1, shape.topRadius, shape.radius);
        this._surface.opacity = this._cut ? 255 : 254;
        if (this._cut) {
            cutWindows.set(this._actor, this);
            this.setClip(this._clip);
            if (this._actor.get_effect(CLIP_EFFECT))
                this._actor.remove_effect_by_name(CLIP_EFFECT);
        }
    }

    /** As clipOpaque. */
    setClip(clip) {
        this._clip = clip;
        if (!this._cut)
            return false;
        const [ox, oy] = surfaceOffset(this._actor, this._surface);
        return !!opaqueModule()?.emit('clip', this._texture, !!clip,
            ...clip ? [clip[0] - ox, clip[1] - oy, clip[2], clip[3]] : [0, 0, 0, 0]);
    }

    queueRepaint() {
        this._overlay.queue_redraw();
    }

    destroy() {
        if (this._maskLater)
            global.compositor.get_laters().remove(this._maskLater);
        this._maskLater = 0;
        this._texture.disconnectObject(this);
        this._actor.disconnectObject(this);
        if (this._cut) {
            opaque?.emit('uncut', this._texture);
            cutWindows.delete(this._actor);
            // The clip needs the effect again.
            if (this._actor.has_clip && !this._actor.get_effect(CLIP_EFFECT))
                this._actor.add_effect_with_name(CLIP_EFFECT, new PassEffect());
        }
        this._surface.opacity = 255;
        this._surface.offscreen_redirect = this._redirect;
        if (this._maskKey)
            dropMask(this._maskKey);
        this._maskKey = null;
        fullMask ??= Cogl.Texture2D.new_from_data(coglContext(), 1, 1, Cogl.PixelFormat.A_8, 1,
            new Uint8Array([255]));
        this._texture.set_mask_texture(fullMask);
        this._overlay.destroy();
    }
}

export const CornerEffect = GObject.registerClass(
class KelpCornerEffect extends Clutter.OffscreenEffect {
    _init(params) {
        super._init(params);
        // Painted by the native module: the paint below is not called.
        this._native = effectIsNative(this.constructor) ? nativeShapes() : null;
    }

    /** The shader. A subclass that draws more than the shape gives its own. */
    _snippet() {
        snippet ??= Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT,
            SHAPE_DECLARATIONS + SHADE_DECLARATIONS, SHADE_CODE + SHAPE_CODE);
        return snippet;
    }

    /** Whether this effect is on a window, which the shade applies to. */
    get _shaded() {
        return true;
    }

    /**
     * frame: the part of the window that is drawn, in the actor's own
     * coordinates, as [x1, y1, x2, y2]. radius and outlineWidth are in the
     * same units. line is the outline's premultiplied colour [r, g, b, a],
     * null for none. topRadius is for the top corners. contentTop: the y
     * of the top of the client's content where a drawn title bar is above
     * it, null for none; the texture is not read above it.
     */
    setShape(frame, radius, line = null, outlineWidth = 1, topRadius = radius, contentTop = null) {
        const key = `${frame.join(',')},${radius},${line?.join('/')},${outlineWidth},${topRadius},${contentTop}`;
        if (key === this._shapeKey)
            return;
        this._shapeKey = key;
        this._frame = frame;
        this._radius = radius;
        this._topRadius = topRadius;
        this._contentTop = contentTop;
        this._line = line ?? [0, 0, 0, 0];
        this._outlineWidth = outlineWidth;
        this._uniformKey = null;
        this._native?.emit('effect-shape', this, ...frame, radius, topRadius, ...this._line,
            outlineWidth, contentTop !== null, contentTop ?? 0);
        this.queue_repaint();
    }

    vfunc_paint_target(node, paintContext) {
        // Clutter makes a new pipeline whenever the offscreen buffer is
        // resized.
        const pipeline = this.get_pipeline();
        if (pipeline && pipeline !== this._pipeline) {
            this._pipeline = pipeline;
            this._uniformKey = null;
            this._filters = NEAREST;
            pipeline.add_snippet(this._snippet());
            pipeline.add_layer_snippet(0, lookupSnippetOnce());
        }
        // Clutter samples the buffer with the nearest texel, which is exact
        // at full size. A clone gets mipmaps (see above). A
        // window actor that is scaled, by tiling.js for a window without
        // focus or by the shell while a window opens, gets linear filtering:
        // nearest would drop one row of pixels in fifty at a scale of 0.98.
        const actor = this.get_actor();
        const parent = actor?.get_parent();
        let filters = NEAREST;
        if (actor?.is_in_clone_paint())
            filters = TRILINEAR;
        else if (parent && (parent.scale_x !== 1 || parent.scale_y !== 1))
            filters = LINEAR;
        if (pipeline && filters !== this._filters) {
            this._filters = filters;
            pipeline.set_layer_filters(0, filters[0], filters[1]);
        }
        if (pipeline && this._frame) {
            this._setUniforms(pipeline);
            if (this._shaded)
                this._setShade(pipeline);
        }
        super.vfunc_paint_target(node, paintContext);
    }

    /** Where the frame lies in the offscreen texture, see bufferGeometry(). */
    _setUniforms(pipeline) {
        const geometry = bufferGeometry(this);
        if (!geometry)
            return;
        this._geometry = geometry;
        const {left, top, scale, texWidth, texHeight} = geometry;

        const key = [left, top, texWidth, texHeight, scale].join(',');
        if (key === this._uniformKey)
            return;
        this._uniformKey = key;

        const f = this._frame;
        const limit = r => Math.max(0, Math.min(r, (f[2] - f[0]) / 2, (f[3] - f[1]) / 2));
        pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_bounds'), 4, 1, [
            (f[0] - left) * scale, (f[1] - top) * scale,
            (f[2] - left) * scale, (f[3] - top) * scale,
        ]);
        pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_size'), 2, 1,
            [texWidth, texHeight]);
        pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_radius'), 2, 1,
            [limit(this._topRadius) * scale, limit(this._radius) * scale]);
        pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_line'), 4, 1, this._line);
        pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_width'), 1, 1,
            [this._outlineWidth * scale]);
        const contentTop = this._contentTop ?? null;
        pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_top'), 1, 1,
            [contentTop === null ? 0 : ((contentTop - top) * scale + 0.5) / texHeight]);
        this._shadeKey = null;
    }

    /**
     * The shade for this paint, from where the window is on the stage now.
     * It is worked out at every paint: a window that scrolls is painted
     * each frame, and its texture is not.
     */
    _setShade(pipeline) {
        const actor = this.get_actor();
        const g = this._geometry;
        let range = [0, 1, 0, 0];
        let ramp = 0;
        let color = [0, 0, 0, 0];
        // Not in a paint that shows the window by itself.
        if (shade && g && alonePaints === 0) {
            const [ax, ay] = actor.get_transformed_position();
            const [aw, ah] = actor.get_transformed_size();
            const kx = aw > 0 ? actor.width / aw : 1;
            const ky = ah > 0 ? actor.height / ah : 1;
            const tx = x => ((x - ax) * kx - g.left) * g.scale;
            const ty = y => ((y - ay) * ky - g.top) * g.scale;
            const none = tx(shade.x1);
            // Only a window that reaches under the sidebar.
            if (none > 0 && Number.isFinite(none)) {
                range = [tx(shade.x0), none, ty(shade.y0), ty(shade.y1)];
                ramp = tx(shade.ramp);
                color = [...shade.color, shade.strength];
            }
        }
        const key = `${range.join(',')},${ramp},${color.join(',')}`;
        if (key === this._shadeKey)
            return;
        this._shadeKey = key;
        pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_shade'), 4, 1, range);
        pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_shade_ramp'), 1, 1, [ramp]);
        pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_shade_color'), 4, 1, color);
    }
});

hookEffect(CornerEffect, EffectKind.WINDOW, () => CornerEffect.prototype._snippet());

// The same on a picture that is not a window: no shade under the sidebar.
export const CardCorners = GObject.registerClass(
class KelpCardCorners extends CornerEffect {
    get _shaded() {
        return false;
    }
});

hookEffect(CardCorners, EffectKind.CARD, () => CardCorners.prototype._snippet());

// The child of a window actor that draws the client's surfaces. In Mutter 51
// that is a MetaSurfaceContainerActorWayland for a Wayland window.
export function surfaceOf(actor) {
    return actor.get_children().find(
        child => child.constructor.$gtype.name.startsWith('MetaSurface')) ?? null;
}

export class Corners {
    constructor(config) {
        this._config = config;
    }

    enable() {
        this._surfaces = new Map();   // window -> surface actor of a window that is cut
        this._masked = new Map();     // window -> MaskedWindow, for those cut by a mask
        this._actors = new WeakSet(); // window actors whose children are watched
        this._containers = new WeakSet(); // surface actors whose children are watched
        global.display.connectObject(
            'window-created', (_d, win) => this._watch(win), this);
        for (const win of global.display.list_all_windows())
            this._watch(win);
    }

    disable() {
        global.display.disconnectObject(this);
        for (const win of global.display.list_all_windows()) {
            win.disconnectObject(this);
            win.get_compositor_private()?.disconnectObject(this);
            win.get_compositor_private()?.get_texture()?.disconnectObject(this);
        }
        for (const win of [...this._surfaces.keys()])
            this._clear(win);
        this._surfaces = null;
        this._masked = null;
        this._actors = null;
        this._containers = null;
    }

    /** Whether the window is cut to its frame, so nothing it draws past that shows. */
    cuts(win) {
        return this._surfaces?.has(win) ?? false;
    }

    /**
     * Whether win is cut by a mask on its texture. A clone of its surface
     * is then drawn cut too, at a paint opacity below 255 (MaskedWindow).
     */
    masks(win) {
        return this._masked?.has(win) ?? false;
    }

    /** The frame the window is drawn with has changed, see drawnFrame() in crop.js. */
    sync(win) {
        if (this._surfaces)
            this._sync(win);
    }

    /** After a change of configuration, or of the shade. */
    syncAll() {
        for (const win of global.display.list_all_windows())
            this._sync(win);
        for (const surface of this._surfaces?.values() ?? [])
            surface.get_effect(EFFECT)?.queue_repaint();
        for (const masked of this._masked?.values() ?? [])
            masked.queueRepaint();
    }

    _watch(win) {
        win.connectObject(
            'shown', () => this._sync(win),
            'size-changed', () => this._sync(win),
            'notify::fullscreen', () => this._sync(win),
            'notify::maximized-horizontally', () => this._sync(win),
            'notify::maximized-vertically', () => this._sync(win),
            'notify::window-type', () => this._sync(win),
            'notify::wm-class', () => this._sync(win),
            'unmanaging', () => this._unwatch(win),
            this);
        this._sync(win);
    }

    _unwatch(win) {
        // The effect stays on a closing window, so its corners do not turn
        // square for the length of the close animation. It goes with the
        // actor.
        this._surfaces.delete(win);
        this._masked.delete(win);
        win.disconnectObject(this);
        win.get_compositor_private()?.disconnectObject(this);
        win.get_compositor_private()?.get_texture()?.disconnectObject(this);
    }

    _wanted(win, crop) {
        if (!HAVE_SNIPPETS)
            return false;
        const w = this._config.values.windows;
        if (!w.clipCorners && !w.outline && !isCropped(crop))
            return false;
        if (win.is_fullscreen() || win.is_override_redirect())
            return false;
        const type = win.get_window_type();
        return type === Meta.WindowType.NORMAL || type === Meta.WindowType.DIALOG ||
            type === Meta.WindowType.MODAL_DIALOG || type === Meta.WindowType.UTILITY;
    }

    _sync(win) {
        const actor = win.get_compositor_private();
        if (!actor)
            return;
        // An X11 window gets its surface, or a new one, after it is created.
        if (!this._actors.has(actor)) {
            this._actors.add(actor);
            actor.connectObject(
                'child-added', (_a, child) => {
                    if (!(child instanceof CornerOverlay))
                        this._sync(win);
                },
                'destroy', () => {
                    this._surfaces?.delete(win);
                    this._masked?.delete(win);
                },
                this);
            // A new buffer can start or stop needing the effect, see
            // wholeBuffer().
            actor.get_texture()?.connectObject('size-changed', () => {
                if (wholeBuffer(actor) !== this._masked.has(win))
                    this._sync(win);
            }, this);
        }
        const crop = cropOf(this._config, win);
        const surface = this._wanted(win, crop) ? surfaceOf(actor) : null;
        const had = this._surfaces.get(win) ?? null;
        if (had && had !== surface)
            this._clear(win);
        if (!surface)
            return;
        // A subsurface that comes or goes changes how the window is cut.
        if (!this._containers.has(surface)) {
            this._containers.add(surface);
            surface.connectObject(
                'child-added', () => this._sync(win),
                'child-removed', () => this._sync(win),
                this);
        }
        this._surfaces.set(win, surface);
        const masks = HAVE_MASKS && crop.bar === 0 && surface.get_n_children() === 1 &&
            win.get_client_type() === Meta.WindowClientType.WAYLAND && wholeBuffer(actor);

        let effect = surface.get_effect(EFFECT);
        let masked = this._masked.get(win) ?? null;
        if (masks && effect) {
            surface.remove_effect(effect);
            effect = null;
        } else if (!masks && masked) {
            masked.destroy();
            this._masked.delete(win);
            masked = null;
        }
        if (masks && !masked) {
            masked = new MaskedWindow(actor, surface);
            this._masked.set(win, masked);
        } else if (!masks && !effect) {
            effect = new CornerEffect();
            surface.add_effect_with_name(EFFECT, effect);
        }
        const frame = drawnFrame(win);
        const buffer = win.get_buffer_rect();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const x = frame.x - buffer.x;
        const y = frame.y - buffer.y;
        const radius = this._config.values.windows.clipCorners
            ? this._config.values.focusRing.radius * scale : 0;
        // Under a drawn title bar the shape starts at the top of the bar,
        // with the bar's corners. The bar covers that part, so what is left
        // to see is the outline down the sides and along the bottom, with
        // no line across the window where the bar ends.
        const bar = crop.bar > 0;
        const outlined = this._config.values.windows.outline || isCropped(crop);
        let line = null;
        if (bar)
            line = BAR_LINE;
        else if (outlined)
            line = isLight() ? OUTLINE_LIGHT : OUTLINE;
        const shape = [x + crop.left, y + crop.top - (bar ? crop.bar : 0),
            x + frame.width - crop.right, y + frame.height - crop.bottom];
        if (masked)
            masked.setShape(shape, radius, line, scale, radius);
        else
            effect.setShape(shape, radius, line, scale, radius, bar ? y + crop.top : null);
    }

    _clear(win) {
        const surface = this._surfaces.get(win);
        this._surfaces.delete(win);
        this._masked.get(win)?.destroy();
        this._masked.delete(win);
        surface?.disconnectObject(this);
        if (surface)
            this._containers.delete(surface);
        if (surface?.get_effect(EFFECT))
            surface.remove_effect_by_name(EFFECT);
    }
}
