// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {stackAt} from '../kelpshell@aicheye/lib/stack.js';

const part = (from, to, fromGap = 4, gap = fromGap) => ({from, to, fromGap, gap});
const shares = Array.from({length: 1001}, (_, i) => i / 1000);
const heights = parts => shares.map(s => stackAt(parts, s).height);

// The same numbers on every run.
let seed = 7;
const random = n => (seed = (seed * 48271) % 2147483647) % n;

test('parts that add up to the same keep the height, however many there are', () => {
    for (let n = 0; n < 200; n++) {
        const count = 2 + random(6);
        const from = Array.from({length: count}, () => random(90));
        // The same heights, dealt out in another order.
        const to = from.map((_, i) => from[(i + 1) % count]);
        const all = new Set(heights(from.map((h, i) => part(h, to[i]))));
        assert.equal(all.size, 1);
    }
});

test('a column goes one way to its new height', () => {
    for (let n = 0; n < 200; n++) {
        const parts = Array.from({length: 1 + random(6)}, () =>
            part(random(90), random(90), random(5), random(5)));
        const all = heights(parts);
        const way = Math.sign(all.at(-1) - all[0]);
        for (let i = 1; i < all.length; i++)
            assert.ok(way === 0 ? all[i] === all[0] : (all[i] - all[i - 1]) * way >= 0);
    }
});

test('two columns, one of which takes what the other gives, add up to the same', () => {
    for (let give = 1; give < 60; give++) {
        const one = heights([part(28 + give, 28), part(28, 28)]);
        const other = heights([part(30, 30 + give)]);
        assert.equal(new Set(one.map((h, i) => h + other[i])).size, 1);
    }
});

test('the parts lie one under the other and end at the height', () => {
    const {tops, heights: tall, height} = stackAt([part(10, 21), part(0, 13, 0, 4), part(9, 9, 0)], 0.37);
    assert.equal(tops[0], 0);
    assert.ok(tops[1] >= tops[0] + tall[0] && tops[2] >= tops[1] + tall[1]);
    assert.equal(height, tops[2] + tall[2]);
    for (const v of [...tops, ...tall, height])
        assert.equal(v, Math.trunc(v));
    assert.deepEqual(stackAt([], 0.5), {tops: [], heights: [], height: 0});
});

test('heights in the 32-bit numbers of Clutter add up to the same in every frame', () => {
    // Two rows of the workspace card between their forms by a swipe, in a
    // list that has just been built again.
    for (let i = 0; i <= 100; i++) {
        const [a, b] = [Math.fround(91 - 29 * i / 100), Math.fround(31 + 29 * i / 100)];
        const parts = [part(Math.round(a), a), part(122 - Math.round(a), b), part(31, 31, 0)];
        assert.deepEqual([...new Set(heights(parts))], [161], `at ${i} of 100`);
    }
});
