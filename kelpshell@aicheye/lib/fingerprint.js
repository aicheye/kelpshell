// SPDX-License-Identifier: GPL-3.0-or-later

// The fingerprint of the lock screen and the authentication prompt, drawn
// here with Cairo: seven ridges, nested loops around a core, each one a
// line with round ends. Drawn as lines, each ridge can be drawn along its
// length, which is what the motions are made of:
//
//   - it comes: the ridges show faint at once (GHOST of the colour), and
//     each is drawn over its faint copy, from the core outwards, one ring
//     after the other (DRAW_MS each, STAGGER_MS apart),
//   - it waits: the ridges rest at REST of their colour, and a pulse runs
//     through them from the core outwards every PULSE_EVERY ms, each ring
//     brighter and a little wider for a moment, as the dwell glow of a
//     Pixel's fingerprint sensor. Between pulses nothing is drawn,
//   - a finger that does not match: the ridges turn red, what the
//     fingerprint is in shakes as the fields of macOS do, and the ridges
//     are drawn again over the red, which fades,
//   - a match: the ridges fill with -kelp-done-color from the core
//     outwards, as Touch ID fills a fingerprint while it reads one, then
//     fade while a disc of that colour grows in their place, a little past
//     its size and back, and a check mark of -kelp-check-color is drawn on
//     it, over DONE_MS,
//   - it goes: it fades out.
//
// The colours are the node's: color for the ridges, -kelp-fail-color for a
// miss, -kelp-done-color and -kelp-check-color for a match, and -kelp-shadow-color, if it has
// one, for a soft shadow under what is drawn (see the stylesheet). Its size
// is its width and height.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

// The ridges, in a box of 1 by 1, as lines through points. Clock degrees:
// 0 is the top, and they turn clockwise.
const MIDDLE = [0.5, 0.53];

function arc(r, from, to) {
    const points = [];
    const n = Math.max(4, Math.ceil(Math.abs(to - from) / 6));
    for (let i = 0; i <= n; i++) {
        const a = (from + (to - from) * i / n) * Math.PI / 180;
        points.push([MIDDLE[0] + r * Math.sin(a), MIDDLE[1] - r * Math.cos(a)]);
    }
    return points;
}

function leg(r, side, y) {
    return [[MIDDLE[0] + side * r, MIDDLE[1] + y]];
}

// [ring, points]: the ring says when a ridge is drawn, the core first.
const RIDGES = [
    [0, [...leg(0.075, -1, 0.14), ...arc(0.075, -90, 90), ...leg(0.075, 1, 0.26)]],
    [1, [...leg(0.19, -1, 0.30), ...arc(0.19, -90, -12)]],
    [1, [...arc(0.19, 14, 90), ...leg(0.19, 1, 0.12)]],
    [2, [...leg(0.305, -1, 0.10), ...arc(0.305, -90, 58)]],
    [2, [...arc(0.305, 82, 90), ...leg(0.305, 1, 0.28)]],
    [3, arc(0.42, -118, -56)],
    [3, arc(0.42, -38, 96)],
].map(([ring, points]) => {
    const lengths = [0];
    for (let i = 1; i < points.length; i++) {
        const [ax, ay] = points[i - 1], [bx, by] = points[i];
        lengths.push(lengths[i - 1] + Math.hypot(bx - ax, by - ay));
    }
    return {ring, points, lengths};
});

