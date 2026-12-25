// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {inTerminal, isNewer} from '../kelpshell@aicheye/lib/updates.js';

test('a release is newer by its numbers', () => {
    assert.ok(isNewer('v0.1.2', 'v0.1.1'));
    assert.ok(isNewer('v0.10.0', 'v0.9.9'));
    assert.ok(isNewer('v1.0', 'v0.9.9'));
    assert.ok(!isNewer('v0.1.2', 'v0.1.2'));
    assert.ok(!isNewer('v0.1.1', 'v0.1.2'));
    assert.ok(!isNewer('v1.0', 'v1.0.0'));
});

test('a command runs in the terminal that is set', () => {
    assert.deepEqual(inTerminal('ptyxis --new-window', 'true'), ['ptyxis', '--new-window', '--', 'bash', '-c', 'true']);
    assert.deepEqual(inTerminal('/usr/bin/ghostty', 'true'), ['/usr/bin/ghostty', '-e', 'bash', '-c', 'true']);
});
