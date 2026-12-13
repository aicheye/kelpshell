// SPDX-License-Identifier: GPL-3.0-or-later

// What is behind the windows while the workspaces slide.
//
// In the shell every workspace slides with a wallpaper of its own, so the
// bottom of one copy and the top of the next, and the grey fill between
// them, go past in every switch. Here the wallpaper stays where it is and
// only the windows slide over it, so nothing behind them changes when a
// switch starts or ends.
//
// The edge fade of the primary monitor (lib/edgefade.js) is hidden for the
// switch and the sliding windows are faded themselves, by the same curve
// over the same width. It is a fragment shader on an offscreen effect;
// without Cogl snippets the edge fade stays.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as WorkspaceAnimation from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';

const HAVE_SNIPPETS = typeof Cogl.Snippet?.new === 'function' &&
    typeof Clutter.OffscreenEffect.prototype.get_pipeline === 'function';

// One snippet per shader text. Cogl compiles one program for all the
// pipelines that hold the same snippet object.
const snippets = new Map();

/** Multiplies what an actor draws by the alpha a line of GLSL computes. */
const MaskEffect = GObject.registerClass(
class KelpMaskEffect extends Clutter.OffscreenEffect {
    setCode(code) {
        this._code = code;
    }

    // Drawn by a clone, the live blur's picture (lib/glass.js), the windows
    // are not faded: under the sidebar they would be gone from the picture,
    // and the cards kept the colours of the workspace the slide left until
    // its end.
    vfunc_paint(node, paintContext, flags) {
        const actor = this.get_actor();
        if (actor?.is_in_clone_paint()) {
            actor.continue_paint(paintContext);
            return;
        }
        super.vfunc_paint(node, paintContext, flags);
    }

    vfunc_paint_target(node, paintContext) {
        // Clutter makes a new pipeline whenever the offscreen buffer is
        // resized.
        const pipeline = this.get_pipeline();
        if (pipeline && pipeline !== this._pipeline) {
            this._pipeline = pipeline;
            let snippet = snippets.get(this._code);
            if (!snippet) {
                snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, '', this._code);
                snippets.set(this._code, snippet);
            }
            pipeline.add_snippet(snippet);
        }
        super.vfunc_paint_target(node, paintContext);
    }
});

/**
 * Give the group the shell slides the workspaces in its wallpapers. group is
 * a MonitorGroup that has just been built, fade the EdgeFade. glass: the
 * Glass of lib/glass.js, or null. The group covers the windows and slides
 * copies of them, so the cards that blur the windows under them are shown
 * those copies for as long as the group lasts.
 */
export function decorateSwitch(group, monitor, fade, glass = null) {
    // Under everything, and still: the source of every copy, and what shows
    // wherever nothing else is drawn.
    const source = new WorkspaceAnimation.WorkspaceBackground(
        global.workspace_manager.get_active_workspace(), monitor);
    group.insert_child_at_index(source, 0);

    const container = group._container;
    const groups = group._workspaceGroups ?? [];
    if (!container || groups.length === 0)
        return;

    // The wallpaper stays where it is and only the windows slide: each
    // workspace has its own copy of it in the shell, and those slid with
    // the windows, so the bottom of one copy and the top of the next went
    // past behind the sidebar halfway through a swipe.
    for (const g of groups)
        g._background?.hide();

    // The windows fade towards the left edge of the primary monitor, as
    // they do under the edge fade at rest.
    const others = group.get_children().filter(c =>
        c instanceof WorkspaceAnimation.WorkspaceGroup);
    // The cards are shown the sliding windows over their still picture of
    // the wallpaper, which is where the wallpaper stays.
    glass?.setSliding(group, monitor, [...groups, ...others]);

    const band = monitor.index === Main.layoutManager.primaryIndex ? fade?.band : null;
    if (!band || !HAVE_SNIPPETS)
        return;
    const code = `cogl_color_out *= smoothstep(0.0, 1.0, cogl_tex_coord_in[0].s * ${(monitor.width / band.width).toFixed(4)});`;
    for (const g of [...groups, ...others]) {
        // Nothing to fade, or a fullscreen window: that one has no fade at
        // rest either.
        if (g.get_n_children() === 0)
            continue;
        if (g.workspace?.list_windows().some(w =>
            w.get_monitor() === monitor.index && w.is_fullscreen()))
            continue;
        const effect = new MaskEffect();
        effect.setCode(code);
        g.add_effect(effect);
    }
    fade.suspend(true);
    group.connect('destroy', () => fade.suspend(false));
}
