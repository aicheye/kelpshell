// SPDX-License-Identifier: GPL-3.0-or-later

// The window switcher (Alt+Tab, Super+Tab): a picture of every window,
// most recently used first, fanned out as a hand of cards. The selected
// window is in front at full size, and the others lie behind it to both
// sides, smaller, turned outwards and darker the further back they are. A
// new selection slides the hand over in 150 ms, with no turn in depth: the
// cards keep their order on the screen, so a fast run of Tab presses is
// easy to follow. Which card lies over which changes with the selection,
// and the hand fades from the old order to the new one over the same time
// (SwitcherList._ghostOrder). Under the fan a card holds the icon of every
// window in the same order, the selected one marked, and a card under that
// one the title of the selected window. A card or an icon under the pointer lifts
// and gets clear, and a click picks it. A card has the number of its
// workspace when that is another one.
//
// The pictures are taken when the switcher opens. A live picture of a
// window is the window drawn again at its full size, in each frame while
// its card moves, and the cards then moved in steps.
//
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
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SwitcherPopup from 'resource:///org/gnome/shell/ui/switcherPopup.js';

import {holdInPlace} from './castplace.js';
import {isLight} from './config.js';
import {visibleRect} from './crop.js';
import {
    CornerEffect, EffectKind, HAVE_SNIPPETS, OUTLINE, OUTLINE_LIGHT, Thumbnail, hookEffect,
} from './corners.js';
import {easeSettled} from './settle.js';
import {steadyLine} from './text.js';
import {isHelper} from './tiling.js';
import {HOVER_MS} from './motion.js';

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
const MAX_ASPECT = 1.8;        // a wider window has a lower card, as wide as this times its height
// Of the half widths of two neighbouring cards: how far apart their middles are.
const OVERLAP = 0.42;
const STEP_SCALE = 0.86;       // a card one place further back is this much smaller
const STEP_TILT = 5;           // degrees, outwards, for each place back
// Of the front height: a card a places back is lower by this times a(a + 1) / 2.
const STEP_DROP = 0.03;
const DIM = [0, 0.28, 0.44, 0.58];  // the darkening of a card 0, 1, 2, 3 places back
const SHOWN = DIM.length - 1;  // cards further back than this are not shown
const FAN_MS = 150;            // a card moves to its new place over this long
const HOVER_LIFT = 14;         // px, a card under the pointer rises this far,
const HOVER_GROW = 1.04;       // grows this much,
const HOVER_DIM = 0.25;        // and keeps this share of its darkening
const FADE_MS = 90;
const RADIUS = 12;             // px, the corners of a card
// px of nothing around a card's picture. The picture is turned with the
// card, and its edge, which the corners' shader draws with soft sides,
// is then inside the texture: the edge of a texture is drawn hard.
const EDGE = 2;
const ICON_SIZE = 32;          // px, an icon under the fan
const CAPTION_GAP = 22;        // px from the bottom of the front card to the card under it
const CARD_GAP = 8;            // px between the card of the icons and the card of the title
const TITLE_SHARE = 0.6;       // of the monitor's width: the widest the title's card gets
const TITLE_APART = 32;        // px, see _titleWidth()

function scaleFactor() {
    return St.ThemeContext.get_for_stage(global.stage).scale_factor;
}

/** Windows in most-recently-used order, as the shell's own switcher lists them. */
function recentWindows() {
    return global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null)
        .map(w => w.is_attached_dialog() ? w.get_transient_for() : w)
        .filter((w, i, a) => w && !w.skip_taskbar && !isHelper(w) && a.indexOf(w) === i);
}

/**
 * A picture of a window as it is drawn now, without its place on the strip
 * and the shade of the sidebar (lib/castplace.js): {content, width, height},
 * in px of the stage, or null.
 */
