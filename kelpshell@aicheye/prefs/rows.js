// SPDX-License-Identifier: GPL-3.0-or-later

// The rows of the settings window. Each function takes
//   {title, more, get, set, initial}
// where get() is the value in effect, set(value) changes it and initial is
// the default (undefined for a field of a list's item), and returns
// {row, sync}. sync() shows the value again after any change of the config.

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';

import {keysRow} from './keys.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function iconButton(icon, tooltip, clicked) {
    const button = new Gtk.Button({
        icon_name: icon,
        tooltip_text: tooltip,
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
    });
    button.connect('clicked', clicked);
    return button;
}

function boolRow({title, more, get, set}) {
    const row = new Adw.SwitchRow({title, subtitle: more.subtitle ?? ''});
    row.connect('notify::active', () => {
        if (row.active !== !!get())
            set(row.active);
    });
    return {row, sync: () => row.set_active(!!get())};
}

function numberRow({title, more, get, set}) {
    const {min, max, step} = more;
    const adjustment = new Gtk.Adjustment({lower: min, upper: max, step_increment: step, page_increment: step * 10});
    const row = new Adw.SpinRow({title, subtitle: more.subtitle ?? '', adjustment, digits: more.digits});
    let syncing = false;
    row.connect('notify::value', () => {
        const value = Number(row.value.toFixed(row.digits));
        if (!syncing && value !== get())
            set(value);
    });
    const sync = () => {
        const value = Number(get()) || 0;
        syncing = true;
        // A value of the file that the row would not give is shown as it is.
        adjustment.lower = Math.min(min, value);
        adjustment.upper = Math.max(max, value);
        const decimals = `${value}`.split('.')[1]?.length ?? 0;
        row.digits = Math.max(more.digits, Math.min(decimals, 6));
        row.value = value;
        syncing = false;
    };
    return {row, sync};
}

function choiceRow({title, more, get, set}) {
    const row = new Adw.ComboRow({title, subtitle: more.subtitle ?? ''});
    let choices = [];
    let syncing = false;
    row.connect('notify::selected', () => {
        const choice = choices[row.selected];
        if (!syncing && choice && choice[0] !== get())
            set(choice[0]);
    });
    const sync = () => {
        const value = get();
        syncing = true;
        const known = more.choices.some(([v]) => v === value);
        const wanted = known ? more.choices : [...more.choices, [value, String(value)]];
        if (!same(wanted, choices)) {
            choices = wanted;
            row.model = Gtk.StringList.new(choices.map(([, label]) => label));
        }
        row.selected = choices.findIndex(([v]) => v === value);
        syncing = false;
    };
    return {row, sync};
}

/** An entry that gives what was typed, once it is valid, to done(value). */
function entryRow(title, more, done) {
    const row = new Adw.EntryRow({title, show_apply_button: true});
    row.connect('changed', () => row.remove_css_class('error'));
    row.connect('apply', () => {
        const text = row.text.trim();
        const value = more.numeric ? Number(text) : text;
        if (text === '' && more.optional)
            done(undefined);
        else if ((more.numeric && (text === '' || !Number.isFinite(value))) || more.check?.(value) === false)
            row.add_css_class('error');
        else
            done(value);
    });
    return row;
}

function textRow({title, more, get, set}) {
    const row = entryRow(title, more, value => {
        if (value !== get())
            set(value);
    });
    let shown = null;
    const sync = () => {
        // Only a new value: what is being typed stays.
        const text = String(get() ?? '');
        if (text !== shown)
            row.text = text;
        shown = text;
    };
    return {row, sync};
}

function colorRow({title, more, get, set}) {
    const row = new Adw.ActionRow({title, subtitle: more.subtitle ?? ''});
    const button = new Gtk.ColorDialogButton({
        dialog: new Gtk.ColorDialog({title, with_alpha: !!more.alpha}),
        valign: Gtk.Align.CENTER,
    });
    row.add_suffix(button);
    row.activatable_widget = button;
    let syncing = false;
    button.connect('notify::rgba', () => {
        if (syncing)
            return;
        const {red, green, blue, alpha} = button.rgba;
        const parts = [red, green, blue].map(v => Math.round(v * 255));
        set(more.alpha && alpha < 1
            ? `rgba(${parts.join(',')},${Number(alpha.toFixed(2))})`
            : `#${parts.map(v => v.toString(16).padStart(2, '0')).join('')}`);
    });
    const sync = () => {
        const rgba = new Gdk.RGBA();
        if (!rgba.parse(String(get())))
            return;
        syncing = true;
        button.rgba = rgba;
        syncing = false;
    };
    return {row, sync};
}

/**
 * A row that opens to its items. keys() names the items there are, and
 * item(key) makes the row of one; the rows are made again when the names
 * change. add: the row after the items.
 */
