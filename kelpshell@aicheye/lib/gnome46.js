// SPDX-License-Identifier: GPL-3.0-or-later

// What GNOME 46 lacks of GNOME 47, see lib/compat.js.

// In a method given to a class `this` is the object it is called on.
/* eslint-disable no-invalid-this */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

/** The colour of an actor, Cogl.Color from 47 on. */
export const {Color} = Clutter;

// GNOME 46 has one accent colour, the blue of its own stylesheet, and no
// name for it in a stylesheet.
const ACCENT = '#3584e4';
const ON_ACCENT = '#ffffff';

const hex = channels => `#${channels.map(c => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
const channelsOf = color => color.match(/[0-9a-f]{2}/gi).map(c => parseInt(c, 16));

/** The colour with its lightness (of HSL) changed by a share of the whole. */
function lighter(color, by) {
    const channels = channelsOf(color).map(c => c / 255);
    const [low, high] = [Math.min(...channels), Math.max(...channels)];
    const middle = (low + high) / 2;
    const reach = light => 1 - Math.abs(2 * light - 1);
    const light = Math.min(1, Math.max(0, middle + by));
    // The hue and the saturation stay: every channel keeps its share of the
    // way from the middle that the new lightness leaves.
    const scale = reach(middle) ? reach(light) / reach(middle) : 0;
    return hex(channels.map(c => (light + (c - middle) * scale) * 255));
}

// The functions on colours that St got with the accent colour. The colours
// they are given in style/ are the accent and #rrggbb.
const FUNCTIONS = [
    [/st-mix\((#\w{6}), (#\w{6}), ([\d.]+)%\)/g, (_m, a, b, share) => {
        const [one, other] = [channelsOf(a), channelsOf(b)];
        return hex(one.map((c, i) => c * share / 100 + other[i] * (1 - share / 100)));
    }],
    [/st-lighten\((#\w{6}), ([\d.]+)%\)/g, (_m, color, by) => lighter(color, by / 100)],
    [/st-darken\((#\w{6}), ([\d.]+)%\)/g, (_m, color, by) => lighter(color, -by / 100)],
    [/st-transparentize\((#\w{6}), ([\d.]+)\)/g, (_m, color, by) =>
        `rgba(${channelsOf(color).join(', ')}, ${(1 - by).toFixed(3)})`],
];

/** A stylesheet with the accent colour written out. */
export function writeOutAccent(css) {
    return FUNCTIONS.reduce((text, [call, result]) => text.replace(call, result),
        css.replaceAll('-st-accent-fg-color', ON_ACCENT).replaceAll('-st-accent-color', ACCENT));
}

// GNOME 46 has margins around the two parts of a notification, and 47 a
// padding of the whole, which style/ sets.
const RULES = `
.kelp-banner .message-header, .kelp-banner .message-box, .kelp-banner .message-box:first-child,
.kelp-lock .message-header, .kelp-lock .message-box, .kelp-lock .message-box:first-child {
  margin: 0;
}
`;

/** Give St a copy of the extension's stylesheet with the accent colour and the rules in it. */
function patchStylesheets({wrap, onUndo, path}) {
    const copies = new Map();   // path of a stylesheet -> the file with its copy
    const dir = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'kelpshell']);
    const theme = () => St.ThemeContext.get_for_stage(global.stage).get_theme();
    const ours = ['dark', 'light'].map(style =>
        Gio.File.new_for_path(GLib.build_filenamev([path, `stylesheet-${style}.css`])));
    // The shell has loaded the stylesheet just before the extension is enabled.
    const loaded = ours.filter(file =>
        theme().get_custom_stylesheets().some(other => other.equal(file)));
    for (const file of loaded)
        theme().unload_stylesheet(file);

    wrap(St.Theme.prototype, 'load_stylesheet', original => function (file) {
        const index = ours.findIndex(own => own.equal(file));
        if (index < 0)
            return original.call(this, file);
        const [, bytes] = file.load_contents(null);
        GLib.mkdir_with_parents(dir, 0o700);
        const copy = Gio.File.new_for_path(GLib.build_filenamev([dir, file.get_basename()]));
        copy.replace_contents(writeOutAccent(new TextDecoder().decode(bytes)) + RULES,
            null, false, Gio.FileCreateFlags.NONE, null);
        copies.set(file.get_path(), copy);
        return original.call(this, copy);
    });
    wrap(St.Theme.prototype, 'unload_stylesheet', original => function (file) {
        return original.call(this, copies.get(file.get_path()) ?? file);
    });
    for (const file of loaded)
        theme().load_stylesheet(file);
    // The shell takes the stylesheet away once the extension is disabled.
    onUndo(() => {
        for (const copy of copies.values())
            theme().unload_stylesheet(copy);
    });
}

export function patch(tools) {
    // The stage has no context: there is one backend.
    const context = {get_backend: () => Clutter.get_default_backend()};
    tools.fill(Clutter.Stage.prototype, {
        get context() {
            return context;
        },
        get_context: () => context,
    });
    patchStylesheets(tools);
}
