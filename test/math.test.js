// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {createCipheriv, randomBytes} from 'node:crypto';
import {test} from 'node:test';

import {aesDecrypt, aesEncrypt} from '../kelpshell@aicheye/lib/aes.js';
import {Spring, rubberBand} from '../kelpshell@aicheye/lib/spring.js';

const bytes = hex => Uint8Array.from(Buffer.from(hex, 'hex'));

test('AES-128 gives what FIPS 197 and OpenSSL give', () => {
    const key = bytes('000102030405060708090a0b0c0d0e0f');
    const plain = bytes('00112233445566778899aabbccddeeff');
    assert.deepEqual(aesEncrypt(key, plain), bytes('69c4e0d86a7b0430d8cdb78070b4c55a'));
    for (let i = 0; i < 200; i++) {
        const k = randomBytes(16), block = randomBytes(16);
        const cipher = createCipheriv('aes-128-ecb', k, null).setAutoPadding(false);
        const wanted = Uint8Array.from(cipher.update(block));
        assert.deepEqual(aesEncrypt(k, block), wanted);
        assert.deepEqual(aesDecrypt(k, wanted), Uint8Array.from(block));
    }
});

test('a spring comes to rest at its target, whatever the frame time', () => {
    for (const zeta of [0.2, 0.7, 1, 3]) {
        for (const dt of [1 / 240, 1 / 60, 0.25, 10]) {
            const spring = new Spring(0);
            spring.target = 1000;
            for (let t = 0; t < 60 && !spring.atRest; t += dt)
                spring.step(dt, Math.sqrt(800), zeta);
            assert.ok(spring.atRest && spring.value === 1000, `zeta ${zeta}, dt ${dt}`);
        }
    }
});

test('a critically damped spring does not overshoot', () => {
    const spring = new Spring(0);
    spring.target = 100;
    let last = 0;
    while (!spring.atRest) {
        spring.step(1 / 60, Math.sqrt(800), 1);
        assert.ok(spring.value >= last && spring.value <= 100);
        last = spring.value;
    }
});

test('a pull past an end never reaches its size', () => {
    assert.equal(rubberBand(0, 100), 0);
    assert.ok(rubberBand(50, 100) < rubberBand(500, 100) && rubberBand(1e6, 100) < 100);
});
