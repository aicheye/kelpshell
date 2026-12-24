// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {makeKnown, notePlace, placeOn, prune} from '../kelpshell@aicheye/lib/known.js';

test('windows that closed are forgotten, the others are not', () => {
    const known = makeKnown();
    const [open, closed] = [{}, {}];
    for (const win of [open, closed]) {
        for (const set of ['floating', 'raised', 'refused', 'forced'])
            known[set].add(win);
        known.away.set(win, {key: 'a'});
        known.splitHome.set(win, {key: 'b'});
    }
    prune(known, new Set([open]));
    for (const of of ['floating', 'raised', 'refused', 'forced', 'away', 'splitHome'])
        assert.deepEqual([...known[of].keys()], [open], of);
});

test('a place is remembered for each workspace and monitor', () => {
    const known = makeKnown();
    const [win, one, two] = [{}, {}, {}];
    assert.equal(placeOn(known, win, one, 'a'), null);
    notePlace(known, win, one, 'a', {index: 0});
    notePlace(known, win, two, 'a', {index: 1});
    notePlace(known, win, null, 'b', {index: 2});
    notePlace(known, win, one, 'a', {index: 3});
    assert.deepEqual(placeOn(known, win, one, 'a'), {index: 3});
    assert.deepEqual(placeOn(known, win, two, 'a'), {index: 1});
    assert.deepEqual(placeOn(known, win, null, 'b'), {index: 2});
    assert.equal(placeOn(known, win, one, 'b'), null);
    assert.equal(placeOn(known, {}, one, 'a'), null);
});
