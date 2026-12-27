// SPDX-License-Identifier: GPL-3.0-or-later

// The surface material: the wallpaper, blurred and tinted, drawn inside each
// card at the card's own screen position. Cards then look like frosted glass
// over the wallpaper. The image has the opacity theme.opacity in every pixel,
// so a card also shows a little of what is behind it. The tint is theme.tint
// in the dark style and theme.tintLight in the light style.
//
// The wallpaper file named in GSettings is decoded with GdkPixbuf at a quarter
// of the monitor size. The blurred copy is a small PNG in the cache directory
// that St scales up. There is one per monitor size, and a card shows the one
// of the monitor it is on: the picture of the primary monitor does not reach
// a card on another monitor, which would then have no fill at all. A
// wallpaper GdkPixbuf cannot read (an XML slideshow, for example) gives flat
// tinted cards.
//
// The PNG is named after what it is made from (the wallpaper file, its size
// and time, the monitor size and the theme values), so a login finds the one
// the last session made and decodes nothing: a decode takes 60 ms per
// monitor size for a 6016 x 3900 PNG (measured). With theme.tintStrength at
// 1 the picture would be the tint in every pixel, so none is made and the
// cards have that colour as their background.
//
// With theme.liveBlur the cards of the sidebar show the windows under them,
// blurred, over this picture, see lib/glass.js. With it off they are the
// flat tint, with no picture. Everything else that has the material (the
// launcher, the popups) shows the picture alone.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import GdkPixbuf from 'gi://GdkPixbuf';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isLight} from './config.js';
import {Glass, HAVE_GLASS, restingPosition} from './glass.js';
import {liveBlurOn} from './saver.js';
import {nativeObject} from './native.js';
import {privateFolder} from './private.js';

const BASE_DIVISOR = 4;   // the stored image is 1/4 of the monitor size
const CACHE_KEEP = 6;     // pictures kept in the cache that are not shown now

// ---- soft shadow ----
// St cuts a box-shadow off at its blur radius, where it still has 12% of its
// opacity (measured: a 0.45 shadow ends in a step of 0.054). A shadow with a
// small blur hides that. Around a popup, with a blur of 44px, the step shows
// as the straight edges of a second, larger rectangle. The shadow of a
// wrapper that sets -kelp-shadow-blur in the stylesheet is drawn here
// instead: a rounded rectangle blurred until it reaches zero, kept as nine
// textures (four corners, four edges one pixel thick, the middle) that are
// laid out around the wrapper.

const shadowCache = new Map();   // spec as text -> {pad, sliceX, sliceY, endX, endY, contents}
// The most textures kept: a card shorter than the textures are made for has
// textures of its own size, and one whose height eases passes through many
// sizes. The textures of the most recently used sizes are kept.
const SHADOW_CACHE_MAX = 48;
// The sizes a box that small gets textures for, in texels: its own size
// rounded up to a step. A card whose height eases in 25 frames then needs
// about a quarter as many, and the next time it eases they are there. The
// textures are squeezed into the box (SoftShadow), by at most
// SHADOW_SIZE_STEP - 1 texels of a hundred or more, which does not show.
const SHADOW_SIZE_STEP = 4;

/** Blur a row-major Float32Array with a box of the given odd width, along x or y. */
function boxBlur(src, size, width, vertical) {
    const dst = new Float32Array(src.length);
    const half = (width - 1) / 2;
    const step = vertical ? size : 1;
    const line = vertical ? 1 : size;
    for (let l = 0; l < size; l++) {
        const start = l * line;
        let sum = 0;
        for (let i = 0; i <= half && i < size; i++)
            sum += src[start + i * step];
        for (let i = 0; i < size; i++) {
            dst[start + i * step] = sum / width;
            const add = i + half + 1;
            const drop = i - half;
            if (add < size)
                sum += src[start + add * step];
            if (drop >= 0)
                sum -= src[start + drop * step];
        }
    }
    return dst;
}

/**
 * The smallest box side the nine textures of a shadow are made for: two
 * corners and the reach of the blur past each, plus one pixel.
 */
function shadowBody(radius, blur, y) {
    const sigma = Math.max(0.5, blur / 2);
    let width = Math.max(1, Math.round(Math.sqrt(4 * sigma * sigma + 1)));
    if (width % 2 === 0)
        width++;
    return 2 * (radius + 3 * (width - 1) / 2 + Math.abs(y)) + 1;
}

/**
 * The textures of one shadow. radius, blur and y are px, the corner radius
 * of the box, the blur radius and the distance the shadow is moved down, as
 * in a CSS box-shadow. The shadow is black at opacity alpha.
 *
 * boxW, boxH: the size of the box, given when it is smaller than the box
 * the textures are made for (shadowBody()). A box that small is drawn from
 * textures of its own size: squeezed corners would shrink the blur and
 * spread the dark middle out to the edges.
 *
 * pad: how far the shadow reaches past the box on every side.
 * sliceX, sliceY: the sides of a corner texture. Past them the shadow does
 * not change along the edge, so the edges and the middle can be stretched.
 */
