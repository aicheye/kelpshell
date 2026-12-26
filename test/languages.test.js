// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {URL} from 'node:url';

import {languagesOf, parseInstalled, parseTable} from '../kelpshell@aicheye/lib/languages.js';

const table = parseTable(readFileSync(new URL('../kelpshell@aicheye/data/languages.txt', import.meta.url), 'utf8'));

test('text is read in the languages of the session, and in English', () => {
    const of = (...locales) => languagesOf(locales, table).join('+');
    // As GLib.get_language_names() has them.
    assert.equal(of('fr_CA.UTF-8', 'fr_CA', 'fr.UTF-8', 'fr', 'C'), 'fra+eng');
    assert.equal(of('en_CA.UTF-8', 'en_CA', 'en.UTF-8', 'en', 'C'), 'eng');
    assert.equal(of('zh_TW.UTF-8', 'zh_TW', 'zh.UTF-8', 'zh', 'C'), 'chi_tra+eng');
    assert.equal(of('zh_CN', 'zh'), 'chi_sim+eng');
    assert.equal(of('sr_RS.UTF-8@latin', 'sr'), 'srp_latn+eng');
    assert.equal(of('en_GB', 'en', 'de_DE', 'de'), 'eng+deu');
    assert.equal(of('xx_XX', 'C', 'POSIX'), 'eng');
});

test('the list of tesseract has a title', () => {
    assert.deepEqual(parseInstalled('List of available languages in "/usr/share/tessdata/" (2):\neng\nosd\n'), ['eng', 'osd']);
});
