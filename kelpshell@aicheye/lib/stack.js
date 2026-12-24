// SPDX-License-Identifier: GPL-3.0-or-later

// The places of the parts of a column that goes from one set of heights to
// another, in whole pixels.
//
// What is under the column stays still only if the parts add up to the same
// height in every frame. They do not when each part has a clock of its own,
// or rounds its own height. So the column has the one clock, share, and it
// is the edges between the parts that are rounded, not the parts: the last
// edge is the height of the column, whatever number of parts there are and
// whatever each of them does. Nothing here needs the shell, see
// test/stack.test.js.

// Under this, a difference is the arithmetic's. Clutter gives a height as a
// 32-bit number, which is off by up to 0.00003 px at a height of 500 px.
const TINY = 1e-4;

/**
 * parts: [{from, to, fromGap, gap}], the height of each part and the space
 * after it, before and after the change. share: 0 before it, 1 after it.
 *
 * Returns {tops, heights, height}. The height is the same for every share if
 * the parts add up to the same before and after, and goes one way only
 * otherwise. A column that gets higher is rounded up and one that gets lower
 * down, so that two columns of which one takes what the other gives add up
 * to the same too.
 */
export function stackAt(parts, share) {
    let before = 0, after = 0;
    for (const p of parts) {
        before += p.from + p.fromGap;
        after += p.to + p.gap;
    }
    let edge = v => Math.floor(v + 0.5 + TINY);
    if (after > before + TINY)
        edge = v => Math.max(0, Math.ceil(v - TINY));
    else if (after < before - TINY)
        edge = v => Math.floor(v + TINY);
    const tops = [], heights = [];
    let y = 0;
    for (const p of parts) {
        const top = edge(y);
        y += p.from + (p.to - p.from) * share;
        tops.push(top);
        heights.push(Math.max(0, edge(y) - top));
        y += p.fromGap + (p.gap - p.fromGap) * share;
    }
    return {tops, heights, height: Math.max(0, edge(y))};
}
