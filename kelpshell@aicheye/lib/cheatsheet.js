// SPDX-License-Identifier: GPL-3.0-or-later

// The shortcut sheet: the keys Kelpshell binds, drawn as key caps in groups.
//
// The keys are read from the config each time the sheet opens, so it shows
// the bindings in effect. An action with no key is left out.

import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {easeSettled} from './settle.js';
import {sectionHead} from './ui.js';
import {endRehearsal} from './warm.js';

const VERTICAL = Clutter.Orientation.VERTICAL;

// One list per column of the sheet. A row is a label and one or two actions.
// Two actions share a row and, when they use the same modifiers, the caps
// for those modifiers. 'range' is the first and last of a numbered run.
// 'keys' is a fixed accelerator for a key the config does not set, shown
// when none of the actions has a key.
const COLUMNS = [
    [
        {
            title: 'Focus', rows: [
                {label: 'Column left, right', actions: ['focus-left', 'focus-right']},
                {label: 'Window up, down', actions: ['focus-up', 'focus-down']},
                {label: 'First, last column', actions: ['focus-first', 'focus-last']},
                {label: 'Switch windows', keys: ['<Alt>Tab']},
            ],
        },
        {
            title: 'Move', rows: [
                {label: 'Column left, right', actions: ['move-left', 'move-right']},
                {label: 'Window up, down', actions: ['move-up', 'move-down']},
                {label: 'To first, last', actions: ['move-first', 'move-last']},
                {
                    label: 'Into or out of a stack',
                    actions: ['consume-or-expel-left', 'consume-or-expel-right'],
                },
                {label: 'To the left, right side', actions: ['align-left', 'align-right']},
                {label: 'To the middle', actions: ['align-center']},
                {label: 'Centre', actions: ['center-column']},
            ],
        },
    ],
    [
        {
            title: 'Size', rows: [
                {label: 'Cycle width', actions: ['cycle-width']},
                {label: 'Narrower, wider', actions: ['width-decrease', 'width-increase']},
                {label: 'Shorter, taller', actions: ['height-decrease', 'height-increase']},
                {label: 'Full width', actions: ['maximize-column']},
                {label: 'Fullscreen', actions: ['fullscreen']},
            ],
        },
        {
            title: 'Window', rows: [
                {label: 'Float or tile', actions: ['toggle-float']},
                {label: 'Minimize, restore', actions: ['minimize-window', 'unminimize-window']},
                {label: 'Close', actions: ['close-window']},
                {label: 'Reopen closed', actions: ['reopen-closed']},
            ],
        },
    ],
    [
        {
            title: 'Workspaces', rows: [
                {label: 'Previous, next', actions: ['workspace-up', 'workspace-down']},
                {label: 'Overview', actions: ['overview']},
                {label: 'Go to', range: ['workspace-1', 'workspace-9']},
                {label: 'Send window', actions: ['move-to-workspace-up', 'move-to-workspace-down']},
                {label: 'Send window to', range: ['move-to-workspace-1', 'move-to-workspace-9']},
            ],
        },
        {
            title: 'Open', rows: [
                {label: 'Launcher', actions: ['launcher'], keys: ['Super_L']},
                {label: 'Clipboard', actions: ['clipboard']},
                {label: 'Emoji and symbols', actions: ['emoji']},
                {label: 'Terminal', actions: ['terminal']},
                {label: 'Files', actions: ['files']},
            ],
        },
    ],
];

// Under the columns, over their whole width: groups with their rows side
// by side, so the three columns above have ten rows each.
const STRIPS = [
    {
        title: 'Panels', rows: [
            {label: 'Sidebar', actions: ['toggle-sidebar']},
            {label: 'Control Center', actions: ['control-center']},
            {label: 'Today', actions: ['today']},
            {label: 'Shortcuts', actions: ['shortcuts']},
        ],
    },
    {
        title: 'Tools', rows: [
            {label: 'Drop-down', actions: ['drop-down']},
            {label: 'Set drop-down', actions: ['set-drop-down']},
            {label: 'Copy text', actions: ['copy-text']},
            {label: 'Pick colour', actions: ['pick-colour']},
        ],
    },
];

const MOD_LABELS = {
    super: 'Super', mod4: 'Super',
    control: 'Ctrl', ctrl: 'Ctrl', primary: 'Ctrl',
    shift: 'Shift',
    alt: 'Alt', mod1: 'Alt',
    meta: 'Meta', hyper: 'Hyper',
};
const MOD_ORDER = ['Super', 'Ctrl', 'Alt', 'Shift', 'Meta', 'Hyper'];

const KEY_LABELS = {
    left: '←', right: '→', up: '↑', down: '↓',
    return: '↵', space: 'Space', tab: 'Tab', escape: 'Esc',
    backspace: '⌫', delete: 'Del',
    page_up: 'PgUp', page_down: 'PgDn', home: 'Home', end: 'End',
    minus: '−', equal: '=', plus: '+',
    bracketleft: '[', bracketright: ']',
    slash: '/', backslash: '\\', question: '?',
    comma: ',', period: '.', semicolon: ';', apostrophe: "'", grave: '`',
    super_l: 'Super',
};

