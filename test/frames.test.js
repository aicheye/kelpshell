// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {Frames} from '../kelpshell@aicheye/lib/frames.js';
import {TestClock} from './clock.js';

/** A window 800 px wide, whose client answers when the test says so. */
function window(options = {}) {
    const clock = new TestClock();
    const frame = {x: 0, y: 0, width: 800, height: 600};
    const w = {clock, frame, sent: 0, settled: 0, off: false, drew: null};
    w.frames = new Frames({
        frame: () => frame,
        send: () => w.sent++,
        again: () => w.frames.ask(w.frames.asked, true),
        settled: () => w.settled++,
        off: () => w.off,
        watch: drew => {
            w.drew = drew;
            return () => (w.drew = null);
        },
    }, {clock, ...options});
    /** The client draws a size. */
    w.draw = (width, height = 600) => {
        const changed = frame.width !== width || frame.height !== height;
        Object.assign(frame, {width, height});
        w.drew?.();
        if (changed)
            w.frames.changed();
    };
    w.ask = (width, x = 0) => w.frames.ask({x, y: 0, width, height: 600});
    return w;
}

test('a client that takes the size is asked once', () => {
    const w = window();
    w.ask(500);
    assert.ok(w.frames.waiting);
    w.clock.pass(100);
    w.draw(500);
    assert.ok(w.frames.placed && !w.frames.waiting);
    w.ask(500);
    w.clock.pass(5000);
    assert.deepEqual([w.sent, w.settled], [1, 1]);
});

test('a busy client is waited for before it is said to keep its size', () => {
    const w = window();
    w.ask(500);
    w.clock.pass(900);
    assert.equal(w.settled, 0);
    w.draw(500);
    w.clock.pass(5000);
    assert.deepEqual([w.sent, w.settled], [1, 1]);
});

test('a client that answers with a wider size keeps it soon', () => {
    const w = window();
    w.ask(500);
    w.clock.pass(50);
    w.draw(800);
    w.clock.pass(300);
    assert.equal(w.settled, 1);
    assert.equal(w.frames.missized, false);
});

test('a client that never answers is waited for once', () => {
    const w = window();
    w.ask(500);
    w.clock.pass(1000);
    assert.equal(w.settled, 1);
    w.ask(400);
    w.clock.pass(350);
    assert.equal(w.settled, 2);
    // It does after all: it was only busy.
    w.draw(400);
    w.ask(300);
    w.clock.pass(350);
    assert.equal(w.settled, 2);
});

test('a client that sets a size of its own is asked three times more', () => {
    const w = window();
    w.ask(900);
    w.clock.pass(50);
    w.draw(700);
    for (let i = 0; i < 20; i++) {
        w.drew?.();
        w.clock.pass(350);
    }
    assert.deepEqual([w.sent, w.settled], [4, 1]);
    // Three more once something has changed.
    w.frames.retry();
    w.clock.pass(10000);
    assert.equal(w.sent, 8);
});

test('one that says nothing to a wider size is given up within three seconds', () => {
    const w = window();
    w.ask(900);
    w.clock.pass(3000);
    assert.deepEqual([w.sent, w.settled], [4, 1]);
});

test('nothing is asked of a window that is fullscreen or dragged', () => {
    const w = window();
    w.ask(900);
    w.off = true;
    w.clock.pass(10000);
    assert.deepEqual([w.sent, w.settled, w.frames.missized], [1, 0, false]);
});

test('a window that answers a move one request late', () => {
    const w = window();
    w.ask(800, 2000);
    w.frame.x = 2000;
    w.ask(800, 100);
    assert.equal(w.frames.landedLate, true);
    w.frames.forget();
    assert.equal(w.frames.landedLate, true);
    w.frame.x = 100;
    assert.equal(w.frames.landedLate, false);
    w.frame.x = 2000;
    w.clock.pass(2000);
    assert.equal(w.frames.landedLate, false);
});
