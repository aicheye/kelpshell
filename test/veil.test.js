// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {dim, hide, isHidden, show} from '../kelpshell@aicheye/lib/veil.js';

const window = () => ({opacity: 255, remove_transition() {}});

test('a window is shown once nothing hides it', () => {
    const actor = window();
    hide(actor, 'settling');
    hide(actor, 'flight');
    show(actor, 'settling');
    assert.equal(actor.opacity, 0);
    assert.ok(isHidden(actor));
    show(actor, 'flight');
    assert.equal(actor.opacity, 255);
    assert.ok(!isHidden(actor));
});

test('a desktop that comes back shows no window that is hidden', () => {
    const actor = window();
    hide(actor, 'settling');
    for (const level of [1, 0.5, 0, 0.5, 1])
        dim(actor, 'peel', level);
    assert.equal(actor.opacity, 0);
    dim(actor, 'peel', 0.5);
    show(actor, 'settling');
    assert.equal(actor.opacity, 128);
    dim(actor, 'peel', 1);
    assert.equal(actor.opacity, 255);
});

test('two copies of one window: the first to land shows nothing', () => {
    const actor = window();
    const [first, second] = [{}, {}];
    hide(actor, first);
    hide(actor, second);
    show(actor, first);
    show(actor, first);
    assert.equal(actor.opacity, 0);
    show(actor, second);
    assert.equal(actor.opacity, 255);
});

test('a window nothing hides is left alone', () => {
    const actor = window();
    actor.opacity = 100;       // the shell fades it
    show(actor, 'flight');
    dim(actor, 'peel', 1);
    assert.equal(actor.opacity, 100);
});
