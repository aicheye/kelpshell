// SPDX-License-Identifier: GPL-3.0-or-later

// The window switcher (Alt+Tab, Super+Tab): a live thumbnail of every
// window, most recently used first, fanned out as a hand of cards. The
// selected window is in front at full size with its title under the fan,
// and the others lie behind it to both sides, smaller, turned outwards and
// darker the further back they are. A new selection slides the hand over
// in 150 ms, with no turn in depth: the cards keep their order on the
// screen, so a fast run of Tab presses is easy to follow. Each card has the
// app's icon, and the number of its workspace when that is another one.
// It replaces the shell's app switcher, which groups windows by app and
// shows icons only. On a strip of columns the thing to pick is a window,
// and it is easier to recognise by its picture.
//
// Hold the modifier and press Tab or the arrow keys to move. Releasing the
// modifier focuses the selection and the strip scrolls to it. W or F4 closes
// the selected window. Alt+` (switch-group) lists the focused app's windows.
//
// Key handling, the grab and the release detection come from the shell's
// SwitcherPopup. This file supplies the list and the look.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SwitcherPopup from 'resource:///org/gnome/shell/ui/switcherPopup.js';

import {isLight} from './config.js';
import {CornerEffect, HAVE_SNIPPETS, OUTLINE, OUTLINE_LIGHT, Thumbnail} from './corners.js';
import {easeSettled} from './settle.js';
import {steadyLine} from './text.js';
import {isHelper} from './tiling.js';

const BINDINGS = [
    'switch-applications', 'switch-applications-backward',
    'switch-windows', 'switch-windows-backward',
    'switch-group', 'switch-group-backward',
];
// The windows lie as a fanned hand of cards: the selected one in front at
// full size, the others behind it to both sides, each one further back
// smaller, turned outwards, lower and darker.
const FRONT_HEIGHT = 420;      // px, the height of the front card, before the limits below
const FRONT_SHARE = 0.46;      // of the monitor's height, at most
// A card is cut to a width : height of MIN_ASPECT and no narrower, and of
// MAX_ASPECT and no wider.
const MIN_ASPECT = 0.6;
const MAX_ASPECT = 1.8;
// Of the half widths of two neighbouring cards: how far apart their middles are.
const OVERLAP = 0.42;
const STEP_SCALE = 0.86;       // a card one place further back is this much smaller
const STEP_TILT = 5;           // degrees, outwards, for each place back
// Of the front height: a card a places back is lower by this times a(a + 1) / 2.
const STEP_DROP = 0.03;
const DIM = [0, 0.28, 0.44, 0.58];  // the darkening of a card 0, 1, 2, 3 places back
const SHOWN = DIM.length - 1;  // cards further back than this are not shown
const FAN_MS = 150;            // a card moves to its new place over this long
const FADE_MS = 90;
const RADIUS = 12;             // px, the corners of a card
const ICON_SIZE = 40;          // px, the app icon over the bottom edge of a card
const CAPTION_GAP = 34;        // px from the bottom of the front card to the caption

function scaleFactor() {
    return St.ThemeContext.get_for_stage(global.stage).scale_factor;
}

/** Windows in most-recently-used order, as the shell's own switcher lists them. */
function recentWindows() {
    return global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null)
        .map(w => w.is_attached_dialog() ? w.get_transient_for() : w)
        .filter((w, i, a) => w && !w.skip_taskbar && !isHelper(w) && a.indexOf(w) === i);
}

// The round corners of a card and the outline of a window around them.
const CardCorners = GObject.registerClass(
class KelpSwitcherCorners extends CornerEffect {
    get _shaded() {
        return false;
    }
});

