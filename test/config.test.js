// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {URL} from 'node:url';

import {DEFAULTS, merge, parseConfig} from '../kelpshell@aicheye/lib/defaults.js';
import {validate} from '../kelpshell@aicheye/lib/validate.js';

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

test('comments and trailing commas are left out, and texts stay as they are', () => {
    assert.deepEqual(parseConfig('{"a": [1, 2, /* x */ ], // y\n "b": {"c": 1,\n}, }'), {a: [1, 2], b: {c: 1}});
    for (const text of ['a,]', 'a, }', 'http://x/*y*/', '\\"//,}', ',', '\\\\'])
        assert.equal(parseConfig(`{"a": "${text}",}`).a, JSON.parse(`"${text}"`));
});

test('a file with nothing in it is a config with nothing in it', () => {
    for (const text of ['', ' \n', '// only this', '/* open', '{}'])
        assert.deepEqual(parseConfig(text), {});
});

test('a file that is no object is an error', () => {
    for (const text of ['[]', '3', 'null', '"x"', '{', '{"a": 1,,}', '[,]'])
        assert.throws(() => parseConfig(text), SyntaxError, text);
});

test('no config is the defaults, with nothing to report', () => {
    assert.deepEqual(validate({}), {values: DEFAULTS, problems: [], unknown: []});
    assert.deepEqual(validate(DEFAULTS), {values: DEFAULTS, problems: [], unknown: []});
});

test('good values are used as they are written', () => {
    const user = {
        sidebar: {width: 200, statusFill: ['nightLight']},
        layout: {presetWidths: [1, 0.25], centerFocusedColumn: 'always'},
        launcher: {bangs: {rs: 'https://docs.rs/%s'}},
        keybindings: {files: []},
    };
    const {values, problems, unknown} = validate(user);
    assert.deepEqual(values, merge(DEFAULTS, user));
    assert.deepEqual([problems, unknown], [[], []]);
});

test('a number out of its limits is moved to the nearest', () => {
    const {values, problems} = validate({theme: {blur: 1e9, opacity: -1}, gestures: {sensitivity: 0}});
    assert.deepEqual([values.theme.blur, values.theme.opacity, values.gestures.sensitivity], [6, 0, 0.1]);
    assert.equal(problems.length, 3);
});

test('a value of another kind gives the default', () => {
    for (const bad of [null, 'x', [], {}, true]) {
        const {values, problems} = validate({sidebar: {width: bad}});
        assert.equal(values.sidebar.width, DEFAULTS.sidebar.width);
        assert.equal(problems.length, 1);
    }
    for (const bad of [null, 1, 'x', []]) {
        const {values, problems} = validate({sidebar: bad});
        assert.deepEqual(values.sidebar, DEFAULTS.sidebar);
        assert.equal(problems.length, 1);
    }
    assert.deepEqual(validate({keybindings: {files: '<Super>x'}}).values.keybindings.files, ['<Super>e']);
    assert.equal(validate({layout: {centerFocusedColumn: 'maybe'}}).values.layout.centerFocusedColumn, 'never');
});

test('items of a list that are not valid are left out', () => {
    const {values, problems} = validate({
        layout: {presetWidths: [0.5, 'x', 0, 2, null], float: ['a', 1]},
        windows: {rules: [{match: 'a'}, {match: ''}, null, 'b', {workspace: 1}]},
    });
    assert.deepEqual(values.layout.presetWidths, [0.5]);
    assert.deepEqual(values.layout.float, ['a']);
    assert.deepEqual(values.windows.rules, [{match: 'a'}]);
    assert.equal(problems.length, 9);
});

test('options there are none of are listed, and change nothing', () => {
    const {values, problems, unknown} = validate(JSON.parse(
        '{"sidbar": {}, "layout": {"gaps": 1, "constructor": 1}, "__proto__": {"x": 1}}'));
    assert.deepEqual(unknown, ['sidbar', 'layout.gaps', 'layout.constructor', '__proto__']);
    assert.deepEqual(problems, []);
    assert.equal(values.layout.gap, DEFAULTS.layout.gap);
    assert.equal({}.x, undefined);
});

test('the defaults are never changed by a config', () => {
    const before = JSON.parse(JSON.stringify(DEFAULTS));
    validate({sidebar: {width: 1}, launcher: {bangs: {a: 'b'}}, layout: {float: ['x', 1]}});
    assert.deepEqual(DEFAULTS, before);
});

test('package.json and metadata.json have the same version', () => {
    assert.equal(json('../kelpshell@aicheye/metadata.json')['version-name'], json('../package.json').version);
    assert.equal(json('../package-lock.json').version, json('../package.json').version);
});