function pictureOf(config, tiling, win) {
    // The actor of a window on another workspace is not where its tile
    // says, and a minimized window is not drawn.
    const actor = win.get_compositor_private();
    const workspace = global.workspace_manager.get_active_workspace();
    if (!actor || win.minimized || !win.located_on_workspace(workspace))
        return null;
    const shown = visibleRect(config, win);
    if (shown.width < 1 || shown.height < 1)
        return null;
    const release = holdInPlace(config, win, false);
    let content = null;
    try {
        // The clip is in the coordinates of the actor's parent. The hold
        // has the drawn part at the corner of the actor.
        content = actor.paint_to_content(new Mtk.Rectangle({
            x: Math.floor(actor.x), y: Math.floor(actor.y),
            width: shown.width, height: shown.height,
        }));
    } catch (e) {
        console.warn(`kelpshell: switcher picture: ${e.message}`);
    } finally {
        release();
        tiling?.tiles.get(win)?.sync();
    }
    return content ? {content, width: shown.width, height: shown.height} : null;
}

// The round corners of a card and the outline of a window around them.
const CardCorners = GObject.registerClass(
class KelpSwitcherCorners extends CornerEffect {
    get _shaded() {
        return false;
    }
});

hookEffect(CardCorners, EffectKind.CARD, () => CardCorners.prototype._snippet());

