// SPDX-License-Identifier: GPL-3.0-or-later

// Checks for the settings window, run by npm run lint: every option of
// lib/defaults.js has a row in prefs/options.js, every number a limit in
// lib/validate.js, config.example.jsonc shows the defaults, and prefs/jsonc.js
// changes one value of a config file and nothing else.

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {URL} from 'node:url';

import {DEFAULTS, isPlainObject, stripJsonc} from '../kelpshell@aicheye/lib/defaults.js';
import {LIMITS} from '../kelpshell@aicheye/lib/validate.js';
import {edit} from '../kelpshell@aicheye/prefs/jsonc.js';
import {PAGES} from '../kelpshell@aicheye/prefs/options.js';

const FREE = ['launcher.bangs'];   // maps whose keys are the user's

function paths(values, head = '') {
    return Object.entries(values).flatMap(([key, value]) =>
        isPlainObject(value) && !FREE.includes(`${head}${key}`)
            ? paths(value, `${head}${key}.`) : [`${head}${key}`]);
}

const rows = PAGES.flatMap(page => page.groups.flatMap(group => group.rows.map(([path]) => path)));
assert.deepEqual([...rows].sort(), paths(DEFAULTS).sort(), 'options and rows differ');

// The limits hold the default and all that the window offers.
const valueOf = path => path.split('.').reduce((v, key) => v[key], DEFAULTS);
const numbers = paths(DEFAULTS).filter(path => typeof valueOf(path) === 'number');
assert.deepEqual(Object.keys(LIMITS).sort(), numbers.sort(), 'numbers and limits differ');
for (const [path, , type, more] of PAGES.flatMap(page => page.groups.flatMap(group => group.rows))) {
    if (type !== 'number')
        continue;
    const [low, high] = LIMITS[path];
    assert.ok(low <= more.min && more.max <= high, `${path}: the window goes past the limits`);
    assert.ok(more.min <= valueOf(path) && valueOf(path) <= more.max, `${path}: the default is out of range`);
}

const read = text => JSON.parse(stripJsonc(text));
const comments = text => text.match(/(?<!:)\/\//g).length;

// Every option of the example, changed in turn.
const example = readFileSync(new URL('../config.example.jsonc', import.meta.url), 'utf8');
assert.deepEqual(read(example), DEFAULTS, 'config.example.jsonc does not show the defaults');
for (const path of rows.map(row => row.split('.'))) {
    const wanted = read(example);
    wanted[path[0]] ??= {};
    wanted[path[0]][path[1]] = ['new', 1];
    const text = edit(example, path, ['new', 1]);
    assert.deepEqual(read(text), wanted, path.join('.'));
    assert.equal(comments(text), comments(example), path.join('.'));
}

const CASES = [
    ['', ['a', 'b'], 1, '{\n  "a": {"b": 1}\n}\n'],
    ['// mine\n', ['a'], 1, '// mine\n{\n  "a": 1\n}\n'],
    ['{}', ['a'], 1, '{\n  "a": 1\n}'],
    ['{"a": 1}', ['b'], 2, '{"a": 1, "b": 2}'],
    ['{\n    "a": 1 // one, two\n}', ['b'], 2, '{\n    "a": 1, // one, two\n    "b": 2\n}'],
    ['{\n  "a": 1, // one\n}', ['b'], 2, '{\n  "a": 1, // one\n  "b": 2\n}'],
    ['{"a": 1, "a": 2}', ['a'], 3, '{"a": 1, "a": 3}'],
    ['{"a": 5}', ['a', 'b'], 1, '{"a": {"b": 1}}'],
    ['{"a": "}, // \\" x"}', ['a'], 'y', '{"a": "y"}'],
    ['{"a": []}', ['a', 0], 1, '{"a": [1]}'],
    ['{"a": [1, 2, 3]}', ['a', 1], undefined, '{"a": [1, 3]}'],
    ['{"a": [1, 2]}', ['a', 1], undefined, '{"a": [1]}'],
    ['{"a": [1]}', ['a', 0], undefined, '{"a": []}'],
    ['{"a": [\n  {"m": 1}, // one\n  {"m": 2}  // two\n]}', ['a', 1, 'w'], 0.5,
        '{"a": [\n  {"m": 1}, // one\n  {"m": 2, "w": 0.5}  // two\n]}'],
    ['{"a": [\n  1, // one\n  2  // two\n]}', ['a', 1], undefined, '{"a": [\n  1 // one\n    // two\n]}'],
    ['{"a": 1}', ['b'], undefined, '{"a": 1}'],
];
for (const [text, path, value, wanted] of CASES)
    assert.equal(edit(text, path, value), wanted);
assert.throws(() => edit('{"a": 1', ['a'], 2), SyntaxError);
