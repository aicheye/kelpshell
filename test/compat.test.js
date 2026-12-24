// SPDX-License-Identifier: GPL-3.0-or-later

// What the patches for the older GNOME versions work out for themselves
// (lib/edid.js, lib/gnome46.js).

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {URL} from 'node:url';

import {parseEdid} from '../kelpshell@aicheye/lib/edid.js';
import {writeOutAccent} from '../kelpshell@aicheye/lib/gnome46.js';

const text = (tag, words) => [0, 0, 0, tag, 0, ...[...`${words}\n`.padEnd(13)].map(c => c.charCodeAt(0))];

function edid(blocks) {
    const bytes = new Uint8Array(128);
    bytes.set([0, 255, 255, 255, 255, 255, 255, 0]);
    // DEL, product 0xa0b1, serial number 0x01020304, 60 cm by 34 cm.
    bytes.set([0x10, 0xac, 0xb1, 0xa0, 4, 3, 2, 1], 8);
    bytes.set([60, 34], 21);
    blocks.forEach((block, i) => bytes.set(block, 72 + i * 18));
    return bytes;
}

test('a monitor is named by its EDID as Mutter names it', () => {
    const named = parseEdid(edid([text(0xfc, 'DELL U2720Q'), text(0xff, 'ABC123')]));
    assert.equal(named.vendor, 'DEL');
    assert.equal(named.product, 'DELL U2720Q');
    assert.equal(named.serial, 'ABC123');
    assert.equal(Math.round(named.inches), 27);
    // Without the texts, by its numbers.
    const plain = parseEdid(edid([]));
    assert.equal(plain.product, '0xa0b1');
    assert.equal(plain.serial, '0x01020304');
    assert.equal(parseEdid(new Uint8Array(0)), null);
    assert.equal(parseEdid(new Uint8Array(128)), null);
});

test('the accent colour is written out for GNOME 46', () => {
    assert.equal(writeOutAccent('color: -st-accent-color;'), 'color: #3584e4;');
    assert.equal(writeOutAccent('color: st-transparentize(-st-accent-color, 0.3);'),
        'color: rgba(53, 132, 228, 0.700);');
    assert.equal(writeOutAccent('color: st-transparentize(st-mix(-st-accent-color, #ffffff, 60%), 0.2);'),
        'color: rgba(134, 181, 239, 0.800);');
    assert.equal(writeOutAccent('color: st-lighten(#808080, 10%);'), 'color: #9a9a9a;');
    // Nothing that GNOME 46 does not know is left in either style.
    for (const style of ['dark', 'light']) {
        const css = readFileSync(new URL(`../kelpshell@aicheye/stylesheet-${style}.css`, import.meta.url), 'utf8');
        assert.doesNotMatch(writeOutAccent(css), /-st-accent|st-(mix|lighten|darken|transparentize)\(/);
    }
});