/** '<Super><Control>Left' gives {mods: ['Super', 'Ctrl'], key: '←'}. */
export function parseAccel(accel) {
    const mods = [];
    const key = String(accel).replace(/<([^>]+)>/g, (_m, mod) => {
        const label = MOD_LABELS[mod.toLowerCase()] ?? mod;
        if (!mods.includes(label))
            mods.push(label);
        return '';
    }).trim();
    if (!key)
        return null;
    mods.sort((a, b) => MOD_ORDER.indexOf(a) - MOD_ORDER.indexOf(b));
    const label = KEY_LABELS[key.toLowerCase()] ??
        (key.length === 1 ? key.toUpperCase() : key.replace(/_/g, ' '));
    return {mods, key: label};
}

function cap(text, key = false) {
    return new St.Label({
        text,
        style_class: key ? 'kelp-keycap kelp-keycap-key' : 'kelp-keycap',
        y_align: Clutter.ActorAlign.CENTER,
    });
}

function joiner(text) {
    return new St.Label({
        text,
        style_class: 'kelp-keycap-join',
        y_align: Clutter.ActorAlign.CENTER,
    });
}

export class Cheatsheet {
    constructor({config, backdrop}) {
        this._config = config;
        this._backdrop = backdrop;
        this.isOpen = false;
        this._built = null;      // the shortcuts the sheet was built for, as JSON
    }

