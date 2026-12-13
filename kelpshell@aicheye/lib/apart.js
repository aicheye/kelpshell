// SPDX-License-Identifier: GPL-3.0-or-later

// Places for something the shell draws over the windows (the preview of a
// window, a notification banner) where none of its edges runs along an
// edge of a window behind it. Two edges side by side a few px apart read as
// one line drawn twice, and two round corners a few px apart as one corner
// drawn twice. Edges that cross, or that lie well apart, do not.

import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const APART = 24;   // px, the least distance between two parallel edges by default

/**
 * The rects of the windows shown on a monitor now, as they are drawn:
 * [{x, y, width, height}].
 */
export function windowRects(tiling, monitor) {
    const workspace = global.workspace_manager.get_active_workspace();
    const rects = [];
    for (const actor of global.get_window_actors()) {
        const win = actor.metaWindow;
        if (!actor.visible || win.minimized || win.get_monitor() !== monitor ||
            !win.located_on_workspace(workspace) || win.is_override_redirect())
            continue;
        const r = tiling?.drawnRect(win) ?? win.get_frame_rect();
        rects.push({x: r.x, y: r.y, width: r.width, height: r.height});
    }
    return rects;
}

/**
 * The start of a span of `size` px, as near `start` as can be and within
 * [lo, hi], where neither end is within `apart` px of one of `edges`.
 * `start` when there is no such place.
 */
export function apartSpan(start, size, edges, lo, hi, apart = APART) {
    const min = apart * St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const near = s => edges.some(e => Math.abs(s - e) < min || Math.abs(s + size - e) < min);
    if (!near(start))
        return start;
    const places = edges.flatMap(e => [e + min, e - min, e - size + min, e - size - min])
        .filter(s => s >= lo && s + size <= hi && !near(s))
        .sort((a, b) => Math.abs(a - start) - Math.abs(b - start));
    return places[0] ?? start;
}

/**
 * A rect {x, y, width, height} moved as little as can be, x within
 * [xLo, xHi] and y within [yLo, yHi], so that its edges are apart from the
 * parallel edges of `rects` that lie across from them, by at least `apart`
 * px.
 */
export function apartRect(rect, rects, {xLo, xHi, yLo, yHi, apart = APART}) {
    const across = (a, aSize, b, bSize) => a < b + bSize && b < a + aSize;
    const xEdges = rects.filter(r => across(rect.y, rect.height, r.y, r.height))
        .flatMap(r => [r.x, r.x + r.width]);
    const x = apartSpan(rect.x, rect.width, xEdges, xLo, xHi, apart);
    const yEdges = rects.filter(r => across(x, rect.width, r.x, r.width))
        .flatMap(r => [r.y, r.y + r.height]);
    const y = apartSpan(rect.y, rect.height, yEdges, yLo, yHi, apart);
    return {x, y, width: rect.width, height: rect.height};
}

/**
 * Where something width x height px goes next to the sidebar, in stage
 * coordinates: the floating cards, the menus and the downloads grid. Its
 * middle is level with the middle of anchor ({y, height} on the stage)
 * where the monitor has room, and no edge runs along an edge of a window
 * behind. The first window starts about 8 px right of the cards, so the
 * 24 px of a banner would put it over 30 px from them; 12 px still keeps
 * the two edges apart. A null anchor stands for the lower end of the
 * monitor, where the controls card is. alignBottom: its lower edge level
 * with the anchor's, in place of the middles.
 */
export function besidePlace(sidebar, width, height, anchor, {alignBottom = false} = {}) {
    const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const monitor = Main.layoutManager.primaryMonitor;
    const {y: ay, height: ah} = anchor ?? {y: monitor.y + monitor.height, height: 0};
    const margin = sidebar.config.values.sidebar.margin * s;
    const left = sidebar.rightEdge + 8 * s;
    const top = monitor.y + margin;
    const bottom = monitor.y + monitor.height - margin;
    const {x, y} = apartRect({
        x: left,
        y: Math.max(top, Math.min(alignBottom ? ay + ah - height : ay + ah / 2 - height / 2, bottom - height)),
        width,
        height,
    }, windowRects(sidebar.tiling, monitor.index), {
        xLo: left, xHi: monitor.x + monitor.width - margin, yLo: top, yHi: bottom,
        apart: 12,
    });
    return {x: Math.round(x), y: Math.round(y)};
}

/** The place of an actor on the stage, {y, height}, or null when it is not shown. */
export function anchorRect(actor) {
    if (!actor?.mapped)
        return null;
    const [, y] = actor.get_transformed_position();
    const [, height] = actor.get_transformed_size();
    return {y, height};
}