const SwitcherList = GObject.registerClass({
    Signals: {
        'item-activated': {param_types: [GObject.TYPE_INT]},
        'item-entered': {param_types: [GObject.TYPE_INT]},
        'item-removed': {param_types: [GObject.TYPE_INT]},
    },
}, class KelpSwitcherList extends St.Widget {
    _init(windows, {backdrop, config, tiling}, monitor) {
        super._init({reactive: true, clip_to_allocation: true});
        // For lib/stock.js, which gives the shell's switchers a material.
        this.ownMaterial = true;
        const s = scaleFactor();
        this._cards = [];
        this._icons = [];
        this._ghosts = null;     // the hand in the order it had before, fading out
        this._selected = -1;
        this._hovered = -1;
        this._height = Math.round(Math.min(FRONT_HEIGHT * s, monitor.height * FRONT_SHARE));
        this._monitorWidth = monitor.width;

        // Under the fan: a card with the icons of the windows, and under it
        // a card with the title of the selected window, as wide as the
        // title (see _titleWidth).
        this._iconRow = new St.BoxLayout({style_class: 'kelp-card kelp-switcher-icons'});
        this._iconBin = backdrop.wrap(this._iconRow, 'kelp-shadow-float');
        this._caption = new St.Label({style_class: 'kelp-switcher-title', x_align: Clutter.ActorAlign.FILL});
        steadyLine(this._caption);
        this._titleCard = new St.Bin({style_class: 'kelp-card kelp-switcher-title-card', child: this._caption});
        this._titleBin = backdrop.wrap(this._titleCard, 'kelp-shadow-float');
        this._titleBin.opacity = 0;

        const tracker = Shell.WindowTracker.get_default();
        for (const win of windows) {
            const app = tracker.get_window_app(win);
            const card = this._buildCard(win, app, config, tiling, s);
            this._cards.push(card);
            this.add_child(card);
            const icon = this._buildIcon(card, app);
            this._icons.push(icon);
            this._iconRow.add_child(icon);
        }
        this.add_child(this._iconBin);
        this.add_child(this._titleBin);
    }

    vfunc_get_preferred_width(_forHeight) {
        const width = this._monitorWidth - 48 * scaleFactor();
        return [width, width];
    }

    vfunc_get_preferred_height(_forWidth) {
        const s = scaleFactor();
        const [, icons] = this._iconBin.get_preferred_height(-1);
        const [, title] = this._titleBin.get_preferred_height(-1);
        const caption = icons + CARD_GAP * s + title;
        // Room for the cards that hang lower.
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
            const x = Math.round((width - card._width) / 2);
            const y = middleY - Math.round(card._height / 2);
            card.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + card._width, y2: y + card._height}));
        }
        this._ghosts?.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: box.get_height()}));
        const place = (bin, w, y) => {
            const [, h] = bin.get_preferred_height(w);
            const x = Math.round((width - w) / 2);
            bin.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + w, y2: y + h}));
            return y + h;
        };
        const [, iw] = this._iconBin.get_preferred_width(-1);
        const top = Math.round(16 * s + this._height + CAPTION_GAP * s);
        const below = place(this._iconBin, Math.min(iw, width), top);
        place(this._titleBin, Math.round(this._titleShown ?? iw), below + CARD_GAP * s);
    }

    _buildCard(win, app, config, tiling, s) {
        const picture = pictureOf(config, tiling, win);
        const frame = picture ?? win.get_frame_rect();
        const aspect = frame.width / Math.max(1, frame.height);
        let h = this._height;
        let w = Math.round(h * aspect);
        if (w > h * MAX_ASPECT) {
            w = Math.round(h * MAX_ASPECT);
            h = Math.round(w / aspect);
        }

        const card = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            track_hover: true,
            width: w,
            height: h,
        });
        card._width = w;
        card._height = h;
        card.set_pivot_point(0.5, 0.5);

        const shadow = new St.Widget({style_class: 'kelp-switcher-shadow', width: w, height: h});
        card.add_child(shadow);

        const edge = EDGE * s;
        const thumb = new St.Widget({
            width: w + 2 * edge,
            height: h + 2 * edge,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        if (picture) {
            const image = new Clutter.Actor({content: picture.content, x: edge, y: edge, width: w, height: h});
            // Mipmaps, made once: the picture is drawn at a third of its
            // size and less.
            image.set_content_scaling_filters(Clutter.ScalingFilter.TRILINEAR, Clutter.ScalingFilter.LINEAR);
            thumb.add_child(image);
        } else {
            // The window as the client last drew it.
            const source = win.get_compositor_private()?.get_first_child();
            const buffer = win.get_buffer_rect();
            const k = w / Math.max(1, frame.width);
            if (source) {
                const clip = new St.Widget({clip_to_allocation: true, x: edge, y: edge, width: w, height: h});
                clip.add_child(new Thumbnail({
                    source,
                    x: Math.round((buffer.x - frame.x) * k),
                    y: Math.round((buffer.y - frame.y) * k),
                    width: Math.round(buffer.width * k),
                    height: Math.round(buffer.height * k),
                }));
                thumb.add_child(clip);
            }
        }
        if (HAVE_SNIPPETS) {
            const corners = new CardCorners();
            corners.setShape([edge, edge, edge + w, edge + h], RADIUS * s,
                isLight() ? OUTLINE_LIGHT : OUTLINE, s);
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

        card._title = win.get_title() || app?.get_name() || '';
        card.connect('notify::hover', () => this._hover(card, card.hover));
        card.connect('button-release-event', () => {
            this.emit('item-activated', this._cards.indexOf(card));
            return Clutter.EVENT_STOP;
        });
        return card;
    }

    _buildIcon(card, app) {
        const icon = new St.Button({
            style_class: 'kelp-switcher-icon',
            child: app
                ? app.create_icon_texture(ICON_SIZE)
                : new St.Icon({icon_name: 'application-x-executable', icon_size: ICON_SIZE}),
            track_hover: true,
        });
        icon.connect('notify::hover', () => this._hover(card, icon.hover));
        icon.connect('clicked', () => this.emit('item-activated', this._cards.indexOf(card)));
        return icon;
    }

    /** The pointer is on a card or its icon, or has left it. */
    _hover(card, on) {
        const index = this._cards.indexOf(card);
        if (on)
            this._hovered = index;
        else if (this._hovered === index && !card.hover && !this._icons[index]?.hover)
            this._hovered = -1;
        else
            return;
        this._icons.forEach((icon, i) => {
            if (i === this._hovered)
                icon.add_style_pseudo_class('hover');
            else
                icon.remove_style_pseudo_class('hover');
        });
        this._cards.forEach((c, i) => this._place(c, i, HOVER_MS));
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
                // A card shows at least the share of its width that one of
                // two cards of one size shows, 2 * OVERLAP: a thin column
                // behind a full-width window was hidden by it all but a
                // few px.
                if (a <= SHOWN)
                    x += Math.max((half + own) * OVERLAP, half - own + 2 * own * OVERLAP);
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

    /** A card to its place in the fan, lifted if it is under the pointer. */
    _place(card, index, duration) {
        const p = card._place;
        if (!p)
            return;
        const lifted = index === this._hovered && index !== this._selected;
        const grow = lifted ? HOVER_GROW : 1;
        const to = {
            translation_x: Math.round(p.x),
            translation_y: Math.round(p.y - (lifted ? HOVER_LIFT * scaleFactor() : 0)),
            scale_x: p.scale * grow,
            scale_y: p.scale * grow,
            rotation_angle_z: p.tilt,
            opacity: p.shown ? 255 : 0,
        };
        const dim = Math.round(255 * p.dim * (lifted ? HOVER_DIM : 1));
        // The card's copy in the old order moves as the card does.
        const moved = card._ghost ? [card, card._ghost] : [card];
        for (const actor of moved)
            actor.remove_all_transitions();
        card._dim.remove_all_transitions();
        if (!duration || !St.Settings.get().enable_animations) {
            for (const actor of moved)
                actor.set(to);
            card._dim.opacity = dim;
            return;
        }
        const mode = Clutter.AnimationMode.EASE_OUT_CUBIC;
        // A move starts once the frame it changes has been drawn: a card
        // that comes into the fan is drawn for the first time, and a move
        // on the clock that took that frame's time looked too fast.
        for (const actor of moved)
            easeSettled(actor, {...to, duration, mode});
        easeSettled(card._dim, {opacity: dim, duration, mode});
    }

    /**
     * Keep the hand on the screen in the order its cards lie in now, as
     * copies over the cards, and fade the copies out over FAN_MS: the
     * cards under them are put in their new order by highlight(). A card
     * was in front of its neighbour from the frame of the key press, while
     * it was still the smaller one of the two and 150 ms from its place.
     *
     * A copy has the place, size, turn and opacity of its card in every
     * frame: _place() gives both the same move. The darkening is in the
     * card, so the copy shows it.
     */
    _ghostOrder() {
        const ghosts = new Clutter.Actor({reactive: false});
        // Drawn as one picture, which fades: a copy that fades by itself
        // shows the copy under it.
        ghosts.set_offscreen_redirect(Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
        for (const card of this.get_children()) {
            if (!this._cards.includes(card))
                continue;
            const box = card.get_allocation_box();
            const ghost = new Clutter.Clone({
                source: card,
                x: box.x1, y: box.y1, width: card._width, height: card._height,
                translation_x: card.translation_x, translation_y: card.translation_y,
                scale_x: card.scale_x, scale_y: card.scale_y,
                rotation_angle_z: card.rotation_angle_z,
                opacity: card.opacity,
            });
            ghost.set_pivot_point(0.5, 0.5);
            ghosts.add_child(ghost);
            card._ghost = ghost;
        }
        this._ghosts = ghosts;
        this.add_child(ghosts);
        easeSettled(ghosts, {
            opacity: 0,
            duration: FAN_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onStopped: () => {
                if (this._ghosts === ghosts)
                    this._dropGhosts();
            },
        });
    }

    _dropGhosts() {
        const ghosts = this._ghosts;
        if (!ghosts)
            return;
        this._ghosts = null;
        for (const card of this._cards)
            card._ghost = null;
        ghosts.remove_all_transitions();
        ghosts.destroy();
    }

    highlight(index) {
        const first = this._selected < 0;
        // A selection that comes while the hand still fades from an older
        // order starts from the order of the cards, the one before this.
        this._dropGhosts();
        if (!first && index !== this._selected && St.Settings.get().enable_animations)
            this._ghostOrder();
        this._selected = index;
        const places = this._fan(index);
        // The front card on top, then outwards.
        const order = this._cards.map((card, i) => ({card, a: Math.abs(i - index)}))
            .sort((p, q) => q.a - p.a);
        for (const {card} of order)
            this.set_child_above_sibling(card, null);
        if (this._ghosts)
            this.set_child_above_sibling(this._ghosts, null);
        this.set_child_above_sibling(this._iconBin, null);
        this.set_child_above_sibling(this._titleBin, null);
        this._cards.forEach((card, i) => {
            card._place = places[i];
            this._place(card, i, first ? 0 : FAN_MS);
        });
        this._icons.forEach((icon, i) => {
            if (i === index)
                icon.add_style_pseudo_class('selected');
            else
                icon.remove_style_pseudo_class('selected');
        });
        this._caption.text = this._cards[index]?._title ?? '';
        this._setTitleWidth(first);
    }

    /**
     * The width of the title's card: the title's own, at most TITLE_SHARE
     * of the list. A width within TITLE_APART of the icons' card is made
     * that width, or TITLE_APART more: the sides of the two cards line up
     * or lie well apart, and never run a few px beside each other.
     */
    _titleWidth() {
        const s = scaleFactor();
        const node = this._titleCard.get_theme_node();
        const [, text] = this._caption.get_preferred_width(-1);
        const [, iw] = this._iconBin.get_preferred_width(-1);
        const most = this._monitorWidth * TITLE_SHARE;
        let w = Math.min(most, text + node.get_horizontal_padding() +
            node.get_border_width(St.Side.LEFT) + node.get_border_width(St.Side.RIGHT));
        const apart = TITLE_APART * s;
        if (Math.abs(w - iw) < apart)
            w = w <= iw ? iw : Math.min(most, iw + apart);
        return Math.round(w);
    }

    /** The title's card eases to the width of the new title. */
    _setTitleWidth(first) {
        const to = this._titleWidth();
        this._titleTween?.stop();
        this._titleTween = null;
        if (first || this._titleShown === undefined || !St.Settings.get().enable_animations) {
            this._titleShown = to;
            this._titleBin.opacity = 255;
            this.queue_relayout();
            return;
        }
        const from = this._titleShown;
        const timeline = new Clutter.Timeline({actor: this, duration: FAN_MS});
        timeline.set_progress_mode(Clutter.AnimationMode.EASE_OUT_CUBIC);
        timeline.connect('new-frame', () => {
            this._titleShown = from + (to - from) * timeline.get_progress();
            this.queue_relayout();
        });
        timeline.connect('completed', () => {
            this._titleShown = to;
            this.queue_relayout();
        });
        this._titleTween = timeline;
        timeline.start();
    }

    removeItem(index) {
        this._dropGhosts();
        const [card] = this._cards.splice(index, 1);
        const [icon] = this._icons.splice(index, 1);
        card?.destroy();
        icon?.destroy();
        if (this._hovered === index)
            this._hovered = -1;
        this.emit('item-removed', index);
    }
});

const WindowSwitcher = GObject.registerClass(
class KelpWindowSwitcher extends SwitcherPopup.SwitcherPopup {
    _init(windows, owner, monitor) {
        super._init(windows);
        this._monitor = monitor;
        // The monitor a little darker behind the fan, so that the cards
        // stand out from the windows. It fades with the popup.
        this._shade = new St.Widget({style_class: 'kelp-switcher-shade'});
        this.add_child(this._shade);
        this._switcherList = new SwitcherList(windows, owner, monitor);
        // The list is drawn into one picture and that picture fades, so a
        // fading card does not show the card under its thumbnail or the
        // cards behind it.
        this._switcherList.set_offscreen_redirect(Clutter.OffscreenRedirect.ALWAYS);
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

    // The base class highlights a clicked window before the popup fades,
    // and the title would change during the fade. The fan stays as it is.
    _itemActivatedHandler(n) {
        this._selectedIndex = n;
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
    constructor({backdrop, config, tiling}) {
        this._backdrop = backdrop;
        this._config = config;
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
        let windows = recentWindows().filter(w => !this._tiling.dropdown?.is(w));
        if (name.startsWith('switch-group')) {
            const tracker = Shell.WindowTracker.get_default();
            const app = tracker.get_window_app(global.display.focus_window);
            windows = windows.filter(w => tracker.get_window_app(w) === app);
        }
        this._popup?.destroy();
        // On the monitor that is worked on, as the launcher is.
        const monitor = Main.layoutManager.monitors[this._tiling.activeMonitor] ??
            Main.layoutManager.primaryMonitor;
        const popup = new WindowSwitcher(windows,
            {backdrop: this._backdrop, config: this._config, tiling: this._tiling}, monitor);
        this._popup = popup;
        popup.connect('destroy', () => {
            if (this._popup === popup)
                this._popup = null;
        });
        if (!popup.show(binding.is_reversed(), name, binding.get_mask()))
            popup.destroy();
    }
}
