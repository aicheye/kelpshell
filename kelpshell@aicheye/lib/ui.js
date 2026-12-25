// SPDX-License-Identifier: GPL-3.0-or-later

// The parts that menus and popups are made of, one look for all of them.
// Their sizes and colours are in style/_theme.scss and style/_ui.scss; a
// menu puts these together and styles none of them itself.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as ShellSlider from 'resource:///org/gnome/shell/ui/slider.js';

import {later} from './cleanup.js';
import {easeSettled} from './settle.js';

const VERTICAL = Clutter.Orientation.VERTICAL;
// After a slider is let go, how long the values set during the drag may
// still come back, ms.
const SLIDER_SETTLE_MS = 400;
// For a volume: Bluetooth outputs take each level over the air and send it
// back, the last ones up to about a second later.
export const VOLUME_WRITE_MS = 100;
export const VOLUME_SETTLE_MS = 1000;
const CENTER = Clutter.ActorAlign.CENTER;
// ms: a disclosure arrow that turns, with the group it opens.
export const DISCLOSURE_MS = 200;

function check(actor, on) {
    if (on)
        actor.add_style_pseudo_class('checked');
    else
        actor.remove_style_pseudo_class('checked');
}

function ellipsized(label) {
    label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return label;
}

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
 *   round: the icon in a circle, as macOS draws the devices of its Sound
 *     menu; checked fills the circle with the accent colour in place of
 *     the check mark.
 *   end: a widget at the end, in place of the check mark.
 *   styleClass: more style classes of the row.
 *
 * Returns {actor, title, detail, mark}: actor is the St.Button, and the
 * rest are the parts, for a row that changes in place.
 */
