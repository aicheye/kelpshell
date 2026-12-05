// SPDX-License-Identifier: GPL-3.0-or-later

// The parts that menus and popups are made of, one look for all of them.
// Their sizes and colours are in style/_theme.scss and style/_ui.scss; a
// menu puts these together and styles none of them itself.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import St from 'gi://St';

/**
 * A row of a menu, as macOS draws one: an icon, a title, a second text
 * after the title, and at the end a check mark or another widget.
 *
 *   icon: a Gio.Icon or an icon name. null keeps the room of an icon,
 *     so the titles of rows with and without one line up; false has none.
 *   iconClass: the style class of the icon, for an app icon.
 *   title: its text, or a widget in its place (a title over a message).
 *   detail: the second text, dimmer, or null.
 *   checked: true or false gives the row a check mark at its end, shown
 *     when true; null has none.
 *   end: a widget at the end, in place of the check mark.
 *   styleClass: more style classes of the row.
 *
 * Returns {actor, title, detail, mark}: actor is the St.Button, and the
 * rest are the parts, for a row that changes in place.
 */
export function menuRow({
    icon = false, iconClass = 'kelp-icon', title, detail = null, checked = null, end = null, styleClass = '',
}) {
    const box = new St.BoxLayout({style_class: 'kelp-row-box', x_expand: true});
    if (icon !== false) {
        const gicon = typeof icon === 'string' ? Gio.ThemedIcon.new(icon) : icon;
        box.add_child(new St.Icon({
            gicon, style_class: iconClass, opacity: gicon ? 255 : 0, y_align: Clutter.ActorAlign.CENTER,
        }));
    }
    // The title takes the room that is left when there is no second
    // text, and the second text when there is, so the end of every row
    // is at the right edge.
    const titleActor = typeof title === 'string'
        ? new St.Label({text: title, style_class: 'kelp-row-title', y_align: Clutter.ActorAlign.CENTER})
        : title;
    titleActor.x_expand = detail === null;
    titleActor.clutter_text?.set_ellipsize(Pango.EllipsizeMode.END);
    box.add_child(titleActor);
    let detailActor = null;
    if (detail !== null) {
        detailActor = new St.Label({
            text: detail, style_class: 'kelp-row-detail', y_align: Clutter.ActorAlign.CENTER, x_expand: true,
        });
        detailActor.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        box.add_child(detailActor);
    }
    let mark = null;
    if (end) {
        box.add_child(end);
    } else if (checked !== null) {
        mark = new St.Icon({
            icon_name: 'object-select-symbolic', style_class: 'kelp-row-check',
            opacity: checked ? 255 : 0, y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(mark);
    }
    const actor = new St.Button({
        style_class: `kelp-row ${styleClass}`.trim(), child: box, x_expand: true, can_focus: true,
    });
    return {actor, title: titleActor, detail: detailActor, mark};
}

/** The heading of a group of rows, as "Listening Mode" in the sound menu of macOS. */
export function menuHeading(text) {
    return new St.Label({text, style_class: 'kelp-row-heading', x_expand: true});
}

/** A line between two groups of rows. */
export function menuSeparator() {
    return new St.Widget({style_class: 'kelp-row-separator', x_expand: true});
}
