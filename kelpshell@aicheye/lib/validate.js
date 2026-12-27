// SPDX-License-Identifier: GPL-3.0-or-later

// What the shell accepts from the config file. A value that would break the
// layout or stop the shell never reaches the rest of the code: it is moved
// to the nearest one allowed, or replaced by the default, and reported.
//
// The settings window offers narrower ranges (prefs/options.js). A file may
// go past those, up to the limits here.

import {DEFAULTS, isPlainObject, merge} from './defaults.js';

// path -> [lowest, highest]. dev/options-check.js fails for a number of
// DEFAULTS that is missing here.
export const LIMITS = {
    'sidebar.width': [40, 2000],
    'sidebar.collapsedWidth': [24, 1000],
    'sidebar.margin': [0, 500],
    'sidebar.gap': [0, 500],
    'sidebar.previewDelay': [0, 60000],
    'sidebar.notifications': [0, 100],
    'layout.gap': [0, 500],
    'layout.defaultWidth': [0.05, 1],
    'focusRing.width': [0, 100],
    'focusRing.radius': [0, 500],
    'windows.unfocusedScale': [0.5, 1],
    'dropdown.width': [0.2, 1],
    'dropdown.height': [0.2, 1],
    'animation.stiffness': [1, 100000],
    'animation.damping': [0.2, 20],
    'theme.opacity': [0, 1],
    'theme.tintStrength': [0, 1],
    'theme.saturation': [0, 20],
    'theme.blur': [0, 6],
    'theme.liveBlurTint': [0, 1],
    'theme.shade': [0, 1],
    'theme.shadeRamp': [0, 0.999],
    'theme.lockTint': [0, 1],
    'launcher.width': [200, 10000],
    'launcher.maxResults': [1, 100],
    'scroll.speed': [0.01, 100],
    'clipboard.size': [1, 1000],
    'clipboard.forgetAfter': [0, 100000],
    'powerSaver.animationTime': [0.1, 1],
    'airpods.conversationVolume': [0, 1],
    'gestures.sensitivity': [0.1, 10],
};

// path -> the values there are.
export const CHOICES = {
    'layout.centerFocusedColumn': ['never', 'always'],
    'notifications.bannerPosition': ['sidebar', 'left', 'center', 'right'],
};

const isText = v => typeof v === 'string';
const hasMatch = v => isPlainObject(v) && isText(v.match) && v.match.trim() !== '';

// path -> whether an item of the list is valid. 'keybindings' is for each of them.
const ITEMS = {
    'sidebar.statusFill': v => ['powerMode', 'bluetooth', 'nightLight'].includes(v),
    'layout.presetWidths': v => typeof v === 'number' && v > 0 && v <= 1,
    'layout.float': isText,
    'layout.above': isText,
    'windows.crop': hasMatch,
    'windows.rules': hasMatch,
    'scroll.apps': hasMatch,
    'keybindings': isText,
};

const show = value => JSON.stringify(value);

function kind(value) {
    if (Array.isArray(value))
        return 'a list';
    if (isPlainObject(value))
        return 'an object';
    return {string: 'a text', number: 'a number', boolean: 'true or false'}[typeof value];
}

/** One value: the value to use. Says to report() what was wrong with it. */
function checked(path, section, value, initial, report) {
    if (kind(value) !== kind(initial)) {
        report(`${path} must be ${kind(initial)}, not ${show(value)}`);
        return initial;
    }
    if (typeof value === 'number') {
        const [low, high] = LIMITS[path] ?? [-Infinity, Infinity];
        // JSON has numbers too large for a double: 1e999 is read as Infinity.
        if (value < low || value > high)
            report(`${path} must be from ${low} to ${high}`);
        return Math.min(high, Math.max(low, value));
    }
    if (CHOICES[path] && !CHOICES[path].includes(value)) {
        report(`${path} must be one of ${CHOICES[path].map(show).join(', ')}, not ${show(value)}`);
        return initial;
    }
    const valid = ITEMS[path] ?? ITEMS[section];
    if (Array.isArray(value) && valid) {
        return value.filter(item => {
            const good = valid(item);
            if (!good)
                report(`${path} has an item that is not valid: ${show(item)}`);
            return good;
        });
    }
    return value;
}

/**
 * The values of a config file's object over the defaults, all of them safe
 * to use: {values, problems, unknown}. problems says what was not used as
 * written; unknown lists the options there are none of, such as those of
 * another version, which change nothing.
 */
export function validate(user) {
    const problems = [];
    const unknown = [];
    const report = text => problems.push(text);
    const values = merge(DEFAULTS, user);
    for (const name of Object.keys(user)) {
        if (!Object.hasOwn(DEFAULTS, name)) {
            unknown.push(name);
            continue;
        }
        if (!isPlainObject(user[name])) {
            report(`${name} must be an object, not ${show(user[name])}`);
            continue;
        }
        for (const [key, value] of Object.entries(user[name])) {
            if (Object.hasOwn(DEFAULTS[name], key))
                values[name][key] = checked(`${name}.${key}`, name, value, DEFAULTS[name][key], report);
            else
                unknown.push(`${name}.${key}`);
        }
    }
    return {values, problems, unknown};
}
