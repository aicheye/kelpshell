// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {levelAfter} from '../kelpshell@aicheye/lib/miclevel.js';

const bytes = (...samples) => new Uint8Array(Int16Array.from(samples).buffer);

test('the level is the cube root of the peak, of either sign', () => {
    assert.equal(levelAfter(bytes(0, 4096, -100)), 0.5);
    assert.equal(levelAfter(bytes(0, 100, -4096)), 0.5);
    assert.equal(levelAfter(bytes(-32768)), 1);
});

test('it rises at once and falls to silence', () => {
    assert.equal(levelAfter(bytes(4096), 0.1), 0.5);
    let level = levelAfter(bytes(0), 1);
    assert.equal(level, 0.8);
    for (let i = 0; i < 30; i++)
        level = levelAfter(bytes(0), level);
    assert.equal(level, 0);
});