    enable() {
        // A Clutter.Actor and not an St.Widget: an St.Widget takes
        // :insensitive when it stops being reactive and :focus with the key
        // focus, and either change computes the styles of every actor in
        // it again (9 and 8 ms for Control Center).
        this._overlay = new Clutter.Actor({
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            visible: false,
            opacity: 0,
        });
        this._overlay.add_child(new St.Widget({
            style_class: 'kelp-sheet-overlay',
            x_expand: true,
            y_expand: true,
        }));
        this._overlay.connect('button-press-event', () => {
            this.close();
            return Clutter.EVENT_STOP;
        });
        // Any key closes the sheet, except a modifier on its own: the keys
        // on the sheet are tried with Super held.
        this._overlay.connect('key-press-event', (_a, event) => {
            const symbol = event.get_key_symbol();
            if (symbol >= Clutter.KEY_Shift_L && symbol <= Clutter.KEY_Hyper_R)
                return Clutter.EVENT_PROPAGATE;
            this.close();
            return Clutter.EVENT_STOP;
        });

        this._surface = new St.BoxLayout({
            style_class: 'kelp-card kelp-sheet',
            orientation: VERTICAL,
        });
        this._box = this._backdrop.wrap(this._surface, 'kelp-shadow-launcher', {
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._overlay.add_child(this._box);
        Main.layoutManager.addTopChrome(this._overlay);
    }

    disable() {
        this.close(false);
        Main.layoutManager.removeChrome(this._overlay);
        this._overlay.destroy();
        this._overlay = this._box = this._surface = null;
        this._built = null;
    }

    toggle() {
        if (this.isOpen)
            this.close();
        else
            this.open();
    }

    /** The sheet with its rows and the size it has on monitor. */
    _lay(monitor) {
        // Built again only for other shortcuts. Building the sheet on
        // every opening costs 26 ms in open(), a frame of 23 ms, and 20 ms
        // of styles computed by St two frames into the animation.
        const built = JSON.stringify(this._config.values.keybindings);
        if (built !== this._built) {
            this._build();
            this._built = built;
        }
        this._overlay.set_position(monitor.x, monitor.y);
        this._overlay.set_size(monitor.width, monitor.height);
    }

    /**
     * For lib/warm.js: the sheet as it opens, not shown. null while it is
     * open.
     */
    rehearse() {
        const monitor = Main.layoutManager.primaryMonitor;
        // Visible after a close for as long as it fades.
        if (this.isOpen || !monitor || !this._overlay || this._overlay.visible)
            return null;
        this._lay(monitor);
        return {actor: this._overlay, isOpen: () => this.isOpen};
    }

    open() {
        if (this.isOpen)
            return;
        const monitor = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        endRehearsal(this._overlay);
        const grab = Main.pushModal(this._overlay, {actionMode: Shell.ActionMode.POPUP});
        if (!grab)
            return;
        this._grab = grab;
        this.isOpen = true;

        this._lay(monitor);
        this._overlay.show();
        this._overlay.grab_key_focus();

        // A sheet wider or taller than the monitor is drawn smaller.
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const [, , width, height] = this._box.get_preferred_size();
        const fit = Math.min(1,
            (monitor.width - 48 * s) / Math.max(1, width),
            (monitor.height - 48 * s) / Math.max(1, height));

        this._overlay.remove_all_transitions();
        this._box.remove_all_transitions();
        this._box.set_pivot_point(0.5, 0.5);
        this._box.set_scale(0.96 * fit, 0.96 * fit);
        this._flatten(true);
        // Once the first frame is drawn, see settle.js.
        easeSettled(this._overlay, {
            opacity: 255,
            duration: 130,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        easeSettled(this._box, {
            scale_x: fit,
            scale_y: fit,
            duration: 180,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => this._flatten(false),
        });
    }

    close(animate = true) {
        if (!this.isOpen)
            return;
        this.isOpen = false;
        Main.popModal(this._grab);
        this._grab = null;
        this._overlay.remove_all_transitions();
        if (!animate) {
            this._overlay.opacity = 0;
            this._overlay.hide();
            this._flatten(false);
            return;
        }
        this._flatten(true);
        this._overlay.ease({
            opacity: 0,
            duration: 110,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._overlay.hide();
                this._flatten(false);
            },
        });
    }

    /**
     * Draw the rows into one picture while the sheet moves. The blur under
     * them changes in every frame, and drew each of the key caps again.
     */
    _flatten(on) {
        this._surface.offscreen_redirect = on ? Clutter.OffscreenRedirect.ALWAYS : 0;
    }

    // ---- content ----

    _build() {
        this._surface.destroy_all_children();
        const columns = new St.BoxLayout({style_class: 'kelp-sheet-columns'});
        for (const groups of COLUMNS) {
            const column = new St.BoxLayout({orientation: VERTICAL, style_class: 'kelp-sheet-column'});
            for (const group of groups) {
                const section = this._section(group, VERTICAL);
                if (section)
                    column.add_child(section);
            }
            if (column.get_n_children() > 0)
                columns.add_child(column);
        }
        this._surface.add_child(columns);
        for (const group of STRIPS) {
            const strip = this._section(group, Clutter.Orientation.HORIZONTAL);
            if (strip)
                this._surface.add_child(strip);
        }
    }

    /**
     * A group's title over its rows, which lie on a fill of their own with
     * a hairline between two: one under the other, or side by side.
     */
    _section(group, orientation) {
        const rows = group.rows.map(row => this._row(row)).filter(Boolean);
        if (rows.length === 0)
            return null;
        const across = orientation === Clutter.Orientation.HORIZONTAL;
        const section = new St.BoxLayout({orientation: VERTICAL, style_class: 'kelp-sheet-section'});
        section.add_child(sectionHead(group.title));
        const box = new St.BoxLayout({
            orientation,
            style_class: across ? 'kelp-sheet-group kelp-sheet-group-across' : 'kelp-sheet-group',
        });
        // Side by side, the rows are as wide as each other, each with the
        // line before it: the layout gives every child the same width.
        if (across)
            box.layout_manager.homogeneous = true;
        rows.forEach((row, i) => {
            row.x_expand = true;
            if (!across) {
                if (i > 0)
                    box.add_child(new St.Widget({style_class: 'kelp-sheet-separator', x_expand: true}));
                box.add_child(row);
                return;
            }
            const cell = new St.BoxLayout({x_expand: true});
            if (i > 0)
                cell.add_child(new St.Widget({style_class: 'kelp-sheet-separator-across'}));
            cell.add_child(row);
            box.add_child(cell);
        });
        section.add_child(box);
        return section;
    }

    /** The first key bound to an action, parsed, or null. */
    _accel(name) {
        const accels = this._config.values.keybindings[name];
        const first = Array.isArray(accels) ? accels.find(a => typeof a === 'string') : null;
        return first ? parseAccel(first) : null;
    }

    _row({label, actions, range, keys}) {
        let combos;
        let join = null;
        if (range) {
            combos = range.map(name => this._accel(name));
            if (combos.includes(null))
                return null;
            join = '–';
        } else {
            combos = (actions ?? []).map(name => this._accel(name)).filter(Boolean);
            if (combos.length === 0 && keys)
                combos = keys.map(parseAccel);
        }
        if (combos.length === 0)
            return null;

        const caps = new St.BoxLayout({
            style_class: 'kelp-sheet-caps',
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
        });
        const sameMods = combos.every(c => c.mods.join('+') === combos[0].mods.join('+'));
        if (sameMods) {
            // Modifiers once, then each key.
            for (const mod of combos[0].mods)
                caps.add_child(cap(mod));
            combos.forEach((c, i) => {
                if (i > 0 && join)
                    caps.add_child(joiner(join));
                caps.add_child(cap(c.key, true));
            });
        } else {
            combos.forEach((c, i) => {
                if (i > 0)
                    caps.add_child(joiner(join ?? '/'));
                for (const mod of c.mods)
                    caps.add_child(cap(mod));
                caps.add_child(cap(c.key, true));
            });
        }

        const row = new St.BoxLayout({style_class: 'kelp-sheet-row'});
        row.add_child(new St.Label({
            text: label,
            style_class: 'kelp-sheet-label',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        row.add_child(caps);
        return row;
    }
}
