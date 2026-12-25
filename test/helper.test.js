// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {isHelper} from '../kelpshell@aicheye/lib/tiling.js';

const helper = (cls, title) => isHelper({get_wm_class: () => cls, get_title: () => title});

test('the window of wl-copy is known in every version, and no other is', () => {
    assert.ok(helper('io.github.bugaevc.wl-clipboard', null));
    assert.ok(helper(null, 'wl-clipboard'));   // up to 2.2.1
    assert.ok(!helper('org.gnome.Ptyxis', 'wl-clipboard'));
    assert.ok(!helper(null, null));
});