function shadowTextures(radius, blur, y, alpha, boxW = 0, boxH = 0) {
    const key = [radius, blur, y, alpha, boxW, boxH].join(' ');
    let entry = shadowCache.get(key);
    if (entry) {
        // The most recently used last.
        shadowCache.delete(key);
        shadowCache.set(key, entry);
        return entry;
    }

    // Three box blurs of width w are close to a Gaussian with
    // sigma^2 = (w^2 - 1) / 4, and reach 3 (w - 1) / 2 pixels.
    const sigma = Math.max(0.5, blur / 2);
    let width = Math.max(1, Math.round(Math.sqrt(4 * sigma * sigma + 1)));
    if (width % 2 === 0)
        width++;
    const reach = 3 * (width - 1) / 2;
    const pad = reach + Math.abs(y);
    const body = shadowBody(radius, blur, y);
    const sizeX = 2 * pad + (boxW > 0 ? Math.min(boxW, body) : body);
    const sizeY = 2 * pad + (boxH > 0 ? Math.min(boxH, body) : body);
    // The blur runs over a square: boxBlur() takes one side.
    const size = Math.max(sizeX, sizeY);
    const r = Math.min(radius, (sizeX - 2 * pad) / 2, (sizeY - 2 * pad) / 2);

    let mask = new Float32Array(size * size);
    const x1 = pad, x2 = sizeX - pad, y1 = pad + y, y2 = sizeY - pad + y;
    for (let py = Math.max(0, y1); py < Math.min(sizeY, y2); py++) {
        for (let px = x1; px < x2; px++) {
            // Distance from the centre of the nearest corner circle.
            const dx = Math.max(x1 + r - (px + 0.5), px + 0.5 - (x2 - r), 0);
            const dy = Math.max(y1 + r - (py + 0.5), py + 0.5 - (y2 - r), 0);
            if (dx * dx + dy * dy <= r * r)
                mask[py * size + px] = 1;
        }
    }
    for (let i = 0; i < 3; i++)
        mask = boxBlur(boxBlur(mask, size, width, false), size, width, true);

    const context = global.stage.context.get_backend().get_cogl_context();
    const piece = (px, py, w, h) => {
        // Premultiplied black: only the alpha byte is not zero.
        const data = new Uint8Array(w * h * 4);
        for (let j = 0; j < h; j++) {
            for (let i = 0; i < w; i++)
                data[(j * w + i) * 4 + 3] = Math.round(255 * alpha * mask[(py + j) * size + px + i]);
        }
        const content = St.ImageContent.new_with_preferred_size(w, h);
        content.set_bytes(context, new GLib.Bytes(data),
            Cogl.PixelFormat.RGBA_8888_PRE, w, h, w * 4);
        return content;
    };
    // Corners of sliceX by sliceY, a middle row and column one pixel wide.
    const sx = Math.floor((sizeX - 1) / 2), sy = Math.floor((sizeY - 1) / 2);
    const fx = sx + 1, fy = sy + 1;
    const ex = sizeX - fx, ey = sizeY - fy;
    entry = {
        pad, sliceX: sx, sliceY: sy, endX: ex, endY: ey,
        // Rows of three, top to bottom.
        contents: [
            piece(0, 0, sx, sy), piece(sx, 0, 1, sy), piece(fx, 0, ex, sy),
            piece(0, sy, sx, 1), piece(sx, sy, 1, 1), piece(fx, sy, ex, 1),
            piece(0, fy, sx, ey), piece(sx, fy, 1, ey), piece(fx, fy, ex, ey),
        ],
    };
    shadowCache.set(key, entry);
    // A shadow that shows an entry keeps its textures.
    for (const old of shadowCache.keys()) {
        if (shadowCache.size <= SHADOW_CACHE_MAX)
            break;
        shadowCache.delete(old);
    }
    return entry;
}

/** The size in texels a box of b texels gets textures for, 0 for the shared ones. */
function ownSize(b, body) {
    const size = Math.max(1, Math.ceil(b / SHADOW_SIZE_STEP) * SHADOW_SIZE_STEP);
    return b < body && size < body ? size : 0;
}

const SoftShadow = GObject.registerClass(
class KelpSoftShadow extends Clutter.Actor {
    _init() {
        // The layout is native/layout.c when it is there, and
        // ScriptSliceLayout otherwise.
        const native = nativeObject('KelpSliceLayout');
        super._init({reactive: false, layout_manager: native ?? new ScriptSliceLayout()});
        this._layout = this.layout_manager;
        if (native)
            native.connect('fit', (_, ownW, ownH) => this._fitOwn(ownW, ownH));
        this._pieces = [];
        for (let i = 0; i < 9; i++) {
            const piece = new Clutter.Actor({reactive: false});
            piece.set_content_scaling_filters(
                Clutter.ScalingFilter.LINEAR, Clutter.ScalingFilter.LINEAR);
            this._pieces.push(piece);
            this.add_child(piece);
        }
        this.pad = 0;
    }

    /** Lengths in stage pixels. `texel` is the size of one texture pixel in them. */
    setSpec(radius, blur, y, alpha, texel) {
        this._spec = [
            Math.round(radius / texel), Math.round(blur / texel), Math.round(y / texel), alpha,
        ];
        this._texel = texel;
        this._body = shadowBody(...this._spec.slice(0, 3));
        const t = shadowTextures(...this._spec);
        this.pad = t.pad * texel;
        this._boxSize = null;
        this._use(t);
        this._layout.emit('spec', this.pad, texel, this._body);
        this.queue_relayout();
    }

    _use(t) {
        this._t = t;
        this._pieces.forEach((piece, i) => piece.set_content(t.contents[i]));
        this._layout.emit('slices', t.sliceX, t.sliceY, t.endX, t.endY);
    }

    /**
     * The textures for a box of w by h stage pixels (the box without the
     * pad): the shared ones, or for a box smaller than they are made for,
     * ones of its own size.
     */
    _fit(w, h) {
        const bw = Math.round(w / this._texel), bh = Math.round(h / this._texel);
        this._fitOwn(ownSize(bw, this._body), ownSize(bh, this._body));
    }

    /** ownW, ownH: the size of the box in texels where it is too small, else 0. */
    _fitOwn(ownW, ownH) {
        const key = `${ownW} ${ownH}`;
        if (key === this._boxSize)
            return;
        this._boxSize = key;
        this._use(shadowTextures(...this._spec, ownW, ownH));
    }
});

// The layout of a SoftShadow without the native module: nine pieces, three
// rows of three.
const ScriptSliceLayout = GObject.registerClass({
    Signals: {
        'spec': {param_types: [GObject.TYPE_DOUBLE, GObject.TYPE_DOUBLE, GObject.TYPE_DOUBLE]},
        'slices': {
            param_types: [GObject.TYPE_DOUBLE, GObject.TYPE_DOUBLE, GObject.TYPE_DOUBLE, GObject.TYPE_DOUBLE],
        },
    },
}, class KelpScriptSliceLayout extends Clutter.LayoutManager {
    vfunc_get_preferred_width() {
        return [0, 0];
    }

    vfunc_get_preferred_height() {
        return [0, 0];
    }

    vfunc_allocate(container) {
        const shadow = container;
        const box = container.get_allocation_box();
        const w = box.get_width();
        const h = box.get_height();
        if (shadow._spec)
            shadow._fit(w - 2 * shadow.pad, h - 2 * shadow.pad);
        const t = shadow._t;
        const texel = shadow._texel ?? 1;
        // Rounding can leave the box a pixel smaller than the textures.
        const scaleX = Math.min(1, w / ((t ? t.sliceX + 1 + t.endX : 0) * texel || w));
        const scaleY = Math.min(1, h / ((t ? t.sliceY + 1 + t.endY : 0) * texel || h));
        const lx = (t?.sliceX ?? 0) * texel * scaleX, rx = (t?.endX ?? 0) * texel * scaleX;
        const ty = (t?.sliceY ?? 0) * texel * scaleY, by = (t?.endY ?? 0) * texel * scaleY;
        const xs = [0, lx, w - rx, w];
        const ys = [0, ty, h - by, h];
        shadow._pieces.forEach((piece, i) => {
            const col = i % 3;
            const row = Math.floor(i / 3);
            piece.allocate(new Clutter.ActorBox({
                x1: xs[col], y1: ys[row], x2: xs[col + 1], y2: ys[row + 1],
            }));
        });
    }
});

