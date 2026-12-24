// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {Handoff, isOutputOf, Owner, PodsVolume, Tipi} from '../kelpshell@aicheye/lib/handoff.js';
import {TestClock} from './clock.js';

const ME = 'AA:AA:AA:AA:AA:AA';
const PHONE = 'BB:BB:BB:BB:BB:BB';
const PLAYS = 0x02;

test('the output of a device is known with and without a loopback before it', () => {
    assert.ok(isOutputOf(ME, 'bluez_output.AA_AA_AA_AA_AA_AA.1'));
    assert.ok(isOutputOf(ME, 'bluez_output.AA:AA:AA:AA:AA:AA'));
    assert.ok(!isOutputOf(PHONE, 'bluez_output.AA:AA:AA:AA:AA:AA'));
    assert.ok(!isOutputOf('', 'easyeffects_sink'));
    assert.ok(!isOutputOf(ME, null));
});

/** A pair of AirPods as lib/airpods.js puts the parts together. */
function pods({left = false} = {}) {
    const clock = new TestClock();
    const did = [];
    const owner = new Owner(left, now => did.push(now ? 'left' : 'ours'));
    const claim = () => {
        owner.claimedAt = clock.now();
        did.push('claim');
    };
    const handoff = new Handoff(owner, {
        pause: then => {
            did.push('pause');
            then?.();
        },
        resume: () => did.push('resume'),
        restart: how => did.push(`restart ${how}`),
        hold: on => did.push(on ? 'hold' : 'let go'),
        kept: () => did.push('kept'),
        reclaim: claim,
    }, clock);
    const tipi = new Tipi(owner, {claim, reconnect: () => did.push('reconnect')}, clock);
    return {
        clock, owner, handoff, tipi,
        source(source, call = false) {
            handoff.sourceChanged(owner.report(source), call);
            tipi.sourceChanged();
        },
        hosts(mine, others) {
            owner.hosts([{address: ME, status: 2, flags: mine}, ...others], ME);
            tipi.hostsChanged();
        },
        play() {
            tipi.playbackStarted();
            handoff.playbackStarted();
        },
        /** What was done since the last time. */
        did: () => did.splice(0),
    };
}

const PHONE_PLAYS = [{address: PHONE, status: 2, flags: PLAYS}];

test('a short sound of the phone pauses nothing here', () => {
    const p = pods();
    p.source('computer');
    p.did();
    p.source('other');
    p.clock.pass(2000);
    p.source('computer');
    p.clock.pass(10000);
    assert.deepEqual(p.did(), ['let go']);
});

test('a phone that keeps the AirPods pauses what plays here', () => {
    const p = pods();
    p.source('computer');
    p.did();
    p.source('other');
    p.clock.pass(3000);
    assert.deepEqual(p.did(), ['pause', 'hold', 'kept']);
    // Media there that stops is no end of it.
    p.source('none');
    p.clock.pass(10000);
    assert.deepEqual(p.did(), []);
});

test('after a call on the phone the players here play again', () => {
    const p = pods();
    p.source('computer');
    p.source('other', true);
    p.clock.pass(3000);
    p.did();
    p.source('none');
    p.clock.pass(1650);
    assert.deepEqual(p.did(), ['let go', 'resume', 'restart output']);
});

test('taken as playback starts here: taken back twice, then left', () => {
    const p = pods();
    p.play();
    p.source('computer');
    p.did();
    for (let i = 0; i < 2; i++) {
        p.source('other');
        assert.deepEqual(p.did(), ['claim']);
        p.source('computer');
        p.did();
    }
    p.source('other');
    assert.deepEqual(p.did(), []);
    p.clock.pass(3000);
    assert.deepEqual(p.did(), ['pause', 'hold', 'kept']);
});

test('playing here with the phone marked in use: claimed, once in five seconds', () => {
    const p = pods();
    p.hosts(0, PHONE_PLAYS);
    p.play();
    assert.deepEqual(p.did(), ['claim']);
    // The answer to that claim comes in two messages.
    p.source('computer');
    p.hosts(0, PHONE_PLAYS);
    assert.deepEqual(p.did(), ['let go']);
    // No table in which this computer plays came: claimed again.
    p.clock.pass(5000);
    assert.deepEqual(p.did(), ['claim']);
    p.hosts(PLAYS, [{address: PHONE, status: 2, flags: 0}]);
    p.clock.pass(60000);
    assert.deepEqual(p.did(), []);
});

