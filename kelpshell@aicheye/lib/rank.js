// SPDX-License-Identifier: GPL-3.0-or-later

// How the launcher orders what it finds. A row's score is the sum of:
//
//   match    how the typed text fits the row, in classes that are 20 apart:
//            the same text 120, the start 98 to 100, the start of a word 78 to 80,
//            inside a word 58 to 60, letters that are apart up to 35
//   habit    how much the row is used, whatever was typed: at most HABIT_MAX,
//            less than what is between two classes, so it only orders the
//            rows that fit equally well
//   learned  what was picked for this text, or for a longer one that starts
//            with it (lib/picks.js): the only part that lifts a row over one
//            that fits better
//
// The order of these is that of Raycast's root search, as its manual has it:
// https://manual.raycast.com/search-bar#how-ranking-works

// Taken off for each letter that the text is longer, or that comes before
// the match, for up to 20 letters.
const PER_LETTER = 0.1;
const LETTERS_MAX = 20;

const SAME = 120;
const START = 100;
const WORD = 80;
const INSIDE = 60;
const APART = 35;
const APART_MIN = 5;
// Letters that each start a word: "vsc" for Visual Studio Code.
const INITIALS = 78;

// The most that an app gets for being among the most used of GNOME, for how
// many places there it does, and for having a window.
const USED = 8;
const USED_PLACES = 12;
const RUNNING = 1;
// The most that picks with any text add, see Picks.scores().
export const PICKED_ANY = 8;
export const HABIT_MAX = USED + RUNNING + PICKED_ANY;

const isBoundary = c => c === undefined || /[\s\-_./]/.test(c);
const off = letters => Math.min(LETTERS_MAX, letters) * PER_LETTER;

/**
 * How well text fits query, both in lower case, with the letters of query
 * next to each other. 0: not at all. 100 and more is the same text.
 */
export function matchScore(query, text) {
    if (!query || !text)
        return 0;
    if (text === query)
        return SAME;
    const first = text.indexOf(query);
    if (first < 0)
        return 0;
    // A whole word goes before the start of a longer one.
    const whole = at => isBoundary(text[at + query.length]);
    if (first === 0)
        return START - (whole(0) ? PER_LETTER : off(text.length - query.length));
    let word = -1;
    for (let at = first; at >= 0; at = text.indexOf(query, at + 1)) {
        if (!isBoundary(text[at - 1]))
            continue;
        if (whole(at))
            return WORD;
        if (word < 0)
            word = at;
    }
    return word >= 0 ? WORD - off(word) : INSIDE - off(first);
}

/**
 * matchScore(), or how well the letters of query fit when they are apart, for
 * a name: "vsc" and "vis code" for Visual Studio Code, "msg" for Messages.
 * The first letter has to start a word.
 */
export function nameScore(query, name) {
    const score = matchScore(query, name);
    const letters = query.replace(/\s+/g, '');
    if (score > 0 || letters.length < 2)
        return score;
    const starts = [];
    for (let i = 0; i < name.length; i++) {
        if (!isBoundary(name[i]) && isBoundary(name[i - 1]))
            starts.push(i);
    }

    // Each letter starts a word, or follows the one before it.
    let ends = starts.filter(i => name[i] === letters[0]);
    for (let n = 1; n < letters.length && ends.length; n++) {
        const next = new Set(ends.map(i => i + 1));
        for (const i of starts) {
            if (i > ends[0])
                next.add(i);
        }
        ends = [...next].filter(i => name[i] === letters[n]).sort((a, b) => a - b);
    }
    if (ends.length)
        return INITIALS;

    let gaps = Infinity;
    for (const start of starts) {
        if (name[start] !== letters[0])
            continue;
        let at = start;
        for (let n = 1; n < letters.length && at >= 0; n++)
            at = name.indexOf(letters[n], at + 1);
        if (at >= 0)
            gaps = Math.min(gaps, at - start + 1 - letters.length);
    }
    return gaps < Infinity ? Math.max(APART_MIN, APART - gaps) : 0;
}

/**
 * How well an app fits query: {name, generic, exec, keywords}, in lower case.
 * Letters that are apart are for the name only. In the keywords they are in
 * most apps: "clau" found Disk Usage Analyzer.
 */
export function appScore(query, {name, generic, exec, keywords}) {
    return Math.max(
        nameScore(query, name),
        matchScore(query, generic) * 0.7,
        matchScore(query, exec) * 0.7,
        ...keywords.map(k => matchScore(query, k) * 0.6));
}

/** The habit of an app: place among the most used of GNOME from 0, or undefined. */
export function usedScore(place, running) {
    return USED * Math.max(0, 1 - (place ?? USED_PLACES) / USED_PLACES) + (running ? RUNNING : 0);
}