export function menuRow({
    icon = false, iconClass = 'kelp-icon', title, detail = null, checked = null, end = null, styleClass = '',
    round = false,
}) {
    const box = new St.BoxLayout({style_class: 'kelp-row-box', x_expand: true});
    if (icon !== false) {
        const gicon = typeof icon === 'string' ? Gio.ThemedIcon.new(icon) : icon;
        const iconActor = new St.Icon({
            gicon, style_class: round ? 'kelp-tile-glyph' : iconClass, opacity: gicon ? 255 : 0,
            y_align: Clutter.ActorAlign.CENTER,
        });
        if (round) {
            const bin = new St.Bin({style_class: 'kelp-row-round', child: iconActor, y_align: CENTER});
            check(bin, checked === true);
            box.add_child(bin);
        } else {
            box.add_child(iconActor);
        }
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
    } else if (checked !== null && !round) {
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

/**
 * The head of a section of a panel: its title at the left, lined up with
 * the text of the rows under it, and buttons at the right (add them with
 * add_child), all centred on one line of one height. strong: the title in
 * the colour and size of text, as the month's name.
 */
export function sectionHead(title, {strong = false} = {}) {
    const head = new St.BoxLayout({style_class: 'kelp-section-head', x_expand: true});
    head.add_child(new St.Label({
        text: title,
        style_class: strong ? 'kelp-section-title kelp-section-title-strong' : 'kelp-section-title',
        x_expand: true,
        y_align: CENTER,
    }));
    return head;
}

/** A text button in a section head, as Clear All. */
export function sectionButton(text) {
    return new St.Button({label: text, style_class: 'kelp-heading-button', can_focus: true, y_align: CENTER});
}

/** A line between two groups of rows. */
export function menuSeparator() {
    return new St.Widget({style_class: 'kelp-row-separator', x_expand: true});
}

/** A round button with an icon, in a row of them at the foot of a panel. */
export function iconButton(iconName, accessibleName) {
    return new St.Button({
        style_class: 'kelp-panel-button',
        child: new St.Icon({icon_name: iconName, style_class: 'kelp-panel-button-icon'}),
        accessible_name: accessibleName,
        can_focus: true,
    });
}

/**
 * A tile of Control Center, as macOS has them: a round icon, a title and a
 * line under it. The tile turns what it stands for on or off; more adds a
 * › at its end that opens its page.
 *
 * Returns {actor, main, more, sync}: main is the button of the tile, more
 * the one of the › or null, and sync({gicon, title, detail, checked})
 * shows a state. Checked, the icon has the accent colour.
 */
export function tile({more = false} = {}) {
    const icon = new St.Icon({style_class: 'kelp-tile-glyph'});
    const iconBin = new St.Bin({style_class: 'kelp-tile-icon', child: icon, y_align: CENTER});
    const title = ellipsized(new St.Label({style_class: 'kelp-tile-title'}));
    const detail = ellipsized(new St.Label({style_class: 'kelp-tile-detail'}));
    const text = new St.BoxLayout({orientation: VERTICAL, x_expand: true, y_align: CENTER});
    text.add_child(title);
    text.add_child(detail);
    const box = new St.BoxLayout({style_class: 'kelp-tile-box', x_expand: true});
    box.add_child(iconBin);
    box.add_child(text);
    const main = new St.Button({style_class: 'kelp-tile-main', child: box, x_expand: true, can_focus: true});
    const actor = new St.BoxLayout({style_class: 'kelp-tile', x_expand: true});
    actor.add_child(main);
    let moreButton = null;
    if (more) {
        moreButton = new St.Button({
            style_class: 'kelp-tile-more',
            child: new St.Icon({icon_name: 'go-next-symbolic', style_class: 'kelp-tile-more-glyph'}),
            accessible_name: 'More',
            can_focus: true,
            y_expand: true,
        });
        actor.add_child(moreButton);
    }
    const sync = state => {
        icon.gicon = state.gicon;
        title.text = state.title ?? '';
        detail.text = state.detail ?? '';
        detail.visible = !!state.detail;
        check(actor, state.checked);
    };
    return {actor, main, more: moreButton, sync};
}

/**
 * A small tile: a round icon over its name, four to a row, for what is
 * only on or off (Night Light, Dark Style). Returns {actor, sync} as tile().
 */
export function toggleButton() {
    const icon = new St.Icon({style_class: 'kelp-tile-glyph'});
    const name = ellipsized(new St.Label({style_class: 'kelp-toggle-name', x_align: CENTER}));
    const box = new St.BoxLayout({orientation: VERTICAL, style_class: 'kelp-toggle-box'});
    box.add_child(new St.Bin({style_class: 'kelp-tile-icon', child: icon, x_align: CENTER}));
    box.add_child(name);
    const actor = new St.Button({style_class: 'kelp-toggle', child: box, x_expand: true, can_focus: true});
    const sync = state => {
        icon.gicon = state.gicon;
        name.text = state.title ?? '';
        actor.accessible_name = state.title ?? '';
        check(actor, state.checked);
    };
    return {actor, sync};
}

/**
 * The shell's slider, with a knob of the size its style gives after every
 * change of style. The shell's reads -slider-handle-radius only after its
 * parent has drawn the slider again, so each new style draws the knob of
 * the one before. A change of the colour scheme takes kelpshell's
 * stylesheet away and then loads the other one, so the radius goes from
 * 6 to the shell's 8 and back, and the last drawing had a knob of 8 px in
 * a slider 12 px high, cut flat at its top and bottom until the value
 * moved.
 */
export const Slider = GObject.registerClass(
class KelpSlider extends ShellSlider.Slider {
    vfunc_style_changed() {
        this._handleRadius =
            Math.round(2 * this.get_theme_node().get_length('-slider-handle-radius')) / 2;
        super.vfunc_style_changed();
    }
});

/**
 * A slider that also shows how loud what it sets is, in its bar before the
 * knob, in -kelp-level-color. The level is on the scale of the slider.
 */
const LevelSlider = GObject.registerClass(
class KelpLevelSlider extends Slider {
    /** level: 0 to 1. One past the knob is drawn up to it. */
    setLevel(level) {
        if (level === this._level)
            return;
        this._level = level;
        this.queue_repaint();
    }

    vfunc_repaint() {
        super.vfunc_repaint();
        const [width, height] = this.get_surface_size();
        const knob = this._handleRadius;
        const at = value => knob + (width - 2 * knob) * value;
        const end = Math.min(at(this._level ?? 0), at(this.value) - knob);
        const radius = this._barLevelHeight / 2;
        // No colour while a change of the colour scheme swaps the stylesheets.
        const [found, color] = this.get_theme_node().lookup_color('-kelp-level-color', false);
        if (!this._level || !found || end < 2 * radius)
            return;
        const cr = this.get_context();
        if (this.get_text_direction() === Clutter.TextDirection.RTL) {
            cr.translate(width, 0);
            cr.scale(-1, 1);
        }
        cr.setSourceColor(color);
        cr.arc(radius, height / 2, radius, Math.PI / 2, Math.PI * 3 / 2);
        cr.arc(end - radius, height / 2, radius, -Math.PI / 2, Math.PI / 2);
        cr.fill();
        cr.$dispose();
    }
});

/**
 * A slider with the icon of what it sets before it, as the sliders of
 * Control Center: a click on the icon mutes, more adds a › that opens its
 * page, level makes it a LevelSlider. Returns {actor, button, icon, slider,
 * more}.
 */
export function sliderRow({more = false, level = false} = {}) {
    const icon = new St.Icon({style_class: 'kelp-icon'});
    const button = new St.Button({style_class: 'kelp-slider-icon', child: icon, can_focus: true});
    const slider = level ? new LevelSlider(0) : new Slider(0);
    slider.add_style_class_name('kelp-slider');
    slider.x_expand = true;
    slider.y_align = CENTER;
    const actor = new St.BoxLayout({style_class: 'kelp-slider-row', x_expand: true});
    actor.add_child(button);
    actor.add_child(slider);
    let moreButton = null;
    if (more) {
        moreButton = new St.Button({
            style_class: 'kelp-tile-more',
            child: new St.Icon({icon_name: 'go-next-symbolic', style_class: 'kelp-tile-more-glyph'}),
            accessible_name: 'More',
            can_focus: true,
        });
        actor.add_child(moreButton);
    }
    return {actor, button, icon, slider, more: moreButton};
}

/**
 * The end of a slider row without a ›: room that puts the knob, at the top
 * of its range, in line with the › of the rows that have one.
 */
export function sliderEnd() {
    return new St.Widget({style_class: 'kelp-slider-end'});
}

/** A group of a panel: the room around it is the panel's, see style/_ui.scss. */
export function panelGroup(styleClass = '') {
    return new St.BoxLayout({style_class: `kelp-panel-group ${styleClass}`.trim(), orientation: VERTICAL, x_expand: true});
}

/**
 * A group of rows on a fill of its own, as macOS sets the settings of the
 * AirPods apart under them in the Sound menu. Rows go in with
 * SideMenu._add(row, run, group).
 */
export function menuGroup() {
    return new St.BoxLayout({style_class: 'kelp-row-group', orientation: VERTICAL, x_expand: true});
}

/**
 * The › at the end of a row that opens what is under it, turned down
 * while it is open. Returns {actor, set(open, animate)}.
 */
export function disclosure(open = false) {
    const icon = new St.Icon({icon_name: 'go-next-symbolic', style_class: 'kelp-tile-more-glyph'});
    const actor = new St.Button({
        style_class: 'kelp-row-disclosure', child: icon, can_focus: true, accessible_name: 'Show More',
        y_align: CENTER,
    });
    icon.set_pivot_point(0.5, 0.5);
    // animate: turn over DISCLOSURE_MS, from the next frame that is drawn.
    const set = (on, animate = false) => {
        const angle = on ? 90 : 0;
        icon.remove_transition('rotation-angle-z');
        if (!animate) {
            icon.rotation_angle_z = angle;
            return;
        }
        easeSettled(icon, {
            rotation_angle_z: angle,
            duration: DISCLOSURE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    };
    set(open);
    return {actor, set};
}

/**
 * A slider the user moves and the system also sets (volume, brightness).
 * Only the user's moves are passed to write(value), once a frame at most:
 * a Bluetooth output or a display takes longer to apply a level than the
 * pointer takes to move. While it is held, and for SLIDER_SETTLE_MS after,
 * slider.held is true and the levels that come back are not shown (they
 * are older than the knob, and showing them made it jump back and forth);
 * then resync() shows the level the system has. onHold(held) is told each
 * change. A click, a drag, a key and a scroll all count as the user's.
 * every: write at most once in that many ms (and the last level on the
 * way), for an output that answers each level, as AirPods do. settle: ms
 * the levels that come back are not shown after it is let go.
 */
export function steadySlider(slider, {write, resync = null, onHold = null, every = 0, settle: settleMs = SLIDER_SETTLE_MS}) {
    slider.held = false;
    let pressed = false;
    let settle = 0;
    let writeId = 0;
    const laters = global.compositor.get_laters();
    const hold = on => {
        if (on === pressed)
            return;
        pressed = on;
        if (settle)
            GLib.source_remove(settle);
        settle = 0;
        if (on) {
            slider.held = true;
        } else {
            settle = GLib.timeout_add(GLib.PRIORITY_DEFAULT, settleMs, () => {
                settle = 0;
                slider.held = false;
                if (slider.mapped)
                    resync?.();
                return GLib.SOURCE_REMOVE;
            });
        }
        onHold?.(on);
    };
    slider.connect('drag-begin', () => hold(true));
    slider.connect('drag-end', () => hold(false));
    for (const [signal, on] of [['button-press-event', true], ['button-release-event', false], ['touch-event', null]]) {
        slider.connect(signal, (_a, event) => {
            if (on !== null)
                hold(on);
            else if (event.type() === Clutter.EventType.TOUCH_BEGIN)
                hold(true);
            else if (event.type() === Clutter.EventType.TOUCH_END || event.type() === Clutter.EventType.TOUCH_CANCEL)
                hold(false);
            return Clutter.EVENT_PROPAGATE;
        });
    }
    // A scroll or a key moves it with no press: held for that one move.
    const once = () => {
        hold(true);
        later(0, () => hold(false));
        return Clutter.EVENT_PROPAGATE;
    };
    slider.connect('scroll-event', once);
    slider.connect('key-press-event', once);
    let timer = 0;
    let written = null;
    const writeNow = () => {
        written = slider.value;
        write(slider.value);
    };
    slider.connect('notify::value', () => {
        if (!pressed)
            return;
        if (every > 0) {
            if (timer)
                return;
            writeNow();
            timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, every, () => {
                if (slider.value !== written) {
                    writeNow();
                    return GLib.SOURCE_CONTINUE;
                }
                timer = 0;
                return GLib.SOURCE_REMOVE;
            });
            return;
        }
        if (writeId)
            return;
        writeId = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            writeId = 0;
            writeNow();
            return GLib.SOURCE_REMOVE;
        });
    });
    slider.connect('destroy', () => {
        if (timer)
            GLib.source_remove(timer);
        timer = 0;
        if (writeId)
            laters.remove(writeId);
        if (settle)
            GLib.source_remove(settle);
        writeId = settle = 0;
    });
}