// The width of a ridge, as a share of the size, and at least this many px.
const WIDTH = 0.068;
const MIN_WIDTH = 1.5;
// The faint copy under the ridges that are not drawn yet.
const GHOST = 0.2;
// The shadow: this much wider than a ridge on each side, and this far down,
// in px.
const SHADOW_SPREAD = 1;
const SHADOW_DROP = 1;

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
// Waiting, in ms: a pulse every PULSE_EVERY, first PULSE_FIRST after the
// trace starts. A ring rises over PULSE_RISE and falls over PULSE_FALL,
// PULSE_STAGGER after the ring inside it, and at its height it is
// PULSE_GROW px wider. Between pulses the ridges are REST of their colour.
const REST = 0.55;
const PULSE_EVERY = 2600;
const PULSE_FIRST = 260;
const PULSE_RISE = 200;
const PULSE_FALL = 650;
const PULSE_STAGGER = 90;
const PULSE_GROW = 0.6;
// The match, in ms from its start: the ridges fill (FILL, a ring drawn in
// draw ms, stagger apart), then fade over RIDGES_OUT from RIDGES_OUT_AT,
// the disc grows from DISC_AT over DISC, the check is drawn from CHECK_AT
// over CHECK. DONE_MS is the end of the check.
const FILL = {draw: 200, stagger: 50};
const RIDGES_OUT_AT = 300;
const RIDGES_OUT = 140;
const DISC_AT = 320;
const DISC = 240;
const CHECK_AT = 420;
const CHECK = 220;
export const DONE_MS = CHECK_AT + CHECK;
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
        // µs: the start of the pulse of the waiting ridges, the last one or
        // the next.
        this._pulseAt = 0;
        this._pulseWake = 0;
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
            this._pulseAt = GLib.get_monotonic_time() + PULSE_FIRST * 1000;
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
        this._pulseAt = now + PULSE_FIRST * 1000;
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
        this._draw('done', FILL);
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
        this._pulseAt = 0;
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
        if (this._pulseWake)
            GLib.source_remove(this._pulseWake);
        this._pulseWake = 0;
    }

    /** Whether the ridges wait for a finger, and pulse. */
    _waiting() {
        return this.shown && !this._doneStart && this._pulseAt > 0 && animated() &&
            !this._layers.some(layer => layer.color !== 'ridge');
    }

    /** How lit ring is in the pulse, 0 to 1. */
    _glow(ring, now) {
        if (!this._waiting())
            return 1;
        const ms = (now - this._pulseAt) / 1000 - ring * PULSE_STAGGER;
        if (ms < 0)
            return 0;
        if (ms < PULSE_RISE)
            return easeOut(ms / PULSE_RISE);
        const t = clamp((ms - PULSE_RISE) / PULSE_FALL);
        // Ease in and out.
        return 1 - t * t * (3 - 2 * t);
    }

    /**
     * The pulse while waiting: true while it runs. After it, the frames
     * stop until the next one.
     */
    _pulse(now) {
        if (!this._waiting())
            return false;
        const length = 3 * PULSE_STAGGER + PULSE_RISE + PULSE_FALL;
        if (now < this._pulseAt)
            return true;
        if (now < this._pulseAt + length * 1000)
            return true;
        this._pulseAt += PULSE_EVERY * 1000;
        if (this._pulseAt <= now)
            this._pulseAt = now;
        const wait = Math.max(0, Math.round((this._pulseAt - now) / 1000));
        if (!this._pulseWake) {
            this._pulseWake = GLib.timeout_add(GLib.PRIORITY_DEFAULT, wait, () => {
                this._pulseWake = 0;
                this._run();
                return GLib.SOURCE_REMOVE;
            });
        }
        return false;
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
        if (this._pulse(now))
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
        if (!moving) {
            this._timeline?.stop();
            this._timeline = null;
        }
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
        const size = Math.min(w, h);
        const now = GLib.get_monotonic_time();
        const width = Math.max(WIDTH, MIN_WIDTH / size);

        cr.translate((w - size) / 2, (h - size) / 2);
        cr.scale(size, size);
        cr.setLineCap(1);   // round
        cr.setLineJoin(1);  // round

        // The match: ms since it started, or -1.
        const done = this._doneStart ? (now - this._doneStart) / 1000 : -1;
        const ridgesAlpha = 1 - easeOut(clamp((done - RIDGES_OUT_AT) / RIDGES_OUT));
        const rgba = (c, alpha) =>
            cr.setSourceRGBA(c.red / 255, c.green / 255, c.blue / 255, c.alpha / 255 * alpha);

        // lit(i): [share of alpha, px wider] of ridge i, for the pulse.
        const stroke = (c, alpha, f, grow = 0, drop = 0, lit = null) => {
            alpha *= ridgesAlpha;
            if (alpha <= 0)
                return;
            cr.save();
            cr.translate(0, drop / size);
            RIDGES.forEach((ridge, i) => {
                const share = f(i);
                if (share <= 0)
                    return;
                const [light, wider] = lit ? lit(i) : [1, 0];
                rgba(c, alpha * light);
                cr.setLineWidth(width + 2 * (grow + wider) / size);
                strokeRidge(cr, ridge, share);
                cr.stroke();
            });
            cr.restore();
        };
        // Once shown with animations the ridges are at REST outside the
        // pulse, also over a miss and a match, so nothing jumps to full.
        const lit = i => {
            if (!this._pulseAt || !animated())
                return [1, 0];
            const glow = this._waiting() ? this._glow(RIDGES[i].ring, now) : 0;
            return [REST + (1 - REST) * glow, PULSE_GROW * glow / 2];
        };
        // The shadow is under the whole of what is drawn, so that it does
        // not darken where two layers are drawn over each other.
        if (hasShadow) {
            const drawn = i => Math.max(0, ...this._layers.map(layer => this._progress(layer, i, now)));
            stroke(shadow, 1, drawn, SHADOW_SPREAD, SHADOW_DROP);
        }
        stroke(colors.ridge, GHOST, () => 1);
        for (const layer of this._layers) {
            stroke(colors[layer.color], this._alpha(layer, now), i => this._progress(layer, i, now),
                0, 0, layer.color === 'ridge' ? lit : null);
        }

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