// A container for one child, which always gets the whole content box. St.Bin
// gives a child that does not expand its natural size, and an expanding
// child would make the wrapper expand inside the sidebar's box layout.
//
// A style class that sets -kelp-shadow-blur gives the bin a soft shadow (see
// above) from -kelp-shadow-y, -kelp-shadow-color and its border-radius. The
// shadow is a second child, drawn under the content and allocated past the
// bin's own box, so it takes no room in the layout. St.Bin cannot hold it:
// an actor added to an St.Bin becomes its one child.
//
// A card of the sidebar has its material from a layer of lib/glass.js
// (setGlass). Only while that layer has none to show does such a card draw
// it as described next.
//
// setMaterial() makes the bin draw the material itself, for a child that
// is large and restyled often (the shell's popups). St draws a background
// image with rounded corners in software, at the size of the whole box:
// about 10 ms for the calendar popup on a 3840 px wide display. The shell
// restyles a popup every time it opens and closes (it gets and loses the
// :focus and :last-child pseudo classes), and St draws that image again
// each time. Here the material is seven pieces under the child: three
// rectangles, which St draws as plain textured quads, and the four
// corners, which are the only parts drawn in software and are one corner
// radius in size. Each piece gets its own background position from the
// backdrop, so together they show one picture.
export const ShadowBin = GObject.registerClass(
class KelpShadowBin extends St.Widget {
    _init(props = {}) {
        const {child = null, ...rest} = props;
        // The layout is native/layout.c when it is there, and
        // ScriptShadowLayout otherwise.
        const native = nativeObject('KelpShadowLayout');
        super._init({...rest, layout_manager: native ?? new ScriptShadowLayout()});
        this._layout = this.layout_manager;
        this._layout.connect('moved', () => this._glass?.moved());
        this._child = null;
        this._soft = null;
        this._pieces = null;
        this._backdrop = null;
        this._glass = null;        // the Glass that placed a layer here
        this._glassLayer = null;
        this._filmLayer = null;    // its layer for the material during a slide
        this.connect('style-changed', () => {
            // A card taken off the stage (the card of a monitor that went
            // away) has no theme node to read. St restyles it when it is
            // put on the stage again.
            if (!this.get_stage())
                return;
            this._syncSoftShadow();
            this._syncMaterial();
            this._syncGlass();
        });
        this.child = child;
    }

    /** Stop drawing the material under the child. */
    clearMaterial() {
        this._materialWanted = false;
        this._syncPieces();
    }

    /** Draw the material under the child, in pieces. The child has no background. */
    setMaterial(backdrop) {
        this._backdrop = backdrop;
        this._materialWanted = true;
        this._syncPieces();
    }

    /**
     * The pieces are there while the material is wanted and the film layer
     * does not draw it in their place: the picture has theme.opacity, and
     * two of them, one over the other, are a darker card.
     */
    _syncPieces() {
        const want = this._materialWanted === true && !this._filmLayer?.visible;
        if (want === (this._pieces !== null))
            return;
        if (!want) {
            for (const piece of this._pieces) {
                this._backdrop.detach(piece);
                piece.destroy();
            }
            this._pieces = null;
            this._layout.emit('pieces', 0, null, null, null, null, null, null, null);
            return;
        }
        this._pieces = [];
        for (let i = 0; i < 7; i++) {
            // Clipped: St lets a background image that is not repeated run
            // past the box of a node with no border and no colour.
            const piece = new St.Widget({reactive: false, clip_to_allocation: true});
            this._pieces.push(piece);
            // Under the child, and under the layers of the glass if
            // there are any.
            const over = this._filmLayer ?? this._glassLayer ?? this._child;
            if (over)
                this.insert_child_below(piece, over);
            else
                this.add_child(piece);
        }
        this._layout.emit('pieces', this._radius ?? 0, ...this._pieces);
        this._syncMaterial();
    }

    /**
     * The bin may have moved on the stage: give the pieces the part of the
     * picture that is behind them now. A piece asks for that itself when
     * its own box changes, and not when an actor above the bin moves it.
     * A bin that is not shown is skipped: its pieces are placed when they
     * are mapped (Backdrop.attach). Of 26 bins 3 are shown, and while the
     * sidebar moved the others took 2 to 3 ms of every frame.
     */
    followMaterial() {
        if (!this.mapped)
            return;
        for (const piece of this._pieces ?? [])
            this._backdrop.place(piece);
    }

    /**
     * Draw a layer of lib/glass.js under the child, over the whole box and
     * cut to the bin's corner radius. film: the layer that draws the
     * material in place of the pieces (Glass.createFilmLayer), under that
     * one and cut the same way.
     */
    setGlass(glass, layer, film = null) {
        this._glass = glass;
        this._glassLayer = layer;
        this._filmLayer = film;
        // While the bin or a parent fades, it is drawn into one picture
        // first and that is faded. Clutter fades each layer on its own
        // otherwise, and the material under the blurred windows shows
        // through them: a popup that opens or closes over a window was
        // lighter, in the colour of the wallpaper, than both the window
        // and the popup.
        this.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
        if (this._child)
            this.insert_child_below(layer, this._child);
        else
            this.add_child(layer);
        layer.connect('destroy', () => {
            this._glassLayer = null;
            this._syncRoles();
        });
        if (film) {
            this.insert_child_below(film, layer);
            film.connect('destroy', () => {
                this._filmLayer = null;
                this._syncRoles();
            });
            film.connect('notify::visible', () => this._syncPieces());
        }
        this._syncRoles();
        this._syncGlass();
    }

    _syncGlass() {
        // The theme node of an actor that is not on the stage is not final.
        if (!this.get_stage())
            return;
        const radius = this.get_theme_node().get_border_radius(St.Corner.TOPLEFT);
        this._glassLayer?.setRadius(radius);
        this._filmLayer?.setRadius(radius);
    }

    /**
     * The first four pieces are the corners, clockwise from the top left.
     * Each has the bin's radius on its one outer corner.
     */
    _syncMaterial() {
        if (!this._pieces || !this.get_stage())
            return;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const radius = this.get_theme_node().get_border_radius(St.Corner.TOPLEFT);
        if (radius !== this._radius) {
            this._radius = radius;
            this._layout.emit('pieces', radius, ...this._pieces);
        }
        const r = radius / scale;
        const corners = [`${r}px 0 0 0`, `0 ${r}px 0 0`, `0 0 ${r}px 0`, `0 0 0 ${r}px`];
        this._pieces.forEach((piece, i) =>
            this._backdrop.attach(piece, i < 4 ? `border-radius: ${corners[i]}; ` : '', true));
    }

    get child() {
        return this._child;
    }

    set child(actor) {
        this.set_child(actor);
    }

    /** The old child is taken out and not destroyed. */
    set_child(actor) {
        if (actor === this._child)
            return;
        if (this._child) {
            this._child.disconnectObject(this);
            this.remove_child(this._child);
        }
        this._child = actor ?? null;
        if (actor) {
            this.add_child(actor);
            actor.connectObject('destroy', () => {
                this._child = null;
                this._syncRoles();
            }, this);
        }
        this._syncRoles();
    }

    /** Tell the layout which actor is which. */
    _syncRoles() {
        this._layout.emit('roles', this._child, this._glassLayer, this._filmLayer, this._soft);
    }

    get_child() {
        return this._child;
    }

    _syncSoftShadow() {
        const node = this.get_theme_node();
        const [found, blur] = node.lookup_length('-kelp-shadow-blur', false);
        if (!found || blur <= 0) {
            this._soft?.destroy();
            this._soft = null;
            this._syncRoles();
            return;
        }
        const [, y] = node.lookup_length('-kelp-shadow-y', false);
        const [hasColor, color] = node.lookup_color('-kelp-shadow-color', false);
        const alpha = hasColor ? color.alpha / 255 : 0.4;
        const radius = node.get_border_radius(St.Corner.TOPLEFT);
        const spec = [radius, blur, y, alpha].join(' ');
        if (spec === this._softSpec && this._soft)
            return;
        this._softSpec = spec;
        if (!this._soft) {
            const soft = this._soft = new SoftShadow();
            // Destroyed with the bin, it goes before the glass layer, whose
            // handler gives the layout the actors that are left.
            soft.connect('destroy', () => {
                if (this._soft === soft)
                    this._soft = null;
            });
            this.insert_child_below(soft, null);
        }
        // Lengths from the theme are in stage pixels. One texture pixel is
        // one CSS pixel: the shadow has no detail that needs more.
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        try {
            this._soft.setSpec(radius, blur, y, alpha, scale);
        } catch (e) {
            console.warn(`kelpshell: soft shadow: ${e.message}`);
            this._soft.destroy();
            this._soft = null;
        }
        this._layout.emit('pad', this._soft?.pad ?? 0);
        this._syncRoles();
    }
});

