// SPDX-License-Identifier: GPL-3.0-or-later

// Changes to one value in the text of the config file. Everything else in
// the text, its comments included, stays as it was written.

function isObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** A value as the config file writes it: a list or a small map on one line. */
export function format(value) {
    if (Array.isArray(value))
        return `[${value.map(format).join(', ')}]`;
    if (isObject(value)) {
        const members = Object.entries(value).filter(([, v]) => v !== undefined);
        return `{${members.map(([k, v]) => `${JSON.stringify(k)}: ${format(v)}`).join(', ')}}`;
    }
    return JSON.stringify(value);
}

/** Where the blanks and the comments that start at i end. */
function skip(text, i) {
    for (;;) {
        while (i < text.length && /\s/.test(text[i]))
            i++;
        if (text.startsWith('//', i)) {
            const end = text.indexOf('\n', i);
            i = end < 0 ? text.length : end;
        } else if (text.startsWith('/*', i)) {
            const end = text.indexOf('*/', i + 2);
            i = end < 0 ? text.length : end + 2;
        } else {
            return i;
        }
    }
}

function stringEnd(text, i) {
    for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '\\')
            i++;
    }
    return i + 1;
}

/**
 * The value at i: {type, start, end, members}. A member of an object or a
 * list is {key, start, value, comma}; start is where its key (in a list: its
 * value) starts, and comma is the place of the comma after it, or -1.
 */
function parse(text, i) {
    const start = i;
    const c = text[i];
    if (c === '"')
        return {type: 'scalar', start, end: stringEnd(text, i)};
    if (c !== '{' && c !== '[') {
        while (i < text.length && !/[\s,\]}/]/.test(text[i]))
            i++;
        if (i === start)
            throw new SyntaxError(`no value at ${i}`);
        return {type: 'scalar', start, end: i};
    }
    const type = c === '{' ? 'object' : 'array';
    const close = c === '{' ? '}' : ']';
    const members = [];
    i = skip(text, i + 1);
    while (text[i] !== close) {
        if (i >= text.length)
            throw new SyntaxError(`no ${close}`);
        const member = {key: members.length, start: i, comma: -1};
        if (type === 'object') {
            if (text[i] !== '"')
                throw new SyntaxError(`no key at ${i}`);
            const end = stringEnd(text, i);
            member.key = JSON.parse(text.slice(i, end));
            i = skip(text, end);
            if (text[i] !== ':')
                throw new SyntaxError(`no colon at ${i}`);
            i = skip(text, i + 1);
        }
        member.value = parse(text, i);
        members.push(member);
        i = skip(text, member.value.end);
        if (text[i] === ',') {
            member.comma = i;
            i = skip(text, i + 1);
        } else if (text[i] !== close) {
            throw new SyntaxError(`no comma at ${i}`);
        }
    }
    return {type, start, end: i + 1, members};
}

/** The member of a value with the key. Of two, the last counts, as in JSON.parse. */
function find(node, key) {
    if (node.type === 'scalar' || (node.type === 'array') !== (typeof key === 'number'))
        return null;
    return node.members.findLast(m => m.key === key) ?? null;
}

/** The blanks at the start of the line that i is on. */
function indentAt(text, i) {
    return /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', i - 1) + 1))[0];
}

function insert(text, node, key, written) {
    const member = node.type === 'array' ? written : `${JSON.stringify(key)}: ${written}`;
    const last = node.members.at(-1);
    const close = node.end - 1;
    const inside = text.slice(node.start + 1, close);
    // After the comments that follow the last member.
    let at = node.start + 1 + inside.trimEnd().length;
    let head = text.slice(0, at);
    if (last && last.comma < 0) {
        head = `${text.slice(0, last.value.end)},${text.slice(last.value.end, at)}`;
        at = close - (inside.length - inside.trimEnd().length);
    }
    if (!inside.includes('\n') && (last || node.type === 'array'))
        return `${head}${last ? ' ' : ''}${member}${text.slice(at)}`;
    const outer = indentAt(text, node.start);
    const firstLine = last && text.slice(text.lastIndexOf('\n', node.members[0].start - 1) + 1,
        node.members[0].start);
    const indent = last && /^[ \t]*$/.test(firstLine) ? firstLine : `${outer}  `;
    const tail = text.slice(at);
    return `${head}\n${indent}${member}${/^[ \t\r]*\n/.test(tail) ? '' : `\n${outer}`}${tail}`;
}

function removeMember(text, node, member) {
    const index = node.members.indexOf(member);
    // With its comma, or as the last one with the comma before it.
    if (member.comma >= 0) {
        const next = node.members[index + 1];
        const between = next ? text.slice(member.comma + 1, next.start) : '';
        const end = next && /^\s*$/.test(between) ? next.start : member.comma + 1;
        return text.slice(0, member.start) + text.slice(end);
    }
    const before = node.members[index - 1];
    if (!before)
        return text.slice(0, member.start) + text.slice(member.value.end);
    const between = text.slice(before.comma + 1, member.start);
    return text.slice(0, before.comma) + (/^\s*$/.test(between) ? '' : between) +
        text.slice(member.value.end);
}

/**
 * The text with the value at the path, a list of keys and of places in
 * lists, changed. undefined removes it. What is missing on the way to it is
 * made. Throws a SyntaxError for a text that cannot be read.
 */
export function edit(text, path, value) {
    let start = skip(text, 0);
    if (start >= text.length) {
        if (value === undefined)
            return text;
        const gap = text && !text.endsWith('\n') ? '\n' : '';
        text += `${gap}{\n}\n`;
        start = skip(text, 0);
    }
    let node = parse(text, start);
    if (skip(text, node.end) < text.length)
        throw new SyntaxError(`more than one value, at ${node.end}`);
    if (node.type !== 'object')
        throw new SyntaxError('not an object');

    for (let i = 0; i < path.length; i++) {
        const member = find(node, path[i]);
        const rest = path.slice(i + 1);
        const whole = () => rest.reduceRight((inner, key) => ({[key]: inner}), value);
        if (!member)
            return value === undefined ? text : insert(text, node, path[i], format(whole()));
        if (rest.length === 0 && value === undefined)
            return removeMember(text, node, member);
        const wants = typeof rest[0] === 'number' ? 'array' : 'object';
        if (rest.length === 0 || member.value.type !== wants) {
            if (value === undefined)
                return text;
            return text.slice(0, member.value.start) + format(whole()) + text.slice(member.value.end);
        }
        node = member.value;
    }
    return text;
}
