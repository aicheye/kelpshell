// SPDX-License-Identifier: GPL-3.0-or-later

// The fingerprint icon of the lock screen and the authentication prompt.
// It is the theme's icon, revealed from the middle outwards so that the
// ridges appear one after the other, as if traced, over TRACE_MS. A
// fingerprint that does not match traces it again from the middle, faster.
// It goes by fading out.
//
// The reveal is a shader on the icon's own picture (a Cogl snippet on an
// offscreen effect, as lib/corners.js does): every pixel is drawn when its
// distance from the middle is under the edge, which moves out with the
// effect's reveal property from 0 to 1, with a soft edge of EDGE.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import St from 'gi://St';

// ms of the trace when the icon comes, and when a finger did not match.
const TRACE_MS = 800;
const RETRACE_MS = 450;
// ms the icon takes to fade in and out.
const FADE_MS = 200;
// The width of the soft edge, as a share of the distance to a corner.
const EDGE = 0.25;
// The middle the ridges are around, as a share of the width and the height.
const MIDDLE = [0.5, 0.55];

const DECLARATIONS = `
uniform float kelp_reveal;
uniform vec2 kelp_middle;
uniform vec2 kelp_aspect;
`;
// The farthest corner from the middle is at about 0.75 of the diagonal.
const CODE = `
vec2 kelp_d = (cogl_tex_coord0_in.st - kelp_middle) * kelp_aspect;
float kelp_r = length(kelp_d) / 0.75;
float kelp_edge = kelp_reveal * (1.0 + ${EDGE.toFixed(2)});
cogl_color_out *= 1.0 - smoothstep(kelp_edge - ${EDGE.toFixed(2)}, kelp_edge, kelp_r);
`;

let snippet = null;

const TraceEffect = GObject.registerClass({
    Properties: {
        'reveal': GObject.ParamSpec.double('reveal', null, null,
            GObject.ParamFlags.READWRITE, 0, 1, 1),
    },
}, class KelpTraceEffect extends Clutter.OffscreenEffect {
    get reveal() {
        return this._reveal ?? 1;
    }

    set reveal(value) {
        if (value === this._reveal)
            return;
        this._reveal = value;
        this.notify('reveal');
        this.queue_repaint();
    }

    vfunc_paint_target(node, paintContext) {
        const pipeline = this.get_pipeline();
        if (pipeline) {
            if (pipeline !== this._pipeline) {
                this._pipeline = pipeline;
                snippet ??= Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, CODE);
                pipeline.add_snippet(snippet);
            }
            const actor = this.get_actor();
            const w = actor?.width || 1, h = actor?.height || 1;
            const side = Math.max(w, h);
            pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_reveal'), 1, 1, [this.reveal]);
            pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_middle'), 2, 1, MIDDLE);
            pipeline.set_uniform_float(pipeline.get_uniform_location('kelp_aspect'), 2, 1,
                [w / side, h / side]);
        }
        super.vfunc_paint_target(node, paintContext);
    }
});

/**
 * An St.Icon that traces itself in. Its opacity is its own: it is laid out
 * whether it is shown or not, so that what is beside it does not move.
 */
export const FingerprintIcon = GObject.registerClass(
class KelpFingerprintIcon extends St.Icon {
    _init(params = {}) {
        super._init({icon_name: 'auth-fingerprint-symbolic', ...params, opacity: 0});
        this._trace = new TraceEffect();
        this._trace.reveal = 0;
        this.add_effect_with_name('trace', this._trace);
        this.shown = false;
    }

    /** It comes, traced in, or goes, fading out. */
    setShown(shown) {
        if (shown === this.shown)
            return;
        this.shown = shown;
        const animate = St.Settings.get().enable_animations;
        if (shown) {
            this.remove_transition('@effects.trace.reveal');
            this._trace.reveal = animate ? 0 : 1;
            this.ease({opacity: 255, duration: FADE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            this._easeReveal(TRACE_MS);
        } else {
            this.ease({
                opacity: 0,
                duration: FADE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onStopped: finished => {
                    if (finished)
                        this._trace.reveal = 0;
                },
            });
        }
    }

    /** A finger did not match: the icon is traced again. */
    retrace() {
        if (!this.shown || !St.Settings.get().enable_animations)
            return;
        this._trace.reveal = 0;
        this._easeReveal(RETRACE_MS);
    }

    _easeReveal(ms) {
        if (!St.Settings.get().enable_animations)
            return;
        // Even, so that the ridges come one by one, as if drawn.
        this.ease_property('@effects.trace.reveal', 1, {
            duration: ms,
            mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
        });
    }
});
