// SPDX-License-Identifier: GPL-3.0-or-later

// The fingerprint of the lock screen and the authentication prompt, drawn
// here with Cairo: the ridges of Adwaita's fingerprint icon, each one a
// line with round ends. Drawn as lines, each ridge can be drawn along its
// length, which is what the motions are made of:
//
//   - it comes: the ridges show faint at once (GHOST of the colour), and
//     each is drawn over its faint copy, from the core outwards, one ring
//     after the other (DRAW_MS each, STAGGER_MS apart),
//   - a finger that does not match: the ridges turn red, what the
//     fingerprint is in shakes as the fields of macOS do, and the ridges
//     are drawn again over the red, which fades,
//   - a match: the ridges fade, a disc of -kelp-done-color grows in their
//     place, a little past its size and back, and a check mark of
//     -kelp-check-color is drawn on it, over DONE_MS,
//   - it goes: it fades out.
//
// The colours are the node's: color for the ridges, -kelp-fail-color for a
// miss, -kelp-done-color and -kelp-check-color for a match, and -kelp-shadow-color, if it has
// one, for a soft shadow under what is drawn (see the stylesheet). Its size
// is its width and height, less ROOM on each side.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

// The ridges, in a box of 1 by 1, as lines through points: the middle
// lines of Adwaita's auth-fingerprint-symbolic, whose box is 16 by 16 and
// whose lines are 2 wide with round ends. Clock degrees: 0 is the top, and
// they turn clockwise.
const BOX = 16;
const MIDDLE = [8, 7];

function at(x, y) {
    return [x / BOX, y / BOX];
}

function arc(r, from, to) {
    const points = [];
    const n = Math.max(4, Math.ceil(Math.abs(to - from) / 6));
    for (let i = 0; i <= n; i++) {
        const a = (from + (to - from) * i / n) * Math.PI / 180;
        points.push(at(MIDDLE[0] + r * Math.sin(a), MIDDLE[1] - r * Math.cos(a)));
    }
    return points;
}

// [ring, points]: the ring says when a ridge is drawn, the core first.
const RIDGES = [
    [0, [at(8, 7), at(8, 12), at(8.14, 13.3), at(8.5, 14.3), at(9, 15)]],
    [1, [at(5, 8), ...arc(3, -90, 90), at(11, 12), at(11.1, 12.6), at(11.4, 13.1), at(12, 13.7)]],
    [1, [at(5, 11), at(5, 14)]],
    [2, [...arc(6, -58, -90), at(2, 12.06)]],
    [2, [...arc(6, -29, 90), at(14, 8)]],
    [2, [at(14, 11), at(14, 11.01)]],
].map(([ring, points]) => {
    const lengths = [0];
    for (let i = 1; i < points.length; i++) {
        const [ax, ay] = points[i - 1], [bx, by] = points[i];
        lengths.push(lengths[i - 1] + Math.hypot(bx - ax, by - ay));
    }
    return {ring, points, lengths};
});

// The width of a ridge, as a share of the size, and at least this many px.
const WIDTH = 0.125;
const MIN_WIDTH = 1.5;
// The faint copy under the ridges that are not drawn yet.
const GHOST = 0.2;
// The shadow: this much wider than a ridge on each side, and this far down,
// in px.
const SHADOW_SPREAD = 1;
const SHADOW_DROP = 1;
// px left free on each side for the shadow and for the disc past its size:
// nothing is drawn outside the actor. The stylesheet counts it in.
const ROOM = 4;

// ms of the motions. A ridge is drawn in DRAW_MS, and each ring starts
// STAGGER_MS after the one inside it.
const TRACE = {draw: 520, stagger: 70};
const RETRACE = {draw: 380, stagger: 50};
const FADE_MS = 180;
// The red fades over this, from the miss.
const FAIL_FADE_MS = 900;
// The shake: SHAKES turns of SHAKE_PX, dying away, over SHAKE_MS.
const SHAKE_MS = 420;
const SHAKES = 3;
const SHAKE_PX = 6;
// The match, in shares of DONE_MS: the ridges fade over the first RIDGES_OUT,
// the disc grows from DISC_AT over DISC, the check is drawn from CHECK_AT
// over CHECK.
export const DONE_MS = 480;
const RIDGES_OUT = 0.4;
const DISC_AT = 0.05;
const DISC = 0.5;
const CHECK_AT = 0.35;
const CHECK = 0.5;
// The check mark, in the box of 1 by 1, and its width.
const CHECK_POINTS = [[0.31, 0.52], [0.44, 0.65], [0.70, 0.38]];
const CHECK_WIDTH = 0.085;

function easeOut(t) {
    return 1 - (1 - t) ** 3;
}