test('a claim that waits is dropped once the phone plays or the channel closes', () => {
    for (const end of [p => p.source('other'), p => {
        p.owner.report(null);
        p.tipi.linkClosed(false);
        p.owner.opened();
    }]) {
        const p = pods();
        p.hosts(0, PHONE_PLAYS);
        p.play();
        p.source('computer');
        end(p);
        p.did();
        p.clock.pass(2500);
        p.did();
        p.clock.pass(2500);
        assert.ok(!p.did().includes('claim'));
    }
});

test('the sound that stops for a moment is no handoff', () => {
    const p = pods();
    p.source('computer');
    p.did();
    p.handoff.transportLost();
    p.clock.pass(1500);
    assert.deepEqual(p.did(), []);
    p.source('none');
    p.handoff.transportLost();
    p.clock.pass(1500);
    assert.deepEqual(p.did(), ['pause', 'kept', 'hold']);
    // Playback here starts the output again.
    p.play();
    p.clock.pass(150);
    assert.deepEqual(p.did(), ['let go', 'restart output']);
});

test('who had them last', () => {
    const p = pods({left: true});
    assert.equal(p.owner.leftForOther, true);
    p.source('computer');
    assert.equal(p.owner.leftForOther, false);
    assert.deepEqual(p.did(), ['ours', 'let go']);
    assert.equal(p.owner.lastHere, true);
    p.source('none');
    assert.equal(p.owner.lastHere, true);
    p.source('other');
    assert.equal(p.owner.lastHere, false);
    // On a new channel only what is played on it counts as here.
    p.source('computer');
    p.owner.opened();
    assert.equal(p.owner.lastHere, false);
    assert.equal(p.owner.levelSent, false);
});

test('dropped as the pods switch: connected again, three times at most', () => {
    const p = pods();
    p.tipi.linkOpened();
    p.hosts(0, PHONE_PLAYS);
    p.tipi.earsChanged(true, true, false);
    p.tipi.earsChanged(false, true, false);
    p.tipi.linkClosed(true);
    p.owner.opened();
    p.clock.pass(60000);
    assert.deepEqual(p.did(), ['reconnect', 'reconnect', 'reconnect']);
});

/** The volume of AirPods whose output is at 100 of 127. */
function volume() {
    const clock = new TestClock();
    const output = {volume: 1000, level: 100, muted: false};
    const sent = [];
    const set = v => Object.assign(output, {volume: v, level: v / 10});
    const vol = new PodsVolume({
        output: () => output,
        levelOf: v => v / 10,
        setOutput: set,
        send: level => sent.push(level),
    }, clock);
    return {clock, output, sent: () => sent.splice(0), set, vol};
}

test('the volume from before the phone had them is the one sent back', () => {
    const v = volume();
    v.vol.hold();
    v.set(300);            // the phone's level reached the output
    assert.equal(v.vol.back(), 100);
    v.vol.letGo();
    assert.deepEqual(v.sent(), [100]);
    // The level they send as they come back is answered and not shown.
    assert.equal(v.vol.changed(50, false), false);
    assert.deepEqual(v.sent(), [100]);
    v.clock.pass(1500);
    assert.equal(v.output.volume, 1000);
});

test('a volume the user picks as they come back stays', () => {
    for (const back of [true, false]) {
        const v = volume();
        v.vol.hold();
        if (back)
            v.vol.back();
        v.vol.letGo();
        v.sent();
        v.clock.pass(500);
        v.set(600);
        assert.equal(v.vol.changed(60, false), true);
        v.clock.pass(5000);
        assert.equal(v.output.volume, 600);
        assert.deepEqual(v.sent(), []);
    }
});

test('taken again before the volume was back: the first volume is kept', () => {
    const v = volume();
    v.vol.hold();
    v.set(300);
    v.vol.letGo();
    v.clock.pass(500);
    v.vol.hold();
    v.clock.pass(60000);
    assert.equal(v.output.volume, 300);
    v.vol.letGo();
    v.clock.pass(1500);
    assert.equal(v.output.volume, 1000);
});

test('turned off while the volume is coming back: set at once', () => {
    const v = volume();
    v.vol.hold();
    v.set(300);
    v.vol.letGo();
    v.vol.destroy();
    assert.equal(v.output.volume, 1000);
});

test('no volume is sent without an output, or to a muted one', () => {
    const v = volume();
    v.output.muted = true;
    assert.equal(v.vol.back(), null);
    assert.deepEqual(v.sent(), []);
});
