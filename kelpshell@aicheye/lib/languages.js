// SPDX-License-Identifier: GPL-3.0-or-later

// Which languages tesseract reads: those of the session that are installed,
// and English, whose words are on most screens. install.sh installs the same
// ones, from the same table: data/languages.txt has a line for each locale,
// with tesseract's name of the language after it.

/** The table of data/languages.txt: locale -> tesseract's name. */
export function parseTable(text) {
    return new Map(text.split('\n').filter(Boolean).map(line => line.split(' ')));
}

/**
 * Tesseract's names for the locales, such as "fr_CA.UTF-8" or "sr_RS@latin", in
 * their order, one for each language: GLib gives "zh_TW" and then "zh", which
 * alone is another script.
 */
export function languagesOf(locales, table) {
    const found = new Map();   // the language of the locale -> tesseract's name
    for (const locale of locales) {
        const [, language, country = '', script = ''] =
            /^([a-z]+)(_[A-Z]+)?(?:\.[^@]*)?(@.*)?$/.exec(locale) ?? [];
        const name = table.get(language + country) ?? table.get(language + script) ?? table.get(language);
        if (name && !found.has(language))
            found.set(language, name);
    }
    return [...new Set([...found.values(), 'eng'])];
}

/** What tesseract --list-langs prints, as a list. Its first line is a title. */
export function parseInstalled(text) {
    return text.trim().split('\n').slice(1).map(line => line.trim());
}