function itemsRow({title, more}, keys, item, add) {
    const row = new Adw.ExpanderRow({title, subtitle: more.subtitle ?? ''});
    const count = new Gtk.Label({css_classes: ['dim-label', 'numeric']});
    row.add_suffix(count);
    let names = null;
    let items = [];
    const sync = () => {
        const now = keys();
        if (!same(now, names)) {
            for (const {row: old} of items)
                row.remove(old);
            if (names)
                row.remove(add);
            names = now;
            items = now.map(item);
            for (const {row: made} of items)
                row.add_row(made);
            row.add_row(add);
            count.label = `${now.length}`;
        }
        for (const one of items)
            one.sync();
    };
    return {row, sync};
}

/** An item with several fields, as a row that opens to them. */
function fieldsRow(name, fields, remove) {
    const row = new Adw.ExpanderRow();
    row.add_suffix(iconButton('user-trash-symbolic', 'Remove', remove));
    for (const field of fields)
        row.add_row(field.row);
    const sync = () => {
        row.set_title(name() || 'No name');
        for (const field of fields)
            field.sync();
    };
    // Names are the user's text and not markup.
    row.use_markup = false;
    return {row, sync};
}

function listRow(option) {
    const {more, get, set, setItem} = option;
    const list = () => Array.isArray(get()) ? get() : [];
    const append = value => setItem([list().length], value);

    let add;
    if (more.of?.[0] === 'choice') {
        add = new Adw.ActionRow({title: 'Add'});
        const button = iconButton('list-add-symbolic', 'Add', () => {
            const {choices} = more.of[1];
            append((choices.find(([v]) => !list().includes(v)) ?? choices[0])[0]);
        });
        add.add_suffix(button);
        add.activatable_widget = button;
    } else {
        add = entryRow(more.add, more.of?.[1] ?? {check: text => text !== ''}, value => {
            if (value === '')
                return;
            add.text = '';
            append(more.fields ? {match: value, ...more.initial} : value);
        });
    }

    const item = index => {
        const remove = () => setItem([index], undefined);
        if (more.fields) {
            const fields = more.fields.map(([key, title, type, fieldMore = {}]) => makeRow(type, {
                title,
                more: fieldMore,
                get: () => list()[index]?.[key],
                set: value => setItem([index, key], value),
            }));
            return fieldsRow(() => String(list()[index]?.match ?? ''), fields, remove);
        }
        const [type, itemMore = {}] = more.of;
        const made = makeRow(type, {
            title: `${index + 1}`,
            more: itemMore,
            get: () => list()[index],
            set: value => setItem([index], value),
        });
        made.row.add_suffix(iconButton('user-trash-symbolic', 'Remove', remove));
        return made;
    };
    // By their number, and all of them anew when one is removed or added.
    return itemsRow({...option, set}, () => list().map((_v, i) => i), item, add);
}

function bangsRow(option) {
    const {get, setItem} = option;
    const add = entryRow('Add a name', {}, text => {
        const name = text.replace(/^!+/, '').toLowerCase();
        if (!name || /\s/.test(name) || name in get()) {
            add.add_css_class('error');
            return;
        }
        add.text = '';
        setItem([name], '');
    });
    const item = name => {
        const url = () => typeof get()[name] === 'string' ? get()[name] : get()[name]?.url ?? '';
        const label = () => get()[name]?.name ?? '';
        const put = (address, text) => setItem([name], text ? {name: text, url: address} : address);
        const fields = [
            textRow({
                title: 'Address, %s is the query',
                more: {check: text => text.includes('%s')},
                get: url,
                set: value => put(value, label()),
            }),
            textRow({title: 'Title (empty: the name)', more: {}, get: label, set: value => put(url(), value)}),
        ];
        return fieldsRow(() => `!${name}`, fields, () => setItem([name], undefined));
    };
    return itemsRow(option, () => Object.keys(get()), item, add);
}

const ROWS = {
    bool: boolRow,
    number: numberRow,
    choice: choiceRow,
    text: textRow,
    color: colorRow,
    keys: keysRow,
    list: listRow,
    bangs: bangsRow,
};

function makeRow(type, option) {
    return ROWS[type](option);
}

/** The row of an option of prefs/options.js, with a button to its default. */
export function optionRow(store, initial, [name, title, type, more = {}]) {
    const path = name.split('.');
    const get = () => store.get(path);
    const set = value => store.set(path, value);
    const made = makeRow(type, {
        title, more, get, set, store, path,
        setItem: (keys, value) => store.set([...path, ...keys], value),
    });
    const reset = iconButton('edit-undo-symbolic', 'Back to the default', () => set(initial));
    made.row.add_suffix(reset);
    const sync = () => {
        made.sync();
        reset.visible = !same(get(), initial);
    };
    return {row: made.row, sync};
}