// Past 1 and back, for the disc.
function easeOutBack(t) {
    const c = 1.6;
    return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2;
}

function clamp(t) {
    return Math.max(0, Math.min(1, t));
}

function animated() {
    return St.Settings.get().enable_animations;
}

/** The ridge drawn from its start to the share f of its length. */
function strokeRidge(cr, ridge, f) {
    const {points, lengths} = ridge;
    const end = lengths[lengths.length - 1] * f;
    cr.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) {
        if (lengths[i] <= end) {
            cr.lineTo(points[i][0], points[i][1]);
            continue;
        }
        const t = (end - lengths[i - 1]) / (lengths[i] - lengths[i - 1]);
        const [ax, ay] = points[i - 1], [bx, by] = points[i];
        cr.lineTo(ax + (bx - ax) * t, ay + (by - ay) * t);
        break;
    }
}

function color(node, name, fallback) {
    const [found, c] = node.lookup_color(name, false);
    return found ? c : fallback;
}

/**
 * The fingerprint. Its opacity is its own: it is laid out whether it is
 * shown or not, so that what is beside it does not move. shake: the actor
 * that shakes for a finger that does not match, itself by default.
 */
export const FingerprintIcon = GObject.registerClass(
class KelpFingerprintIcon extends St.DrawingArea {
    _init({shake = null, ...params} = {}) {
        super._init({...params, opacity: 0});
        this.shown = false;
        this._shake = shake;
        // What is drawn over the faint ridges, the first under the others:
        // {color: 'ridge' | 'fail' | 'done', start (µs), draw, stagger,
        // fade: ms over which it goes from its start, or 0}.
        this._layers = [];
        this._shakeStart = 0;
        this._doneStart = 0;
        this._timeline = null;
        this.connect('destroy', () => this._stop());
    }

    /** It comes, drawn in, or goes, fading out. */
    setShown(shown) {
        if (shown === this.shown)
            return;
        this.shown = shown;
        if (shown) {
            this.remove_transition('opacity');
            this._layers = [];
            this._draw('ridge', TRACE);
            this.ease({opacity: 255, duration: animated() ? FADE_MS : 0, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        } else {
            this.ease({
                opacity: 0,
                duration: animated() ? FADE_MS : 0,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onStopped: finished => {
                    if (finished)
                        this._reset();
                },
            });
        }
    }

    /** A finger did not match. */
    retrace() {
        if (!this.shown)
            return;
        const now = GLib.get_monotonic_time();
        this._layers = [{color: 'fail', start: now, draw: 0, stagger: 0, fade: FAIL_FADE_MS}];
        this._draw('ridge', RETRACE);
        this._shakeStart = now;
        this._run();
    }

    /**
     * A match: the unlock is on its way. Returns the ms it takes, 0 when
     * there is nothing to see.
     */
    succeed() {
        if (!this.shown || this._doneStart)
            return 0;
        // Without animations it is drawn at its end.
        this._doneStart = GLib.get_monotonic_time() - (animated() ? 0 : DONE_MS * 1000);
        this._run();
        return animated() ? DONE_MS : 0;
    }

    _draw(name, {draw, stagger}) {
        const start = GLib.get_monotonic_time();
        if (!animated()) {
            this._layers = [{color: name, start, draw: 0, stagger: 0, fade: 0}];
            this.queue_repaint();
            return;
        }
        this._layers.push({color: name, start, draw, stagger, fade: 0});
        this._run();
    }

    _reset() {
        this._stop();
        this._layers = [];
        this._doneStart = 0;
        this._shakeTarget().translation_x = 0;
        this.queue_repaint();
    }

    _shakeTarget() {
        return this._shake ?? this;
    }

    /** Draws every frame until nothing moves. */
    _run() {
        this.queue_repaint();
        if (this._timeline || !animated())
            return;
        // A timeline only for its frames: the motions are timed from their
        // starts.
        this._timeline = new Clutter.Timeline({actor: this, duration: 1000, repeat_count: -1});
        this._timeline.connect('new-frame', () => this._frame());
        this._timeline.start();
    }

    _stop() {
        this._timeline?.stop();
        this._timeline = null;
    }

    _frame() {
        const now = GLib.get_monotonic_time();
        let moving = false;

        if (this._shakeStart) {
            const t = (now - this._shakeStart) / 1000 / SHAKE_MS;
            if (t >= 1) {
                this._shakeStart = 0;
                this._shakeTarget().translation_x = 0;
            } else {
                this._shakeTarget().translation_x =
                    Math.round(SHAKE_PX * Math.sin(t * SHAKES * 2 * Math.PI) * (1 - t) * 2) / 2;
                moving = true;
            }
        }

        if (this._doneStart && (now - this._doneStart) / 1000 < DONE_MS)
            moving = true;

        // A layer drawn whole covers the ones under it, which are dropped.
        let covering = -1;
        this._layers.forEach((layer, i) => {
            if (this._progress(layer, RIDGES.length - 1, now) >= 1 && this._alpha(layer, now) >= 1)
                covering = i;
            else
                moving = true;
        });
        if (covering > 0)
            this._layers.splice(0, covering);
        this._layers = this._layers.filter(layer => this._alpha(layer, now) > 0);

        this.queue_repaint();
        if (!moving)
            this._stop();
    }

    /** The share of a ridge that is drawn. */
    _progress(layer, index, now) {
        if (!layer.draw)
            return 1;
        const ms = (now - layer.start) / 1000 - RIDGES[index].ring * layer.stagger;
        return easeOut(clamp(ms / layer.draw));
    }

    _alpha(layer, now) {
        if (!layer.fade)
            return 1;
        return 1 - clamp((now - layer.start) / 1000 / layer.fade);
    }

    vfunc_repaint() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const node = this.get_theme_node();
        const colors = {
            ridge: node.get_foreground_color(),
            fail: color(node, '-kelp-fail-color', node.get_foreground_color()),
            done: color(node, '-kelp-done-color', node.get_foreground_color()),
            check: color(node, '-kelp-check-color', node.get_foreground_color()),
        };
        const [hasShadow, shadow] = node.lookup_color('-kelp-shadow-color', false);
        const size = Math.min(w, h) - 2 * ROOM;
        const now = GLib.get_monotonic_time();
        const width = Math.max(WIDTH, MIN_WIDTH / size);

        cr.translate((w - size) / 2, (h - size) / 2);
        cr.scale(size, size);
        cr.setLineCap(1);   // round
        cr.setLineJoin(1);  // round

        // The match: where it is, 0 to 1.
        const done = this._doneStart ? clamp((now - this._doneStart) / 1000 / DONE_MS) : 0;
        const ridgesAlpha = 1 - easeOut(clamp(done / RIDGES_OUT));
        const rgba = (c, alpha) =>
            cr.setSourceRGBA(c.red / 255, c.green / 255, c.blue / 255, c.alpha / 255 * alpha);

        const stroke = (c, alpha, f, grow = 0, drop = 0) => {
            alpha *= ridgesAlpha;
            if (alpha <= 0)
                return;
            rgba(c, alpha);
            cr.setLineWidth(width + 2 * grow / size);
            cr.save();
            cr.translate(0, drop / size);
            RIDGES.forEach((ridge, i) => {
                const share = f(i);
                if (share <= 0)
                    return;
                strokeRidge(cr, ridge, share);
                cr.stroke();
            });
            cr.restore();
        };
        // The shadow is under the whole of what is drawn, so that it does
        // not darken where two layers are drawn over each other.
        if (hasShadow) {
            const drawn = i => Math.max(0, ...this._layers.map(layer => this._progress(layer, i, now)));
            stroke(shadow, 1, drawn, SHADOW_SPREAD, SHADOW_DROP);
        }
        stroke(colors.ridge, GHOST, () => 1);
        for (const layer of this._layers)
            stroke(colors[layer.color], this._alpha(layer, now), i => this._progress(layer, i, now));

        if (done > 0) {
            const disc = clamp((done - DISC_AT) / DISC);
            const r = 0.5 * Math.max(0, easeOutBack(disc)) / 1.08;
            if (r > 0) {
                if (hasShadow) {
                    rgba(shadow, 1);
                    cr.arc(0.5, 0.5 + SHADOW_DROP / size, r + SHADOW_SPREAD / size, 0, 2 * Math.PI);
                    cr.fill();
                }
                rgba(colors.done, Math.min(1, disc * 3));
                cr.arc(0.5, 0.5, r, 0, 2 * Math.PI);
                cr.fill();
            }
            const check = easeOut(clamp((done - CHECK_AT) / CHECK));
            if (check > 0) {
                const lengths = [0];
                for (let i = 1; i < CHECK_POINTS.length; i++) {
                    const [ax, ay] = CHECK_POINTS[i - 1], [bx, by] = CHECK_POINTS[i];
                    lengths.push(lengths[i - 1] + Math.hypot(bx - ax, by - ay));
                }
                rgba(colors.check, 1);
                cr.setLineWidth(Math.max(CHECK_WIDTH, MIN_WIDTH / size));
                strokeRidge(cr, {points: CHECK_POINTS, lengths}, check);
                cr.stroke();
            }
        }
        cr.$dispose();
    }
});
