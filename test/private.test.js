// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {fresh, siteOf} from '../kelpshell@aicheye/lib/private.js';

test('the log has the site of an address, and no token', () => {
    assert.equal(siteOf('https://i.scdn.co/image/ab67'), 'i.scdn.co');
    assert.equal(siteOf('http://me:secret@music.local:8096/a.jpg?api_key=secret'), 'music.local:8096');
    assert.equal(siteOf('https://music.local?token=secret@x'), 'music.local');
    assert.equal(siteOf('file:///home/me/cover.png'), 'a file');
});

test('entries are forgotten once they are too old', () => {
    const now = 100 * 60000;
    const entries = [{at: now}, {at: now - 59 * 60000}, {at: now - 60 * 60000}];
    assert.deepEqual(fresh(entries, 60, now), entries.slice(0, 2));
    assert.equal(fresh(entries, 0, now), entries);
});
