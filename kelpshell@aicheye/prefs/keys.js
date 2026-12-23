// SPDX-License-Identifier: GPL-3.0-or-later

// The row of a shortcut: a button for each combo of the action, which opens
// a dialog that takes a new one from the keyboard, and one to add another.

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';

import {PAGES} from './options.js';

/** The combo in the way GTK writes it, or '' for one it cannot read. */
function canonical(accel) {
    const [ok, key, mods] = Gtk.accelerator_parse(accel);
    return ok && key ? Gtk.accelerator_name(key, mods) : '';
}

function label(accel) {
    const [ok, key, mods] = Gtk.accelerator_parse(accel);
    return ok && key ? Gtk.accelerator_get_label(key, mods) : accel;
}

/** The title of the other action that has the combo, or null. */
function usedBy(store, path, accel) {
    for (const [name, accels] of Object.entries(store.values.keybindings)) {
        if (name === path.at(-1) || !Array.isArray(accels) || !accels.some(a => canonical(`${a}`) === accel))
            continue;
        const rows = PAGES.flatMap(page => page.groups.flatMap(group => group.rows));
        return rows.find(([p]) => p === `keybindings.${name}`)?.[1] ?? name;
    }
    return null;
}

/** Whether a key can be a shortcut without Ctrl, Alt or Super. */
function standsAlone(key) {
    return (key >= Gdk.KEY_F1 && key <= Gdk.KEY_F35) || key === Gdk.KEY_Print ||
        key === Gdk.KEY_Pause || key >= 0x10080000;
}

/** Ask for a combo. done(accel) gets it, or null to remove the one there is. */
function ask(parent, {title, store, path, removable}, done) {
    const page = new Adw.StatusPage({
        icon_name: 'input-keyboard-symbolic',
        title: 'Press the new shortcut',
        description: removable ? 'Backspace removes it, Escape cancels' : 'Escape cancels',
    });
    const view = new Adw.ToolbarView({content: page});
    view.add_top_bar(new Adw.HeaderBar());
    const dialog = new Adw.Dialog({title, child: view, content_width: 420, content_height: 400});

    // The shell must not run the combos it has while one is pressed here.
    const surface = parent.get_root().get_surface();
    surface.inhibit_system_shortcuts(null);
    dialog.connect('closed', () => surface.restore_system_shortcuts());

    const finish = accel => {
        dialog.close();
        done(accel);
    };
    const keys = new Gtk.EventControllerKey({propagation_phase: Gtk.PropagationPhase.CAPTURE});
    keys.connect('key-pressed', (_c, pressed, code, state) => {
        const event = keys.get_current_event();
        if (event.is_modifier())
            return Gdk.EVENT_STOP;
        const mods = state & Gtk.accelerator_get_default_mod_mask();
        if (!mods && pressed === Gdk.KEY_Escape) {
            dialog.close();
            return Gdk.EVENT_STOP;
        }
        if (!mods && pressed === Gdk.KEY_BackSpace && removable) {
            finish(null);
            return Gdk.EVENT_STOP;
        }
        // The key without Shift: <Shift>minus, and not <Shift>underscore.
        const [ok, plain] = dialog.get_display().translate_key(code, 0, event.get_layout());
        const key = Gdk.keyval_to_lower(ok && plain ? plain : pressed);
        const accel = Gtk.accelerator_name(key, mods);
        const other = usedBy(store, path, accel);
        if (!(mods & ~Gdk.ModifierType.SHIFT_MASK) && !standsAlone(key))
            page.description = 'Hold Super, Ctrl or Alt with the key';
        else if (other)
            page.description = `${label(accel)} is already used: ${other}`;
        else
            finish(accel);
        return Gdk.EVENT_STOP;
    });
    dialog.add_controller(keys);
    dialog.present(parent);
}

export function keysRow({title, more, get, set, store, path}) {
    const row = new Adw.ActionRow({title, subtitle: more.subtitle ?? ''});
    const box = new Gtk.Box({spacing: 6, valign: Gtk.Align.CENTER});
    row.add_suffix(box);
    const list = () => Array.isArray(get()) ? get() : [];

    const add = new Gtk.Button({icon_name: 'list-add-symbolic', tooltip_text: 'Add a shortcut', css_classes: ['flat']});
    add.connect('clicked', () => ask(row, {title, store, path, removable: false}, accel => {
        if (!list().some(a => canonical(`${a}`) === accel))
            set([...list(), accel]);
    }));
    box.append(add);
    row.activatable_widget = add;

    let shown = null;
    let buttons = [];
    const sync = () => {
        const accels = list().map(String);
        if (JSON.stringify(accels) === shown)
            return;
        shown = JSON.stringify(accels);
        for (const button of buttons)
            box.remove(button);
        buttons = accels.map((old, index) => {
            const button = new Gtk.Button({label: label(old), tooltip_text: 'Change or remove'});
            button.connect('clicked', () => ask(row, {title, store, path, removable: true}, accel => {
                const next = [...list()];
                next.splice(index, 1, ...accel ? [accel] : []);
                set(next.filter((a, i) => i === index || canonical(`${a}`) !== accel));
            }));
            box.insert_child_after(button, index ? box.get_last_child().get_prev_sibling() : null);
            return button;
        });
    };
    return {row, sync};
}
