// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {Picks} from '../kelpshell@aicheye/lib/picks.js';
import {HABIT_MAX, appScore, matchScore, usedScore} from '../kelpshell@aicheye/lib/rank.js';

const DAY = 24 * 3600 * 1000;
const app = (name, more = {}) => ({name, generic: '', exec: '', keywords: [], ...more});
const APPS = [
    app('obs studio'), app('obsidian'), app('calculator'), app('calendar'), app('files', {exec: 'nautilus'}),
    app('firefox', {generic: 'web browser', keywords: ['internet', 'www']}),
    app('visual studio code', {exec: 'code'}), app('text editor'), app('messages'), app('slack'),
    app('ptyxis', {keywords: ['terminal', 'shell']}), app('termius'),
    app('disk usage analyzer', {keywords: ['storage', 'cleanup']}), app('system monitor'),
];

/** Picks that are not read from or written to the disk. */
function picksOf(list, at = Date.now()) {
    const picks = Object.create(Picks.prototype);
    picks._texts = new Map();
    for (const [text, key, n = 1] of list) {
        for (let i = 0; i < n; i++)
            picks._count(text, key, at);
    }
    return picks;
}

/** The names found for query, the first one first. */
function search(query, picks = picksOf([]), used = []) {
    const learned = picks.scores(query);
    return APPS.map(a => [appScore(query, a), a.name])
        .filter(([score]) => score > 0)
        .map(([score, name]) => [score + (learned.get(name) ?? 0) +
            usedScore(used.includes(name) ? used.indexOf(name) : undefined, false), name])
        .sort((a, b) => b[0] - a[0]).map(([, name]) => name);
}

test('a better fit is more than all habit together', () => {
    const pad = 'x'.repeat(40);
    const classes = ['code', `code${pad}`, `${pad} codes`, `${pad}code`].map(text => matchScore('code', text));
    for (let i = 1; i < classes.length; i++)
        assert.ok(classes[i - 1] - classes[i] > HABIT_MAX, `${classes}`);
    assert.ok(matchScore('code', 'code') >= 100);
    assert.ok(matchScore('text', 'text editor') < 100);
});

test('names are found by initials and by letters that are apart', () => {
    assert.equal(search('vsc')[0], 'visual studio code');
    assert.equal(search('vis code')[0], 'visual studio code');
    assert.equal(search('sm')[0], 'system monitor');
    assert.equal(search('msg')[0], 'messages');
    assert.equal(search('slk')[0], 'slack');
    // The first letter starts a word, and keywords have to have the text in one piece.
    assert.deepEqual(search('clau'), []);
    assert.deepEqual(search('cal'), ['calendar', 'calculator']);
    // A whole word is before the start of another.
    assert.ok(matchScore('code', 'visual studio code') > matchScore('code', 'my codes'));
});

test('what is picked for a text is first for it, and for less and less of it', () => {
    assert.equal(search('cal')[0], 'calendar');
    assert.equal(search('cal', picksOf([['cal', 'calculator']]))[0], 'calculator');
    assert.equal(search('f')[0], 'files');
    assert.equal(search('f', picksOf([['firefox', 'firefox', 1]]))[0], 'firefox');
    // Over a name that fits better, after a few picks.
    assert.equal(search('term')[0], 'termius');
    assert.equal(search('term', picksOf([['term', 'ptyxis', 1]]))[0], 'termius');
    assert.equal(search('term', picksOf([['term', 'ptyxis', 4]]))[0], 'ptyxis');
    // The one picked more stays first, however often both are.
    assert.equal(search('cal', picksOf([['cal', 'calculator', 60], ['cal', 'calendar', 40]]))[0], 'calculator');
});

test('a longer text finds what fits it, not what the shorter one was for', () => {
    const picks = picksOf([['obs', 'obs studio', 50]]);
    assert.equal(search('obs', picks)[0], 'obs studio');
    assert.equal(search('obsi', picks)[0], 'obsidian');
    // Of two that fit equally it stays the same one.
    assert.equal(search('cal', picksOf([['ca', 'calculator']]))[0], 'calculator');
});

test('use orders only what fits equally well', () => {
    assert.equal(search('f', picksOf([]), ['firefox'])[0], 'firefox');
    const picks = picksOf([['web', 'firefox', 100]]);
    assert.equal(search('te', picks, ['visual studio code'])[0], 'termius');
    assert.equal(search('in', picks, ['firefox']).includes('files'), false);
    assert.ok(picks.scores('zzz').get('firefox') < 8);
});

test('picks count less with time, also when there is a new one', () => {
    const now = Date.now();
    const picks = picksOf([['cal', 'calculator', 20]], now - 300 * DAY);
    for (let i = 0; i < 2; i++)
        picks._count('cal', 'calendar', now);
    assert.equal(search('cal', picks)[0], 'calendar');
    picks._count('cal', 'calculator', now);
    assert.ok(picks._texts.get('cal').get('calculator').n < 1.1);
    assert.equal(search('cal', picks)[0], 'calendar');
});