const SwitcherList = GObject.registerClass({
    Signals: {
        'item-activated': {param_types: [GObject.TYPE_INT]},
        'item-entered': {param_types: [GObject.TYPE_INT]},
        'item-removed': {param_types: [GObject.TYPE_INT]},
    },
}, class KelpSwitcherList extends St.Widget {
    _init(windows, backdrop, monitor) {
        super._init({reactive: true, clip_to_allocation: true});
        // For lib/stock.js, which gives the shell's switchers a material.
        this.ownMaterial = true;
        const s = scaleFactor();
        this._cards = [];
        this._selected = -1;
        this._height = Math.round(Math.min(FRONT_HEIGHT * s, monitor.height * FRONT_SHARE));

        const tracker = Shell.WindowTracker.get_default();
        for (const win of windows) {
            const card = this._buildCard(win, tracker.get_window_app(win), s);
            this._cards.push(card);
            this.add_child(card);
        }

        // The title of the selected window, under the fan.
        this._caption = new St.Label({style_class: 'kelp-card kelp-switcher-caption'});
        steadyLine(this._caption);
        this._captionBin = backdrop.wrap(this._caption, 'kelp-shadow-float');
        this.add_child(this._captionBin);

        this._monitorWidth = monitor.width;
    }

    vfunc_get_preferred_width(_forHeight) {
        const width = this._monitorWidth - 48 * scaleFactor();
        return [width, width];
    }

    vfunc_get_preferred_height(_forWidth) {
        const s = scaleFactor();
        const [, caption] = this._captionBin.get_preferred_height(-1);
        // Room for the cards that hang lower and for the app icon.
        const height = Math.round(this._height * 1.2 + CAPTION_GAP * s + caption + 24 * s);
        return [height, height];
    }

    // Every card has its middle at the same place. The fan is in their
    // translations, see highlight().
    vfunc_allocate(box) {
        this.set_allocation(box);
        const s = scaleFactor();
        const width = box.get_width();
        const middleY = Math.round(16 * s + this._height / 2);
        for (const card of this._cards) {
            const [w, h] = [card._width, this._height];
            const x = Math.round((width - w) / 2);
            const y = middleY - Math.round(h / 2);
            card.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + w, y2: y + h}));
        }
        const [, cw] = this._captionBin.get_preferred_width(-1);
        const [, ch] = this._captionBin.get_preferred_height(cw);
        const capW = Math.min(cw, width * 0.6);
        const cx = Math.round((width - capW) / 2);
        const cy = Math.round(16 * s + this._height + CAPTION_GAP * s);
        this._captionBin.allocate(new Clutter.ActorBox({x1: cx, y1: cy, x2: cx + capW, y2: cy + ch}));
    }

    _buildCard(win, app, s) {
        const frame = win.get_frame_rect();
        const buffer = win.get_buffer_rect();
        const h = this._height;
        const aspect = Math.min(MAX_ASPECT, Math.max(MIN_ASPECT,
            frame.width / Math.max(1, frame.height)));
        const w = Math.round(h * aspect);
        // The window fills the card, cut at the sides or at the top and
        // bottom when its shape is outside the limits.
        const k = Math.max(w / Math.max(1, frame.width), h / Math.max(1, frame.height));
        const ox = (w - frame.width * k) / 2;
        const oy = (h - frame.height * k) / 2;

        const card = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            width: w,
            height: h,
        });
        card._width = w;
        card.set_pivot_point(0.5, 0.5);

        const shadow = new St.Widget({style_class: 'kelp-switcher-shadow', width: w, height: h});
        card.add_child(shadow);

        const thumb = new St.Widget({clip_to_allocation: true, width: w, height: h});
        // The surface and not the window actor: a tiled window's actor is
        // clipped to the view, and a column out of view is clipped to nothing.
        const source = win.get_compositor_private()?.get_first_child();
        if (source) {
            thumb.add_child(new Thumbnail({
                source,
                x: Math.round((buffer.x - frame.x) * k + ox),
                y: Math.round((buffer.y - frame.y) * k + oy),
                width: Math.round(buffer.width * k),
                height: Math.round(buffer.height * k),
            }));
        }
        if (HAVE_SNIPPETS) {
            const corners = new CardCorners();
            corners.setShape([0, 0, w, h], RADIUS * s, isLight() ? OUTLINE_LIGHT : OUTLINE, s);
            thumb.add_effect(corners);
        }
        card.add_child(thumb);

        // Darker the further back the card is.
        card._dim = new St.Widget({style_class: 'kelp-switcher-dim', width: w, height: h, opacity: 0});
        card.add_child(card._dim);

        // A window on another workspace has that workspace's number in the
        // corner.
        const workspace = win.is_on_all_workspaces() ? null : win.get_workspace();
        if (workspace && workspace !== global.workspace_manager.get_active_workspace()) {
            card.add_child(new St.Label({
                text: `${workspace.index() + 1}`,
                style_class: 'kelp-switcher-ws',
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.START,
                y_align: Clutter.ActorAlign.START,
            }));
        }

        // The app icon sits half over the bottom edge of the card.
        const icon = app
            ? app.create_icon_texture(ICON_SIZE)
            : new St.Icon({icon_name: 'application-x-executable', icon_size: ICON_SIZE});
        icon.set({
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.END,
            translation_y: Math.round(ICON_SIZE * s / 2),
        });
        card.add_child(icon);

        card._title = win.get_title() || app?.get_name() || '';
        // A click picks the card. The pointer moving over the cards does
        // not: the fan would move under it.
        card.connect('button-release-event', () => {
            this.emit('item-activated', this._cards.indexOf(card));
            return Clutter.EVENT_STOP;
        });
        return card;
    }

    /**
     * Where each card lies for this selection: {x, y, scale, tilt, dim,
     * shown}, from the front card outwards on each side.
     */
    _fan(index) {
        const places = new Array(this._cards.length);
        places[index] = {x: 0, y: 0, scale: 1, tilt: 0, dim: 0, shown: true};
        for (const side of [-1, 1]) {
            let x = 0;
            let half = this._cards[index]._width / 2;
            for (let a = 1; ; a++) {
                const i = index + side * a;
                if (i < 0 || i >= this._cards.length)
                    break;
                const back = Math.min(a, SHOWN);
                const scale = STEP_SCALE ** back;
                const own = this._cards[i]._width / 2 * scale;
                // Cards further back than SHOWN wait behind the last one.
                if (a <= SHOWN)
                    x += (half + own) * OVERLAP;
                half = own;
                places[i] = {
                    x: side * x,
                    y: this._height * STEP_DROP * back * (back + 1) / 2,
                    scale,
                    tilt: side * STEP_TILT * back,
                    dim: DIM[back],
                    shown: a <= SHOWN,
                };
            }
        }
        return places;
    }

    highlight(index) {
        const animate = this._selected >= 0 && St.Settings.get().enable_animations;
        this._selected = index;
        const places = this._fan(index);
        // The front card on top, then outwards.
        const order = this._cards.map((card, i) => ({card, a: Math.abs(i - index)}))
            .sort((p, q) => q.a - p.a);
        for (const {card} of order)
            this.set_child_above_sibling(card, null);
        this.set_child_above_sibling(this._captionBin, null);
        this._cards.forEach((card, i) => {
            const p = places[i];
            const to = {
                translation_x: Math.round(p.x),
                translation_y: Math.round(p.y),
                scale_x: p.scale,
                scale_y: p.scale,
                rotation_angle_z: p.tilt,
                opacity: p.shown ? 255 : 0,
            };
            card.remove_all_transitions();
            card._dim.remove_all_transitions();
            if (!animate) {
                card.set(to);
                card._dim.opacity = Math.round(255 * p.dim);
                return;
            }
            card.ease({...to, duration: FAN_MS, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
            card._dim.ease({
                opacity: Math.round(255 * p.dim),
                duration: FAN_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        });
        this._caption.text = this._cards[index]?._title ?? '';
    }

    removeItem(index) {
        const [card] = this._cards.splice(index, 1);
        card?.destroy();
        this.emit('item-removed', index);
    }
});

const WindowSwitcher = GObject.registerClass(
class KelpWindowSwitcher extends SwitcherPopup.SwitcherPopup {
    _init(windows, backdrop, monitor) {
        super._init(windows);
        this._monitor = monitor;
        // The monitor a little darker behind the fan, so that the cards
        // stand out from the windows. It fades with the popup.
        this._shade = new St.Widget({style_class: 'kelp-switcher-shade'});
        this.add_child(this._shade);
        this._switcherList = new SwitcherList(windows, backdrop, monitor);
        for (const win of windows)
            win.connectObject('unmanaging', () => this._removeWindow(win), this);
    }

    // The base class puts the list in the middle of the primary monitor.
    // This is the same placement on the monitor the switcher was opened on.
    vfunc_allocate(box) {
        this.set_allocation(box);
        const m = this._monitor;
        const node = this.get_theme_node();
        const left = node.get_padding(St.Side.LEFT);
        const right = node.get_padding(St.Side.RIGHT);
        const [, height] = this._switcherList.get_preferred_height(m.width - left - right);
        const [, width] = this._switcherList.get_preferred_width(height);
        const x1 = Math.max(m.x + left, m.x + Math.floor((m.width - width) / 2));
        const x2 = Math.min(m.x + m.width - right, x1 + width);
        const y1 = m.y + Math.floor((m.height - height) / 2);
        this._shade.allocate(new Clutter.ActorBox({
            x1: m.x, y1: m.y, x2: m.x + m.width, y2: m.y + m.height,
        }));
        this._switcherList.allocate(new Clutter.ActorBox({x1, y1, x2, y2: y1 + height}));
    }

    _removeWindow(win) {
        const index = this._items.indexOf(win);
        if (index < 0)
            return;
        win.disconnectObject(this);
        this._items.splice(index, 1);
        this._switcherList.removeItem(index);
    }

    // The base class shows the popup at full opacity in one step.
    _showImmediately() {
        if (this._initialDelayTimeoutId === 0)
            return;
        GLib.source_remove(this._initialDelayTimeoutId);
        this._initialDelayTimeoutId = 0;
        Main.osdWindowManager.hideAll();
        // Once the thumbnails have been drawn, see settle.js.
        easeSettled(this, {
            opacity: 255,
            duration: FADE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _keyPressHandler(keysym, action) {
        const A = Meta.KeyBindingAction;
        if (action === A.SWITCH_APPLICATIONS || action === A.SWITCH_WINDOWS ||
            action === A.SWITCH_GROUP)
            this._select(this._next());
        else if (action === A.SWITCH_APPLICATIONS_BACKWARD ||
            action === A.SWITCH_WINDOWS_BACKWARD || action === A.SWITCH_GROUP_BACKWARD)
            this._select(this._previous());
        else if (keysym === Clutter.KEY_Right || keysym === Clutter.KEY_Down)
            this._select(this._next());
        else if (keysym === Clutter.KEY_Left || keysym === Clutter.KEY_Up)
            this._select(this._previous());
        else if (keysym === Clutter.KEY_w || keysym === Clutter.KEY_W ||
            keysym === Clutter.KEY_F4)
            this._items[this._selectedIndex]?.delete(global.get_current_time());
        else
            return Clutter.EVENT_PROPAGATE;

        return Clutter.EVENT_STOP;
    }

    _finish(timestamp) {
        const win = this._items[this._selectedIndex];
        if (win)
            Main.activateWindow(win);
        super._finish(timestamp);
    }

    _onDestroy() {
        for (const win of this._items)
            win.disconnectObject(this);
        super._onDestroy();
    }
});

export class Switcher {
    constructor({backdrop, tiling}) {
        this._backdrop = backdrop;
        this._tiling = tiling;
    }

    enable() {
        for (const name of BINDINGS) {
            Main.wm.setCustomKeybindingHandler(name, Shell.ActionMode.NORMAL,
                (_display, _window, _event, binding) => this._start(binding));
        }
    }

    disable() {
        this._popup?.destroy();
        this._popup = null;
        for (const name of BINDINGS) {
            Main.wm.setCustomKeybindingHandler(name, Shell.ActionMode.NORMAL,
                Main.wm._startSwitcher.bind(Main.wm));
        }
    }

    _start(binding) {
        const name = binding.get_name();
        let windows = recentWindows();
        if (name.startsWith('switch-group')) {
            const tracker = Shell.WindowTracker.get_default();
            const app = tracker.get_window_app(global.display.focus_window);
            windows = windows.filter(w => tracker.get_window_app(w) === app);
        }
        this._popup?.destroy();
        // On the monitor that is worked on, as the launcher is.
        const monitor = Main.layoutManager.monitors[this._tiling.activeMonitor] ??
            Main.layoutManager.primaryMonitor;
        const popup = new WindowSwitcher(windows, this._backdrop, monitor);
        this._popup = popup;
        popup.connect('destroy', () => {
            if (this._popup === popup)
                this._popup = null;
        });
        if (!popup.show(binding.is_reversed(), name, binding.get_mask()))
            popup.destroy();
    }
}
