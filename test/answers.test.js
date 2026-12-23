// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
    arithmetic, convertCurrency, convertUnits, currencyQuery, durationSeconds, durationText,
    evaluate, parseDuration, secondsText,
} from '../kelpshell@aicheye/lib/answers.js';
import {bangQuery, bangs} from '../kelpshell@aicheye/lib/verbs.js';

test('arithmetic', () => {
    const cases = {
        '2+3*4': 14, '(2+3)*4': 20, '2^3^2': 512, '-2^2': -4, '10 % 4': 2, '1/4': 0.25,
        'sqrt(16)+1': 5, '2*pi': 2 * Math.PI, '1e3+1': 1001, '.5*2': 1,
        '1,5+1': 2.5, '1,000*2': 2000, '1,234,567.5+0.5': 1234568, '0,125*8': 1, '12,3456*1': 12.3456,
    };
    for (const [text, value] of Object.entries(cases))
        assert.equal(evaluate(text), value, text);
    for (const text of ['', '2+', '(2', '2)', '1/0', 'foo(2)', 'constructor', 'constructor(2)', '2 $ 3', '1..2'])
        assert.equal(evaluate(text), null, text);
    assert.equal(arithmetic('0.1+0.2').copy, '0.3');
    assert.equal(arithmetic('firefox'), null);
    assert.equal(arithmetic('2026'), null);
});

test('units', () => {
    const cases = {
        '5 km in m': '5000', '0 c to f': '32', '1,000 m in km': '1', '1,5 km in m': '1500',
        '1,000 kg': '2204.623', '2*3 km in m': '6000',
    };
    for (const [text, value] of Object.entries(cases))
        assert.equal(convertUnits(text)?.copy, value, text);
    for (const text of ['5 km in kg', '5 km in km', '5 constructor in m', 'km'])
        assert.equal(convertUnits(text), null, text);
});

test('currencies', () => {
    assert.deepEqual(currencyQuery('100 usd to cad'), {amount: 100, from: 'USD', to: 'CAD'});
    assert.deepEqual(currencyQuery('$1,234.50 in euro'), {amount: 1234.5, from: 'USD', to: 'EUR'});
    assert.deepEqual(currencyQuery('0,125 usd in eur'), {amount: 0.125, from: 'USD', to: 'EUR'});
    assert.deepEqual(currencyQuery('usd to cad'), {amount: 1, from: 'USD', to: 'CAD'});
    for (const text of ['5 constructor in usd', '5 km in m', 'usd', '$5€ in usd'])
        assert.equal(currencyQuery(text), null, text);
    const query = {amount: 10, from: 'USD', to: 'CAD'};
    assert.equal(convertCurrency(query, {get: () => null, failed: true}).copy, null);
});

test('durations', () => {
    assert.equal(durationSeconds(parseDuration('1h 30m')), 5400);
    assert.equal(durationSeconds(parseDuration('2 days and 1.5 hours')), 178200);
    assert.equal(durationText(parseDuration('1h 2m')), '1 hour 2 minutes');
    for (const text of ['', '5', '5 foo', '1h x', 'h'])
        assert.equal(parseDuration(text), null, text);
    assert.equal(secondsText(272), '4 min 32 s');
    assert.equal(secondsText(0), '0 s');
    assert.equal(secondsText(183600), '2 d 3 h');
});

test('bangs', () => {
    assert.deepEqual(bangQuery('!gh gnome shell'), {name: 'gh', terms: 'gnome shell'});
    assert.deepEqual(bangQuery('gnome shell !GH'), {name: 'gh', terms: 'gnome shell'});
    assert.deepEqual(bangQuery('!g'), {name: 'g', terms: ''});
    assert.equal(bangQuery('hello world!'), null);
    const all = bangs({RS: 'https://docs.rs/%s', g: {name: 'Mine', url: 'https://x/%s'}, bad: 'https://x', no: null});
    assert.deepEqual(all.get('rs'), ['RS', 'https://docs.rs/%s']);
    assert.deepEqual(all.get('g'), ['Mine', 'https://x/%s']);
    assert.ok(!all.has('bad') && !all.has('no') && all.has('gh'));
});