// The layout of a ShadowBin without the native module. St gives it the
// content box of the bin.
const ScriptShadowLayout = GObject.registerClass({
    Signals: {
        'roles': {param_types: Array(4).fill(GObject.TYPE_OBJECT)},
        'pieces': {param_types: [GObject.TYPE_DOUBLE, ...Array(7).fill(GObject.TYPE_OBJECT)]},
        'pad': {param_types: [GObject.TYPE_DOUBLE]},
        'moved': {},
    },
}, class KelpScriptShadowLayout extends Clutter.LayoutManager {
    _init() {
        super._init();
        this._roles = {};
        this._pieces = null;
        this._radius = 0;
        this._pad = 0;
        this.connect('roles', (_, child, glass, film, soft) => {
            if (glass !== this._roles.glass)
                this._box = null;
            this._roles = {child, glass, film, soft};
            this.layout_changed();
        });
        this.connect('pieces', (_, radius, ...pieces) => {
            this._radius = radius;
            this._pieces = pieces[0] ? pieces : null;
            this.layout_changed();
        });
        this.connect('pad', (_, pad) => {
            this._pad = pad;
            this.layout_changed();
        });
    }

    vfunc_get_preferred_width(container, forHeight) {
        const child = this._roles.child;
        return child?.visible ? child.get_preferred_width(forHeight) : [0, 0];
    }

    vfunc_get_preferred_height(container, forWidth) {
        const child = this._roles.child;
        return child?.visible ? child.get_preferred_height(forWidth) : [0, 0];
    }

    vfunc_allocate(container, content) {
        const {child, glass, film, soft} = this._roles;
        const box = container.get_allocation_box();
        child?.allocate(content);
        const w = box.get_width();
        const h = box.get_height();
        if (this._pieces) {
            const r = Math.min(this._radius, Math.floor(w / 2), Math.floor(h / 2));
            const boxes = [
                [0, 0, r, r], [w - r, 0, w, r], [w - r, h - r, w, h], [0, h - r, r, h],
                [r, 0, w - r, r], [0, r, w, h - r], [r, h - r, w - r, h],
            ];
            this._pieces.forEach((piece, i) => {
                const [x1, y1, x2, y2] = boxes[i];
                piece.allocate(new Clutter.ActorBox({x1, y1, x2, y2}));
            });
        }
        if (glass) {
            const whole = new Clutter.ActorBox({x1: 0, y1: 0, x2: w, y2: h});
            glass.allocate(whole);
            film?.allocate(whole);
            // The bin may have moved on the stage with its size unchanged.
            // A move of an actor above it is followed by the glass itself
            // (Glass._watchAbove).
            const key = `${box.x1},${box.y1},${box.x2},${box.y2}`;
            if (key !== this._box) {
                this._box = key;
                this.emit('moved');
            }
        }
        if (soft) {
            const pad = this._pad;
            soft.allocate(new Clutter.ActorBox({x1: -pad, y1: -pad, x2: w + pad, y2: h + pad}));
        }
    }
});

/** The grey of 0xrrggbb, from 0 to 255. */
function grey(rgb) {
    return 0.30 * (rgb >> 16) + 0.59 * ((rgb >> 8) & 255) + 0.11 * (rgb & 255);
}

function parseColor(hex, fallback) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
    return m ? parseInt(m[1], 16) : fallback;
}

/** The tint of the current style, as 0xrrggbb. */
export function themeTint(config) {
    const theme = config.values.theme;
    return isLight()
        ? parseColor(theme.tintLight, 0xe8eaee)
        : parseColor(theme.tint, 0x16181d);
}

export class Backdrop {
    /**
     * live: false keeps the live blur off whatever theme.liveBlur says. The
     * lock screen has no windows to blur (lib/lockscreen.js).
     */
    constructor(config, {live = true} = {}) {
        this._config = config;
        this._liveAllowed = live;
        this._listeners = new Set();
        this._attached = new Map();   // actor -> {base, laterId}
        this._serial = 0;
        this._images = [];            // one per monitor: {x, y, width, height, path, url}
        this.glass = new Glass();
        this._live = new WeakSet();   // attached actors with a layer of the glass under them
        this._liveBins = new Set();   // the ShadowBins with such a layer
        this._filled = new WeakSet(); // of those, the ones that draw the material without the glass too
        this._dir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'kelpshell']);
    }

    enable() {
        privateFolder(this._dir);
        this._bgSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._ifaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._bgSettings.connectObject('changed', () => this.refreshSoon(1500), this);
        // The stylesheet changes at once with the colour scheme, so the
        // material follows without the wait.
        this._ifaceSettings.connectObject('changed::color-scheme', () => this.refreshSoon(50), this);
        // The pictures that are in the cache go to the new places of the
        // monitors in the same frame, see _place(). The ones that have to
        // be made wait until the monitors have stopped changing.
        Main.layoutManager.connectObject(
            'monitors-changed', () => {
                this._place();
                this.refreshSoon(800);
            },
            this);
        if (this._liveAllowed) {
            this.glass.enable();
            this.glass.onPlaced = () => {
                for (const bin of this._liveBins)
                    bin.followMaterial();
            };
        }
        this._syncGlass();
        this.refreshSoon(50);
    }

    /**
     * keep: the actors keep the material they were given, for a lock
     * screen that is still on the screen while it moves away.
     */
    disable(keep = false) {
        if (this._refreshId)
            GLib.source_remove(this._refreshId);
        this._refreshId = 0;
        this._serial++;
        this._bgSettings.disconnectObject(this);
        this._ifaceSettings.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        for (const actor of [...this._attached.keys()]) {
            if (keep)
                this._forget(actor);
            else
                this.detach(actor);
        }
        if (this._liveAllowed) {
            this.glass.onPlaced = null;
            this.glass.disable();
        }
        this._listeners.clear();
        shadowCache.clear();
        // The pictures stay in the cache for the next start.
        this._images = [];
    }

    onChanged(fn) {
        this._listeners.add(fn);
    }

    refreshSoon(ms) {
        if (this._refreshId)
            GLib.source_remove(this._refreshId);
        this._refreshId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._refreshId = 0;
            this.refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Turn the live blur on or off and give it the look of the material. */
    _syncGlass() {
        const theme = this._config.values.theme;
        const number = (v, low, high, fallback) =>
            Number.isFinite(Number(v)) ? Math.max(low, Math.min(high, Number(v))) : fallback;
        this.glass.setLook(this._tint(),
            number(theme.liveBlurTint, 0, 1, 0.7),
            number(theme.saturation, 0, 4, 1));
        const was = this.glass.active;
        this.glass.setActive(this._liveAllowed && liveBlurOn(this._config.values));
        if (this.glass.active !== was) {
            for (const bin of this._liveBins)
                this._syncLiveBin(bin);
            for (const actor of this._attached.keys())
                this._apply(actor);
        }
    }

    /**
     * With the glass, a card's surface has no background: the bin draws
     * the material, by a layer of the glass where the monitor has a
     * picture and in pieces where it has none, and the layer of the
     * blurred windows lies on it, under the surface. Without the glass the
     * surface draws the material itself.
     */
    _syncLiveBin(bin) {
        if (this.glass.active || this._filled.has(bin))
            bin.setMaterial(this);
        else
            bin.clearMaterial();
    }

    /**
     * Make bin show the windows under it, blurred, while theme.liveBlur is
     * on. Every surface with the material gets it through here, by wrap(),
     * under() or fill(): a surface that shows the picture of the wallpaper
     * alone looks like a hole in a window it lies over. over: the actor
     * that would draw the material itself, or null. apart: see
     * Glass.createLayer().
     */
    _makeLive(bin, over = null, apart = false) {
        if (!this._liveAllowed)
            return;
        bin.setGlass(this.glass, this.glass.createLayer(null, 0, apart), this.glass.createFilmLayer());
        if (over)
            this._live.add(over);
        this._liveBins.add(bin);
        bin.connect('destroy', () => this._liveBins.delete(bin));
        this._syncLiveBin(bin);
    }

    async refresh() {
        // One that was asked for with refreshSoon() would make the same
        // picture again: enable() asks for one, and the lock screen calls
        // this right after it.
        if (this._refreshId)
            GLib.source_remove(this._refreshId);
        this._refreshId = 0;
        this._syncGlass();
        const serial = ++this._serial;
        const monitors = Main.layoutManager.monitors;
        if (monitors.length === 0)
            return;
        const plan = this._plan(monitors);
        const missing = [...new Set(plan.map(entry => entry.size))]
            .filter(size => size.cached && !size.path);
        // With every picture in the cache this is all of it. With one to
        // make, the others are shown now only when the monitors are not
        // where the pictures on the screen are: after a change of the
        // wallpaper the old pictures stay until the new ones are made.
        if (missing.length === 0 || this._moved(monitors))
            this._show(plan);
        if (missing.length === 0) {
            this._prune(new Set(this._images.map(i => i.path)));
            return;
        }
        for (const size of missing) {
            try {
                // One at a time: a newer refresh ends this one between two
                // pictures.
                // eslint-disable-next-line no-await-in-loop
                const pixbuf = await this._loadWallpaper(size.w, size.h);
                if (serial === this._serial)
                    size.path = this._render(pixbuf, size.w, size.h, size.cached);
            } catch (e) {
                console.warn(`kelpshell: backdrop: ${e.message}`);
            }
            // A newer refresh has started: it makes its own files.
            if (serial !== this._serial)
                return;
        }
        this._show(plan);
        this._prune(new Set(this._images.map(i => i.path)));
    }

    /**
     * What each monitor shows, from the cache alone: [{monitor, size}], one
     * size per "width x height" with {w, h, cached, path}. cached is the
     * file the picture is kept in, null for the flat tint. path is that
     * file when it is there, and null when it has to be made.
     */
    _plan(monitors) {
        const sizes = new Map();
        // The tint in every pixel: the cards take it as a colour.
        const flat = Number(this._config.values.theme.tintStrength) >= 1;
        return monitors.map(monitor => {
            const key = `${monitor.width}x${monitor.height}`;
            if (!sizes.has(key)) {
                const size = {
                    w: Math.max(16, Math.round(monitor.width / BASE_DIVISOR)),
                    h: Math.max(16, Math.round(monitor.height / BASE_DIVISOR)),
                    cached: null,
                    path: null,
                };
                try {
                    size.cached = flat ? null : this._cachePath(size.w, size.h);
                    if (size.cached && GLib.file_test(size.cached, GLib.FileTest.EXISTS))
                        size.path = size.cached;
                } catch (e) {
                    console.warn(`kelpshell: backdrop: ${e.message}`);
                }
                sizes.set(key, size);
            }
            return {monitor, size: sizes.get(key)};
        });
    }

    /** Put the pictures of a plan on the screen. */
    _show(plan) {
        this._images = plan.map(({monitor, size}) => ({
            x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height,
            path: size.path, url: size.path ? GLib.filename_to_uri(size.path, null) : null,
        }));
        // The glass draws the pictures in the cards of the sidebar.
        if (this._liveAllowed)
            this.glass.setMaterial(this._images);
        for (const actor of this._attached.keys())
            this._apply(actor);
        for (const fn of this._listeners)
            fn();
    }

    /** True when the pictures on the screen are not at the places of these monitors. */
    _moved(monitors) {
        return monitors.length !== this._images.length || monitors.some((m, i) => {
            const image = this._images[i];
            return image.x !== m.x || image.y !== m.y ||
                image.width !== m.width || image.height !== m.height;
        });
    }

    /**
     * The monitors have changed: every picture that is in the cache goes to
     * the place its monitor has now, and a monitor whose picture has to be
     * made shows the flat tint until refresh() has made it.
     *
     * refresh() runs 800 ms later. With the pictures left where they were
     * for that time and the external monitor unplugged, the laptop panel
     * would show the top left 1440 x 960 of the external monitor's 2560 x
     * 1440 picture, 1.78 times too large, and then its own.
     */
    _place() {
        const monitors = Main.layoutManager.monitors;
        if (monitors.length === 0)
            return;
        // A refresh that is making pictures now would put them at the
        // places the monitors had when it started.
        this._serial++;
        this._show(this._plan(monitors));
    }

    /** Whether the picture of this monitor, at the place and of the size it has now, was made. */
    hasPictureOn(monitor) {
        return this._images.some(i => i.url && i.x === monitor.x && i.y === monitor.y &&
            i.width === monitor.width && i.height === monitor.height);
    }

    /**
     * The file a picture of w x h is kept in, named after everything it is
     * made from. Throws when there is no wallpaper file to read.
     */
    _cachePath(w, h) {
        const path = this._wallpaperPath();
        if (!path)
            throw new Error('no wallpaper image');
        const info = Gio.File.new_for_path(path).query_info(
            'time::modified,standard::size', Gio.FileQueryInfoFlags.NONE, null);
        const theme = this._config.values.theme;
        const key = [
            path, info.get_attribute_uint64('time::modified'), info.get_size(), w, h,
            this._bgSettings.get_string('picture-options'),
            theme.saturation, theme.blur, theme.tintStrength, this._tint(), this._opacity(),
            theme.curve ?? 1, 'light-mix',
        ].join('|');
        const sum = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, key, -1);
        return GLib.build_filenamev([this._dir, `backdrop-${sum}.png`]);
    }

    /**
     * Delete the pictures in the cache that are not in keep, but for the
     * CACHE_KEEP newest: those of the other colour scheme and of a monitor
     * that is not connected now are found again without a decode.
     */
    _prune(keep) {
        let entries = [];
        try {
            const dir = Gio.File.new_for_path(this._dir);
            const list = dir.enumerate_children(
                'standard::name,time::modified', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = list.next_file(null))) {
                const name = info.get_name();
                if (!name.startsWith('backdrop-') || !name.endsWith('.png'))
                    continue;
                entries.push({
                    path: GLib.build_filenamev([this._dir, name]),
                    time: info.get_attribute_uint64('time::modified'),
                    // Not a name _cachePath() gives: it is never asked for.
                    old: !/^backdrop-[0-9a-f]{32}\.png$/.test(name),
                });
            }
            list.close(null);
        } catch {
            return;
        }
        entries = entries.filter(e => !keep.has(e.path)).sort((a, b) => b.time - a.time);
        entries.forEach((e, i) => {
            if (e.old || i >= CACHE_KEEP)
                this._removeFile(e.path);
        });
    }

    /** The wallpaper file for the current colour scheme, or null. */
    _wallpaperPath() {
        const dark = this._ifaceSettings.get_string('color-scheme') === 'prefer-dark';
        const uri = this._bgSettings.get_string(dark ? 'picture-uri-dark' : 'picture-uri') ||
            this._bgSettings.get_string('picture-uri');
        if (!uri || this._bgSettings.get_string('picture-options') === 'none')
            return null;
        const file = uri.includes('://') ? Gio.File.new_for_uri(uri) : Gio.File.new_for_path(uri);
        return file.get_path();
    }

    /**
     * Load the wallpaper scaled and cropped to w x h, decoding off the main
     * thread.
     *
     * The size of the file is asked for off the main thread too. gdk-pixbuf
     * 2.44 starts a loader process for that, and get_file_info() waits for
     * it: 135 to 280 ms in which the shell draws nothing, for a 6016 x 3900
     * PNG (measured).
     */
    async _loadWallpaper(w, h) {
        const path = this._wallpaperPath();
        if (!path)
            throw new Error('no wallpaper image');
        const [format, iw, ih] = await new Promise((resolve, reject) => {
            GdkPixbuf.Pixbuf.get_file_info_async(path, null, (_source, result) => {
                try {
                    resolve(GdkPixbuf.Pixbuf.get_file_info_finish(result));
                } catch (e) {
                    reject(e);
                }
            });
        });
        if (!format || iw <= 0 || ih <= 0)
            throw new Error(`cannot read ${path}`);
        // Cover the monitor, as the default "zoom" picture option does.
        const stretched = this._bgSettings.get_string('picture-options') === 'stretched';
        const k = Math.max(w / iw, h / ih);
        const sw = stretched ? w : Math.max(w, Math.ceil(iw * k));
        const sh = stretched ? h : Math.max(h, Math.ceil(ih * k));
        return new Promise((resolve, reject) => {
            const stream = Gio.File.new_for_path(path).read(null);
            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, sw, sh, false, null,
                (_source, result) => {
                    try {
                        const pb = GdkPixbuf.Pixbuf.new_from_stream_finish(result);
                        resolve(pb.new_subpixbuf(
                            Math.floor((pb.get_width() - w) / 2),
                            Math.floor((pb.get_height() - h) / 2), w, h).copy());
                    } catch (e) {
                        reject(e);
                    } finally {
                        // Also after a file that is no picture.
                        stream.close_async(GLib.PRIORITY_LOW, null, null);
                    }
                });
        });
    }

    /** path: the file the picture is written to. */
    _render(pb, w, h, path) {
        const theme = this._config.values.theme;

        if (theme.saturation !== 1)
            pb.saturate_and_pixelate(pb, theme.saturation, false);

        // Blur: halve the size several times, then double it back. Each
        // bilinear step averages neighbours, which approximates a wide blur.
        const sizes = [];
        let cw = w, ch = h;
        const passes = Math.max(0, Math.min(6, Math.round(theme.blur)));
        for (let i = 0; i < passes && cw > 8 && ch > 8; i++) {
            sizes.push([cw, ch]);
            cw = Math.max(4, cw >> 1);
            ch = Math.max(4, ch >> 1);
            pb = pb.scale_simple(cw, ch, GdkPixbuf.InterpType.BILINEAR);
        }
        // theme.curve, which only the lock screen sets (lib/lockscreen.js):
        // every channel to that power. On the smallest picture of the blur,
        // 80 x 45 pixels for a 2560 x 1440 monitor after 5 passes.
        const curve = Number(theme.curve);
        if (Number.isFinite(curve) && curve > 0 && curve !== 1)
            pb = this._curve(pb, curve);
        // Under a light tint the lightness of the wallpaper is taken
        // around mid grey and not around the tint: a part of it lighter
        // than mid grey makes the card lighter and a darker part makes it
        // darker, by as much as the wallpaper makes the dark cards lighter,
        // so the light cards show as much of it. Mixed toward the tint as
        // it is, a wallpaper of any lightness below the tint's darkened
        // every light card. The tint is mixed in here, on the smallest
        // picture, and not after: a raised pixel would be cut at white and
        // lose its colour, where the card, which is mostly the tint, has
        // room for it.
        const tint = this._tint();
        const strength = Math.max(0, Math.min(1, theme.tintStrength));
        const light = grey(tint) > 127.5;
        if (light)
            pb = this._lightMix(pb, tint, strength);
        while (sizes.length) {
            const [pw, ph] = sizes.pop();
            pb = pb.scale_simple(pw, ph, GdkPixbuf.InterpType.HYPER);
        }

        if (!light) {
            pb = pb.composite_color_simple(w, h, GdkPixbuf.InterpType.BILINEAR,
                Math.round(255 * (1 - strength)), 64, tint, tint);
        }

        const opacity = this._opacity();
        if (opacity < 1) {
            const clear = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, w, h);
            clear.fill(0x00000000);
            pb.composite(clear, 0, 0, w, h, 0, 0, 1, 1,
                GdkPixbuf.InterpType.NEAREST, Math.round(255 * opacity));
            pb = clear;
        }

        // Under another name first: a start that finds the file reads all of it.
        const part = `${path}.${GLib.get_monotonic_time()}.part`;
        pb.savev(part, 'png', [], []);
        if (GLib.rename(part, path) !== 0) {
            GLib.unlink(part);
            throw new Error(`cannot write ${path}`);
        }
        return path;
    }

    /**
     * pb mixed toward tint (0xrrggbb) by strength, with the grey of each
     * pixel (the weights of gdk_pixbuf_saturate_and_pixelate()) first
     * raised by the tint's less 128. A result that would pass 0 or 255 is
     * brought toward its grey until it fits, as the luminosity blend mode
     * of CSS does, so that it keeps its grey.
     */
    _lightMix(pb, tint, strength) {
        const pixels = pb.get_pixels();
        const channels = pb.get_n_channels();
        const stride = pb.get_rowstride();
        const width = pb.get_width();
        const height = pb.get_height();
        const t = [tint >> 16, (tint >> 8) & 255, tint & 255];
        const shift = grey(tint) - 128;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const at = y * stride + x * channels;
                const c = [0, 1, 2].map(i => t[i] * strength + (pixels[at + i] + shift) * (1 - strength));
                const l = Math.max(0, Math.min(255, 0.30 * c[0] + 0.59 * c[1] + 0.11 * c[2]));
                const hi = Math.max(...c), lo = Math.min(...c);
                let scale = 1;
                if (hi > 255)
                    scale = (255 - l) / (hi - l);
                else if (lo < 0)
                    scale = l / (l - lo);
                for (let i = 0; i < 3; i++)
                    pixels[at + i] = Math.max(0, Math.min(255, Math.round(l + (c[i] - l) * scale)));
            }
        }
        return GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(pixels),
            GdkPixbuf.Colorspace.RGB, pb.get_has_alpha(), 8, width, height, stride);
    }

    /**
     * pb with every colour channel, from 0 to 1, raised to the power
     * curve. Above 1 this darkens a colour and leaves its strongest channel
     * nearly as it is, so an orange gets deeper and does not turn brown,
     * which it does when it is mixed toward a dark tint.
     */
    _curve(pb, curve) {
        const table = new Uint8Array(256);
        for (let v = 0; v < 256; v++)
            table[v] = Math.round(255 * (v / 255) ** curve);
        const pixels = pb.get_pixels();
        const channels = pb.get_n_channels();
        const stride = pb.get_rowstride();
        const width = pb.get_width();
        const height = pb.get_height();
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const at = y * stride + x * channels;
                pixels[at] = table[pixels[at]];
                pixels[at + 1] = table[pixels[at + 1]];
                pixels[at + 2] = table[pixels[at + 2]];
            }
        }
        return GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(pixels),
            GdkPixbuf.Colorspace.RGB, pb.get_has_alpha(), 8, width, height, stride);
    }

    /** The tint of the current style, as 0xrrggbb. */
    _tint() {
        return themeTint(this._config);
    }

    _opacity() {
        const o = Number(this._config.values.theme.opacity);
        return Number.isFinite(o) ? Math.max(0.3, Math.min(1, o)) : 1;
    }

    /** The tint at the opacity of the cards, for a card without the image. */
    _flat() {
        const t = this._tint();
        return `background-color: rgba(${t >> 16}, ${(t >> 8) & 255}, ${t & 255}, ${this._opacity()});`;
    }

    /**
     * Whether a card of the sidebar is the flat tint in place of the
     * picture. With theme.liveBlur off the windows run on under the cards,
     * darkened and sharp (lib/edgefade.js), and a card with the picture
     * shows the colours of the wallpaper over a window.
     *
     * The tint has theme.opacity. At 0.7, the strength it has over the
     * blur, the text of a white window is 57 levels of 255 darker than
     * its page under the text of the card. At 0.95 it is 10.
     */
    _plain() {
        return HAVE_GLASS && this._liveAllowed &&
            !liveBlurOn(this._config.values);
    }

    _removeFile(path) {
        if (path)
            GLib.unlink(path);
    }

    /**
     * Keep actor's inline style showing the material at its screen position.
     * baseStyle is extra inline CSS kept in front of the generated part.
     * later: an actor already attached gets its new style before the next
     * frame, not now. A caller in a handler of 'style-changed' asks for
     * that: the position is read from the allocations, and reading one
     * while the restyle has the layout out of date lays the whole stage
     * out again, once for each actor.
     */
    attach(actor, baseStyle = '', later = false) {
        if (this._attached.has(actor)) {
            this._attached.get(actor).base = baseStyle;
            if (later)
                this._queue(actor);
            else
                this._apply(actor);
            return;
        }
        this._attached.set(actor, {base: baseStyle, laterId: 0, last: null});
        actor.connectObject(
            'notify::allocation', () => this._queue(actor),
            'notify::mapped', () => this._queue(actor),
            'destroy', () => this._forget(actor),
            this);
        this._queue(actor);
    }

    /**
     * Stop drawing the material on an actor. The style it was given goes
     * with it: an actor of the shell (a notification banner, a row of the
     * lock screen) is then drawn by the shell's stylesheet again.
     */
    detach(actor) {
        if (this._forget(actor)?.last)
            actor.style = null;
    }

    /** Returns what was kept for the actor, or null if it was not attached. */
    _forget(actor) {
        const state = this._attached.get(actor);
        if (!state)
            return null;
        if (state.laterId)
            global.compositor.get_laters().remove(state.laterId);
        actor.disconnectObject(this);
        this._attached.delete(actor);
        return state;
    }

    /**
     * Give surface the material and return an actor that holds it and draws
     * its drop shadow. St builds a box-shadow from the node's own background,
     * and for a node with a background image and rounded corners it paints a
     * hard-edged copy of the image where the blurred shadow belongs. The
     * wrapper has a flat background, which St shadows correctly.
     *
     * With theme.liveBlur the surface shows the windows under it, blurred,
     * over the picture of the wallpaper. apart: the surface floats over
     * the windows, as a popup or a menu does, and is not a card of the
     * sidebar (Glass.createLayer). A surface with a shadow of its own
     * floats.
     */
    wrap(surface, shadowClass = '', props = {}, apart = shadowClass !== '') {
        const outer = new ShadowBin({
            style_class: `kelp-shadow ${shadowClass}`.trim(),
            child: surface,
            ...props,
        });
        this._makeLive(outer, surface, apart);
        this.attach(surface);
        return outer;
    }

    /**
     * The same for a surface that cannot be wrapped, because the shell
     * owns it and lays it out: a notification banner, the panel of the
     * screenshot UI. Returns the actor that draws its shadow and, with
     * theme.liveBlur, its material. The caller puts it under the surface
     * and keeps it on the surface's place. baseStyle: as for attach().
     */
    under(actor, shadowClass = '', props = {}, baseStyle = '') {
        const bin = new ShadowBin({
            style_class: `kelp-shadow ${shadowClass}`.trim(),
            ...props,
        });
        this._makeLive(bin, actor, true);
        this.attach(actor, baseStyle);
        return bin;
    }

    /**
     * Make a ShadowBin draw the material under its child, for a child
     * that has no background of its own (ShadowBin.setMaterial): the
     * shell's menus, popups and dialogs.
     */
    fill(bin) {
        this._filled.add(bin);
        bin.setMaterial(this);
        this._makeLive(bin, null, true);
    }

    /** Recompute an attached actor's material after it has moved. */
    update(actor) {
        this._queue(actor);
    }

    /** The same now, for a caller that runs before a frame is drawn. */
    place(actor) {
        this._apply(actor);
    }

    _queue(actor) {
        const state = this._attached.get(actor);
        if (!state || state.laterId)
            return;
        state.laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            state.laterId = 0;
            this._apply(actor);
            return GLib.SOURCE_REMOVE;
        });
    }

    _apply(actor) {
        const state = this._attached.get(actor);
        if (!state)
            return;
        const style = `${state.base}${this.styleAt(actor)}`;
        if (style !== state.last) {
            state.last = style;
            actor.style = style;
        }
    }

    /** CSS background declarations for an actor at its current stage position. */
    styleAt(actor) {
        // The bin the actor is in draws the material.
        if (this.glass.active && this._live.has(actor))
            return 'background-color: transparent;';
        // Without the live blur a surface that floats over the windows is
        // the flat tint, as the cards are: the picture of the wallpaper
        // over a white window was a hole in it. The pieces of a bin of
        // fill() (an OSD, a menu, a dialog) are such a surface too.
        if (this._plain() && (this._live.has(actor) || this._filled.has(actor.get_parent())))
            return this._flat();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // An actor that has never been allocated reports an infinite box.
        const [x, y] = restingPosition(actor);
        if (!Number.isFinite(x) || !Number.isFinite(y))
            return this._flat();
        // The picture of the monitor the middle of the actor is on.
        const [width, height] = actor.get_allocation_box().get_size();
        const cx = x + width / 2;
        const cy = y + height / 2;
        const m = this._images.find(i =>
            cx >= i.x && cx < i.x + i.width && cy >= i.y && cy < i.y + i.height) ?? this._images[0];
        if (!m?.url)
            return this._flat();
        const px = v => Math.round(v / scale);
        return `background-image: url("${m.url}"); ` +
            `background-size: ${px(m.width)}px ${px(m.height)}px; ` +
            `background-position: ${px(m.x - x)}px ${px(m.y - y)}px; ` +
            'background-repeat: no-repeat; ' +
            // No colour under the image: it would make the card opaque.
            // The shell theme gives its popups and banners one.
            'background-color: transparent;';
    }
}
