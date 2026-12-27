// SPDX-License-Identifier: GPL-3.0-or-later

// The sidebar: a column of cards on the left edge of the primary monitor.
// Clock, workspace minimap, media, notifications, downloads, privacy, and
// status controls. Cards that have nothing to show (no player, no
// notifications, an empty downloads folder, nothing recorded or listened
// to) are hidden. The downloads card is lib/downloads.js.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import GnomeDesktop from 'gi://GnomeDesktop';
import Gvc from 'gi://Gvc';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import Soup from 'gi://Soup?version=3.0';
import St from 'gi://St';

import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';
import {Spinner} from 'resource:///org/gnome/shell/ui/animation.js';

import {CONTROL, HOLD_BIT, MODE, OFF, ON, airpodsIcon, airpodsSymbol} from './airpods.js';
import {isOutputOf} from './handoff.js';
import {anchorRect, besidePlace} from './apart.js';
import {ControlCenter, Focus, brightnessShown} from './control.js';
import {setLayer} from './layers.js';
import {Today} from './today.js';
import {SideMenu, anyMenuOpen, openMenuRects, watchMenus} from './menu.js';
import {DISCLOSURE_MS, Slider, VOLUME_SETTLE_MS, VOLUME_WRITE_MS, disclosure, menuGroup, menuHeading, menuRow, menuSeparator, sliderRow, steadySlider} from './ui.js';
import {BackgroundApps} from './bgapps.js';
import {shell} from './compat.js';
import {Drives} from './drives.js';
import {Hotspots} from './hotspot.js';
import {Thumbnail} from './corners.js';
import {contentRect} from './crop.js';
import {DownloadsCard} from './downloads.js';
import {EDGE} from './edgefade.js';
import {HOVER_MS, MOTION_MS, comeOut, goIn, goUnder, isLeaving} from './motion.js';
import {sidebarSettled} from './peel.js';
import {afterSettle, easeSettled, holdTransitions} from './settle.js';
import {discard} from './discard.js';
import {picture} from './picture.js';
import {privateFolder, siteOf} from './private.js';
import {Spring} from './spring.js';
import {stackAt} from './stack.js';
import {steadyLine} from './text.js';

const VERTICAL = Clutter.Orientation.VERTICAL;
const HORIZONTAL = Clutter.Orientation.HORIZONTAL;
const COLLAPSE_MS = 240;
// ms the windows take to their new places when the sidebar changes its
// width: before the cards when they get narrower, after them when wider.
const WINDOWS_MS = 200;
// Frames of the monitor's refresh rate that one frame of the collapse
// animation plays at most. See Sidebar._widthItem.
const COLLAPSE_STEP_FRAMES = 1.5;
// The longest the cards wait for windows that are in their way while they
// slide into view (Sidebar._fits): a client that has not drawn its new size
// by then is left behind.
const ROOM_WAIT_MS = 500;
// Cards that leave a monitor for another one go towards a place this many
// times their width away, so they pass the edge of the monitor at speed.
// Towards the other monitor at once, twice their width away, they were out
// of view after 60 ms: three frames at 60 Hz, and none after one late frame.
// Towards the edge itself, they came to a stop there before they went on.
const EXIT_AIM = 1.2;
// The most the cards' way goes on in one frame, in seconds. The shell draws
// a late frame when a window enters or leaves fullscreen. With the whole
// time of that frame the cards were out of view in it.
const WAY_STEP_MAX = 0.02;
// Of 255: the icon of a minimized window in the minimap.
const MINIMIZED_OPACITY = 110;
// A card that comes or goes takes this long, as a row of the minimap does.
const CARD_MS = 200;

function scaleFactor() {
    return St.ThemeContext.get_for_stage(global.stage).scale_factor;
}

function label(text, styleClass, props = {}) {
    const l = new St.Label({text, style_class: styleClass, ...props});
    steadyLine(l);
    return l;
}

// The box the cards are in. Their shadows reach 14 px past them, which is
// 4 px into the first column of windows. With a paint volume that wide,
// every frame a window there draws also draws the 242 actors of the
// sidebar: 13 ms in each second at 60 frames (measured). The box draws
// nothing from setEdge() on, and reports no paint volume past it. St looks
// at no clip for that volume but clip_to_allocation, which would cut the
// shadows off at the cards.
const SidebarBox = GObject.registerClass(
class KelpSidebarBox extends St.BoxLayout {
    _init(params) {
        super._init(params);
        // The box is at the left edge of its monitor, and slides off that
        // edge by its translation. Another monitor can be there, and
        // nothing of the cards is drawn on that one, their shadows at rest
        // included: the cut is at the edge of the monitor.
        this.connect('notify::translation-x', () => this._cut());
        this._cut();
    }

    /** edge: the x in the box's own units from which nothing is drawn, null for no cut. */
    setEdge(edge) {
        if (edge === (this._edge ?? null))
            return;
        this._edge = edge;
        this._cut();
    }

    /** The x in the box's own units up to which nothing is drawn. */
    get _start() {
        return -this.translation_x;
    }

    _cut() {
        const start = this._start;
        // The other sides are not cut.
        const far = 65536;
        this.set_clip(start, -far, Math.max(0, (this._edge ?? far) - start), 2 * far);
        this.queue_redraw();
    }

    vfunc_get_paint_volume(volume) {
        if (!super.vfunc_get_paint_volume(volume))
            return false;
        const start = this._start, edge = this._edge ?? null;
        const origin = volume.get_origin();
        let x = origin.x, width = volume.get_width();
        if (x < start) {
            width = Math.max(0, x + width - start);
            x = start;
            origin.x = x;
            volume.set_origin(origin);
        }
        if (edge !== null && x + width > edge)
            width = Math.max(0, edge - x);
        volume.set_width(width);
        return true;
    }
});

// The mark that shows where a dragged minimap icon will land. It is drawn
// over the row, under the pointer. A drop goes to the actor under the pointer,
// found by picking, so the mark leaves itself out of picking and the drop
// reaches the row.
const InsertMark = GObject.registerClass(
class KelpInsertMark extends St.Widget {
    vfunc_pick() {
    }
});

// One child, shown from its top edge down to a share of its height: 1 is all
// of it, 0 is none. The share is a property, so it can be eased, and whatever
// is laid out under this actor moves up as the child closes. The child keeps
// its full height and is cut off, and fades with the share.
//
// With bottom, the child is shown from its lower edge up: for a child over
// something that stays where it is on the screen, so the child stays there
// too and what is over it moves.
const Reveal = GObject.registerClass({
    Properties: {
        'share': GObject.ParamSpec.double('share', 'share', 'share',
            GObject.ParamFlags.READWRITE, 0, 1, 1),
    },
}, class KelpReveal extends St.Widget {
    _init(child, bottom = false) {
        super._init({
            layout_manager: new Clutter.BinLayout(),
            clip_to_allocation: true,
            x_expand: true,
        });
        this._bottom = bottom;
        this._share = 1;
        this.add_child(child);
    }

    get share() {
        return this._share ?? 1;
    }

    set share(value) {
        if (value === this._share)
            return;
        this._share = value;
        if (this.first_child && !this._priming)
            this.first_child.opacity = Math.round(255 * value);
        this.notify('share');
        this.queue_relayout();
    }

    /**
     * Draw the child once before it opens, then run start(). A child that
     * opens from nothing is cut off entirely, so its first drawing, text
     * and icons that were just made, would come with the first step of
     * the opening and make that step long. Until then the child is drawn
     * at an opacity of 1 of 255, not cut off, which does not show.
     */
    prime(start) {
        const child = this.first_child;
        if (!child) {
            start();
            return;
        }
        this._priming = true;
        this.clip_to_allocation = false;
        child.opacity = 1;
        afterSettle(this, () => {
            this._priming = false;
            this.clip_to_allocation = true;
            child.opacity = Math.round(255 * this.share);
            start();
        });
    }

    vfunc_get_preferred_height(forWidth) {
        const [min, nat] = super.vfunc_get_preferred_height(forWidth);
        return [Math.round(min * this.share), Math.round(nat * this.share)];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const child = this.first_child;
        if (!child)
            return;
        const width = box.get_width();
        const [, height] = child.get_preferred_height(width);
        const place = new Clutter.ActorBox();
        place.set_origin(0, this._bottom ? box.get_height() - height : 0);
        place.set_size(width, height);
        child.allocate(place);
    }
});

// A card and the spacing under it, shown to a share of their height: 1 is
// all, 0 is none. What is over the slot in the sidebar moves down as it
// closes. The card is given that share of its height and fades with it, so
// it gets shorter from the top while its lower edge moves by the share of
// the spacing only. What is in the card has to take a height under its
// own, see FullHeight. The spacing is part of the slot, so a closed slot
// takes no room at all and nothing moves when the card is hidden after
// that.
//
// The slot of a card in the upper part of the sidebar has the spacing over
// the card (above). What is under it moves up as it closes, and the card
// gets shorter from below.
//
// Shown or hidden in one frame, the system card would move the downloads
// pile over it by the card's height in that frame. A card that kept its
// height and moved with the top of the slot would slide down and be cut
// off at the slot's lower edge: a card is to get shorter where it is. The
// media card and the notifications card are in such slots too.
/** ms of an icon's flight from `was`: what a flight cut short had left, or ROW_MS. */
function flightMs(was) {
    return was.left ? Math.max(1, Math.round(ROW_MS * was.left)) : ROW_MS;
}

// ms the sidebar keeps where the icon of a window was drawn after it has
// gone from the rows: a window of a monitor that went comes back in another
// row within SETTLE_MS of lib/tiling.js, and its icon flies there.
const SEEN_MS = 2000;

const CardSlot = GObject.registerClass({
    Properties: {
        'share': GObject.ParamSpec.double('share', 'share', 'share',
            GObject.ParamFlags.READWRITE, 0, 1, 1),
    },
}, class KelpCardSlot extends St.Widget {
    /** above: the spacing is over the card, for a slot under another card. */
    _init(child, above = false) {
        super._init({x_expand: true});
        this._above = above;
        this._gap = 0;
        this._shown = child.visible;
        this._share = child.visible ? 1 : 0;
        child.opacity = child.visible ? 255 : 0;
        this.add_child(child);
    }

    get share() {
        return this._share ?? 1;
    }

    /** Open or opening, as setShown() left it. */
    get shown() {
        return this._shown;
    }

    set share(value) {
        if (value === this._share)
            return;
        this._share = value;
        if (this.first_child)
            this.first_child.opacity = Math.round(255 * value);
        this.notify('share');
        this.queue_relayout();
    }

    /** px of spacing under the card, or over it. */
    set gap(px) {
        if (px === this._gap)
            return;
        this._gap = px;
        this.queue_relayout();
    }

    /**
     * Open the slot and show the card, or close it and hide the card, over
     * CARD_MS. In one frame with animate false, and for a slot that is not
     * on the screen.
     */
    setShown(show, animate = true) {
        const child = this.first_child;
        if (show === this._shown)
            return;
        this._shown = show;
        this.remove_transition('share');
        if (!animate || !this.mapped || !St.Settings.get().enable_animations) {
            this.share = show ? 1 : 0;
            child.visible = show;
            return;
        }
        if (show)
            child.show();
        this.ease_property('share', show ? 1 : 0, {
            duration: CARD_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (!show)
                    child.hide();
            },
        });
    }

    vfunc_get_preferred_width(forHeight) {
        return this.first_child?.get_preferred_width(forHeight) ?? [0, 0];
    }

    vfunc_get_preferred_height(forWidth) {
        const child = this.first_child;
        if (!child?.visible)
            return [0, 0];
        const [, nat] = child.get_preferred_height(forWidth);
        // Not rounded: the column the slot is in rounds, see CardColumn.
        const height = (nat + this._gap) * this.share;
        return [height, height];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const child = this.first_child;
        if (!child?.visible)
            return;
        const width = box.get_width();
        const [, nat] = child.get_preferred_height(width);
        const gap = Math.min(box.get_height(), Math.round(this._gap * this.share));
        const place = new Clutter.ActorBox();
        place.set_origin(0, this._above ? gap : 0);
        place.set_size(width, Math.min(box.get_height() - gap, Math.ceil(nat * this.share)));
        child.allocate(place);
    }
});

// One child at its natural height, with its lower edge on the lower edge of
// this actor, or its top on the top (top: true). In an actor that is given
// less than that height the rest of the child is cut off, and nothing in
// the child is squeezed or moves. For what is in a card of a CardSlot: the
// edge is the one of the card that stays where it is while the slot closes.
//
// easeOver() is for a child whose own height changes in one frame, a list
// that is built again: this actor then goes from the height it had to the
// new one over CARD_MS, by tail, the px added to the child's height.
const FullHeight = GObject.registerClass({
    Properties: {
        'tail': GObject.ParamSpec.double('tail', 'tail', 'tail',
            GObject.ParamFlags.READWRITE, -100000, 100000, 0),
    },
}, class KelpFullHeight extends St.Widget {
    _init(child, top = false) {
        super._init({clip_to_allocation: true, x_expand: true});
        this._top = top;
        this._tail = 0;
        this.add_child(child);
    }

    get tail() {
        return this._tail ?? 0;
    }

    set tail(value) {
        if (value === this._tail)
            return;
        this._tail = value;
        this.notify('tail');
        this.queue_relayout();
    }

    /** change() changes the height of the child. */
    easeOver(change) {
        // An actor that is not on the stage has no style to be measured with.
        const width = this.mapped ? this.width : 0;
        const animate = width > 0 && St.Settings.get().enable_animations;
        // The height it is drawn at, a tail that still runs included.
        const before = animate ? this.height : 0;
        change();
        this.remove_transition('tail');
        if (!animate) {
            this.tail = 0;
            return;
        }
        const [, after] = this.first_child.get_preferred_height(width);
        this.tail = before - after;
        this.ease_property('tail', 0, {
            duration: CARD_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    vfunc_get_preferred_width(forHeight) {
        return this.first_child.get_preferred_width(forHeight);
    }

    vfunc_get_preferred_height(forWidth) {
        const [min, nat] = this.first_child.get_preferred_height(forWidth);
        const tail = this.tail;
        if (!tail)
            return [min, nat];
        // A whole pixel, as for EaseList.
        const height = Math.round(Math.max(0, nat + tail));
        return [height, height];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.get_width();
        const [, height] = this.first_child.get_preferred_height(width);
        const place = new Clutter.ActorBox();
        place.set_origin(0, this._top ? 0 : box.get_height() - height);
        place.set_size(width, height);
        this.first_child.allocate(place);
    }
});

// Some of the cards of the sidebar, one under the other, with no spacing of
// its own. Each card or slot asks for the height it has in this frame, in
// parts of a pixel, and the edges between them are put on whole pixels here
// (lib/stack.js): slots that open and close at once do not move what is under
// them up and down by a pixel, however many there are.
const CardColumn = GObject.registerClass(
class KelpCardColumn extends St.BoxLayout {
    _init(params = {}) {
        super._init({orientation: VERTICAL, x_expand: true, ...params});
    }

    _stack(width) {
        const children = this.get_children().filter(child => child.visible);
        const parts = children.map(child => {
            const [, height] = child.get_preferred_height(width);
            return {from: height, to: height, fromGap: 0, gap: 0};
        });
        return {children, ...stackAt(parts, 1)};
    }

    vfunc_get_preferred_height(forWidth) {
        const [min] = super.vfunc_get_preferred_height(forWidth);
        const {height} = this._stack(forWidth);
        return [Math.min(Math.floor(min), height), height];
    }

    vfunc_allocate(box) {
        const width = box.get_width();
        const {children, tops, heights, height} = this._stack(width);
        // Too little room: the box shares it out by what each can do without.
        if (box.get_height() < height) {
            super.vfunc_allocate(box);
            return;
        }
        this.set_allocation(box);
        children.forEach((child, i) => {
            const place = new Clutter.ActorBox();
            place.set_origin(0, tops[i]);
            place.set_size(width, heights[i]);
            child.allocate(place);
        });
    }
});

// The title line of a row in an EaseList. It has its height or none, from one
// frame to the next: the list is what goes from one height to the other. A
// line that has just closed is still drawn, over nothing, while it fades and
// the row gets lower over it.
const TitleLine = GObject.registerClass(
class KelpTitleLine extends St.Widget {
    _init(child, open) {
        super._init({x_expand: true, opacity: open ? 255 : 0});
        this._open = open;
        this.add_child(child);
    }

    get open() {
        return this._open;
    }

    set open(value) {
        if (value === this._open)
            return;
        this._open = value;
        this.queue_relayout();
    }

    vfunc_get_preferred_width(forHeight) {
        return this.first_child.get_preferred_width(forHeight);
    }

    vfunc_get_preferred_height(forWidth) {
        return this._open ? this.first_child.get_preferred_height(forWidth) : [0, 0];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.get_width();
        const place = new Clutter.ActorBox();
        place.set_origin(0, 0);
        place.set_size(width, this.first_child.get_preferred_height(width)[1]);
        this.first_child.allocate(place);
    }
});

// A row of an EaseList. What is in it has its own height from the top of the
// row, whatever height the list gives the row, and is cut at the row's lower
// edge by the list.
//
// The row of a workspace that is gone stays in the list for a while more
// (close). What is in it slides out past the left edge of the row over
// ROW_SLIDE_MS, and then the row gets lower from the height it had to
// nothing over ROW_MS, so the rows under it move up to their places. With
// the two at once, or with the row only getting lower, a row of 28 px is
// gone before it is seen to go. gone goes from 0 to 1 for that.
const ROW_MS = 200;
const ROW_SLIDE_MS = 200;

const EaseRow = GObject.registerClass({
    Properties: {
        'gone': GObject.ParamSpec.double('gone', 'gone', 'gone',
            GObject.ParamFlags.READWRITE, 0, 1, 0),
    },
}, class KelpEaseRow extends St.Button {
    get gone() {
        return this._gone ?? 0;
    }

    set gone(value) {
        if (value === this._gone)
            return;
        this._gone = value;
        this.notify('gone');
        this.queue_relayout();
    }

    /** The height of what is in the row, whatever share of it is shown. */
    contentHeight(forWidth) {
        return super.vfunc_get_preferred_height(forWidth)[1];
    }

    /**
     * The row is between two forms by a swipe (Minimap._morphRow): at an
     * amount from 0 to 1 it has that share of the way from one height to
     * the other. What is in it is on whole pixels for itself, and its
     * height would go in steps that do not add up with the other row's.
     */
    setBetween(heights, amount) {
        this._between = heights[0] + (heights[1] - heights[0]) * amount;
        this.queue_relayout();
    }

    /** Whether a swipe has it between two forms. */
    get between() {
        return (this._between ?? null) !== null;
    }

    /** Whether the row is on its way out, see close(). */
    get closing() {
        return this._closing === true;
    }

    /**
     * The share it still takes of the space between it and the next row,
     * see EaseList.
     */
    get gap() {
        return 1 - this.gone;
    }

    /**
     * Out to the left and then to a height of nothing, see above, then it
     * is destroyed. It takes no clicks and no drops for that time.
     */
    close() {
        if (this._closing)
            return;
        this._from = this.height;
        this._closing = true;
        this.reactive = false;
        this.can_focus = false;
        // No hover or focus fill on the way out: the pointer is often still
        // over the row whose window it closed, and the row takes no more
        // events to lose it.
        const plain = actor => {
            if (actor instanceof St.Widget) {
                actor.hover = false;
                actor.remove_style_pseudo_class('hover');
                actor.remove_style_pseudo_class('focus');
                actor.remove_style_pseudo_class('active');
            }
            for (const child of actor.get_children())
                plain(child);
        };
        plain(this);
        this._delegate = null;
        this.child?.ease({
            translation_x: -this.width,
            duration: ROW_SLIDE_MS,
            mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
        });
        this.ease_property('gone', 1, {
            delay: ROW_SLIDE_MS,
            duration: ROW_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => this.destroy(),
        });
        // With the rows that have just been built, as in EaseList.start().
        if (this.child)
            holdTransitions(this.child, ['translation-x']);
        holdTransitions(this, ['gone']);
    }

    vfunc_get_preferred_height(forWidth) {
        if (this._closing) {
            const height = this._from * (1 - this.gone);
            return [height, height];
        }
        const [min, nat] = super.vfunc_get_preferred_height(forWidth);
        const between = this._between ?? null;
        return between === null ? [min, nat] : [between, between];
    }

    vfunc_allocate(box) {
        const child = this.child;
        if (!child || (!this._closing && box.get_height() === this.contentHeight(box.get_width()))) {
            super.vfunc_allocate(box);
            return;
        }
        this.set_allocation(box);
        const content = this.get_theme_node().get_content_box(box);
        const width = content.x2 - content.x1;
        const [, height] = child.get_preferred_height(width);
        const place = new Clutter.ActorBox();
        place.set_origin(content.x1, content.y1);
        place.set_size(width, height);
        child.allocate(place);
    }
});

// A list whose rows change their heights together. The rows are built again
// each time a window, the focus or the workspace changes. The active
// workspace has larger icons and a line for a title, so a change of workspace
// would make one row lower and another higher in one frame, and the card with
// them.
//
// Nothing in a row eases its own height. capture() keeps the places the rows
// were last given, the rows are then changed or replaced by others in one go,
// and start() takes the list from those places to the new ones over ROW_MS,
// by progress. The list needs to know nothing of what is in a row or of what
// has changed: what it draws is between the two in any case, and adds up in
// every frame (lib/stack.js). A row is the same one as before by its
// stackKey, and one with a new key comes from no height.
//
// followers: other lists that go by the progress of this one, so that a line
// that closes here and one that opens there are on one clock.
//
// A row that is closing takes one of the spaces between rows with it: the one
// after it, by its share (EaseRow.gap), or the one before it when only
// closing rows follow. With the whole space left until the row is destroyed,
// the rows under it would move up by that space in the frame after.
const EaseList = GObject.registerClass({
    Properties: {
        'progress': GObject.ParamSpec.double('progress', 'progress', 'progress',
            GObject.ParamFlags.READWRITE, 0, 1, 1),
    },
}, class KelpEaseList extends St.BoxLayout {
    _init(params) {
        super._init(params);
        this.followers = new Set();
        this._laid = new Map();    // row -> {height, gap} in the last layout
        this._from = null;         // stackKey -> the same when the change began, null at rest
    }

    get progress() {
        return this._progress ?? 1;
    }

    set progress(value) {
        if (value === this._progress)
            return;
        this._progress = value;
        this.notify('progress');
        for (const list of [this, ...this.followers]) {
            list._share = value;
            list.queue_relayout();
        }
    }

    /** The rows are about to change. */
    capture() {
        for (const list of [this, ...this.followers])
            list._from = new Map([...list._laid].filter(([row]) => !row.closing).map(([row, was]) => [row.stackKey, was]));
    }

    /** They have changed: to their new heights from the ones captured. */
    start(animate) {
        this.remove_transition('progress');
        if (!animate) {
            this._rest();
            return;
        }
        this.progress = 0;
        this.ease_property('progress', 1, {
            duration: ROW_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => this._rest(),
        });
        // The rows have just been built: their first layout and their
        // styles take part of the first frames.
        holdTransitions(this, ['progress']);
    }

    _rest() {
        this.progress = 1;
        for (const list of [this, ...this.followers]) {
            list._from = null;
            list.queue_relayout();
        }
    }

    /** The rows that stand for a workspace: not the ones that are closing. */
    get rows() {
        return this.get_children().filter(row => !row.closing);
    }

    /** The space after each of children, px: nothing after the last one. */
    _gaps(children) {
        const spacing = this.layout_manager?.spacing ?? 0;
        // Only closing rows from here on.
        let last = children.length;
        while (last > 0 && children[last - 1].closing)
            last--;
        return children.map((child, i) => {
            if (i === children.length - 1)
                return 0;
            if (i + 1 >= last)
                return spacing * (children[i + 1].gap ?? 1);
            return spacing * (child.gap ?? 1);
        });
    }

    _stack(width) {
        const children = this.get_children().filter(child => child.visible);
        const gaps = this._gaps(children);
        const wanted = children.map(child => child.get_preferred_height(width)[1]);
        const parts = children.map((child, i) => {
            const to = wanted[i], gap = gaps[i];
            if (!this._from || child.closing)
                return {from: to, to, fromGap: gap, gap};
            const was = this._from.get(child.stackKey);
            return {from: was?.height ?? 0, to, fromGap: was?.gap ?? 0, gap};
        });
        return {children, wanted, ...stackAt(parts, this._from ? this._share ?? 1 : 1)};
    }

    vfunc_get_preferred_height(forWidth) {
        const node = this.get_theme_node();
        const {height} = this._stack(node.adjust_for_width(forWidth));
        return node.adjust_preferred_height(height, height);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const content = this.get_theme_node().get_content_box(box);
        const width = content.x2 - content.x1;
        const {children, wanted, tops, heights, height} = this._stack(width);
        this._laid.clear();
        children.forEach((child, i) => {
            const place = new Clutter.ActorBox();
            place.set_origin(content.x1, content.y1 + tops[i]);
            place.set_size(width, heights[i]);
            // Cut only while its height is not the one it asks for: at
            // rest the picture of an icon may reach past its row.
            child.clip_to_allocation = child.closing || child.between === true ||
                Math.abs(heights[i] - wanted[i]) > 0.5;
            child.allocate(place);
            if (!child.closing) {
                this._laid.set(child,
                    {height: heights[i], gap: (tops[i + 1] ?? height) - tops[i] - heights[i]});
            }
        });
    }
});

// The fill behind the active workspace of the minimap, and the one behind
// the icon of the focused window. Each is one actor that moves to its new
// place over ROW_MS when the workspace or the focus changes.
//
// The fills are not the backgrounds of the row and of the icon themselves.
// The rows are built again at every change, so such a fill would be gone
// from one place and there at another in one frame.
//
// A mark has the place of its target, an actor of the list, which
// MarkedList reads at every layout. While it moves, its place is between the
// one it had when the target changed (from) and the one the target has now,
// by progress. The target is a new actor after every rebuild: key tells
// whether it stands for the same workspace or window as the one before.
//
// During a three-finger swipe, and while the workspaces slide, the mark is
// held between two actors of the list by the share of the way the swipe has
// gone (hold), so it moves with the fingers and with the windows. The
// workspace and the focus change only when the fingers lift or later: a
// mark that waits for its target would stand still for the whole swipe and
// move after it.
//
// A workspace with no window has no icon for the fill of the focused window.
// On the way there the fill stays on its icon and fades by the share of the
// way, and on the way back it comes in again (the weights of hold). After a
// key, it goes with the icon it was on while it fades (rest in moveTo).
// Without the two, the fill stood at full opacity for a whole swipe to an
// empty workspace and went out after the slide, at a place its icon had
// left by then.
const Mark = GObject.registerClass({
    Properties: {
        'progress': GObject.ParamSpec.double('progress', 'progress', 'progress',
            GObject.ParamFlags.READWRITE, 0, 1, 1),
    },
}, class KelpMark extends St.Widget {
    _init(styleClass) {
        super._init({style_class: styleClass, reactive: false, opacity: 0});
        this.target = null;
        this.key = null;
        this.last = null;   // the key it had before it lost its target
        this.from = null;   // [x, y, width, height] in the list
        this.box = null;    // where it was put by the last layout
        this.pair = null;   // [a, b, share, weights]: held between two actors, see hold()
    }

    /**
     * Between two actors of the list, share of the way from a to b, whatever
     * the target is.
     *
     * weights: [at a, at b], 1 where the mark is shown when the swipe rests
     * there and 0 where it is not. Its opacity is between the two by the
     * share. With a weight of 0 at one end it does not move: it is on the
     * actor of the other end, and that end can then have no actor (null).
     * Without weights the opacity is left as it is.
     */
    hold(a, b, share, weights = null) {
        for (const actor of [a, b]) {
            if (!actor || this.pair?.includes(actor))
                continue;
            actor.connect('destroy', () => {
                if (this.pair?.includes(actor))
                    this.pair = null;
            });
        }
        this.pair = [a, b, share, weights];
        if (weights) {
            this.remove_transition('opacity');
            this.opacity = Math.round(255 * (weights[0] * (1 - share) + weights[1] * share));
        }
        this.get_parent()?.queue_relayout();
    }

    /**
     * No longer held. The mark stays where it is until settle(), or until
     * moveTo() sends it to a new target from there. Returns whether it was
     * held.
     */
    release() {
        if (!this.pair)
            return false;
        this.pair = null;
        this.remove_transition('progress');
        this.from = this.box;
        this.progress = this.box ? 0 : 1;
        return true;
    }

    /** From where release() left it to its target over ROW_MS, unless it is on its way already. */
    settle() {
        // A swipe that ended part of the way to a workspace with no window
        // leaves the mark at the opacity it had there.
        const opacity = this.key !== null ? 255 : 0;
        if (this.opacity !== opacity && !this.get_transition('opacity'))
            this.ease({opacity, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        if (this.progress >= 1 || this.get_transition('progress'))
            return;
        this.ease_property('progress', 1, {
            duration: ROW_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    get progress() {
        return this._progress ?? 1;
    }

    set progress(value) {
        if (value === this._progress)
            return;
        this._progress = value;
        this.notify('progress');
        this.get_parent()?.queue_relayout();
    }

    /**
     * actor: the new target, or null for none. animate: false puts it there
     * at once. rest: with no target, the actor the mark fades out on. It
     * goes there from where it is over ROW_MS, as the rows take their new
     * heights, and fades for as long. Without one it fades where it is.
     * moved: the target stands for the same thing as before at another
     * place, an icon whose window was moved: the mark goes there as the
     * icon does (Flyer).
     */
    moveTo(actor, key, animate, rest = null, moved = false) {
        const before = this.key;
        const last = this.last;
        const target = actor ?? rest;
        this.target = target;
        this.key = actor ? key : null;
        if (actor)
            this.last = null;
        else if (before !== null)
            this.last = before;
        target?.connect('destroy', () => {
            if (this.target === target)
                this.target = null;
        });
        this.get_parent()?.queue_relayout();
        const fade = (opacity, duration = 120) => {
            if (!animate) {
                this.remove_transition('opacity');
                this.opacity = opacity;
            } else if (this.opacity !== opacity || this.get_transition('opacity')) {
                // Also at that opacity now and on its way to another: a
                // fade that has just started has not changed it yet.
                this.ease({opacity, duration, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            }
        };
        const slide = () => {
            this.from = this.box;
            this.progress = 0;
            this.ease_property('progress', 1, {
                duration: ROW_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        };
        if (!actor) {
            // Only when it has just lost its target: a later rebuild finds
            // it on its way, and leaves it there.
            const leaves = animate && before !== null && this.box && this.opacity > 0;
            if (!animate || !rest) {
                this.remove_transition('progress');
                this.progress = 1;
            } else if (leaves) {
                this.remove_transition('progress');
                slide();
            }
            fade(0, ROW_MS);
            // The rows have just been built, as in EaseList.start().
            if (leaves)
                holdTransitions(this, rest ? ['progress', 'opacity'] : ['opacity']);
            return;
        }
        if (!animate) {
            this.remove_transition('progress');
            this.progress = 1;
        } else if (this.key !== before || moved) {
            this.remove_transition('progress');
            // From where it is, also while it fades out on the icon it
            // has just left: the focus is on no window for a moment in
            // some changes. With no place before, or one that has faded
            // out, it is at its target at once and fades in.
            const slides = (before !== null || last !== null) && this.box && this.opacity > 0;
            this.from = slides ? this.box : null;
            this.progress = slides ? 0 : 1;
            if (slides) {
                slide();
                // The rows have just been built, as in EaseList.start().
                holdTransitions(this, ['progress']);
            }
        }
        fade(255);
    }
});

// An icon of the minimap on its way to a new place: the icon of a window
// that was moved along its strip or to another workspace, and the icons that
// make room for it.
//
// The rows are built again at every change, so such an icon would be gone
// from one place and there at another in one frame. A picture of the new
// icon is drawn in its place, from where the old icon was (from) to where
// the new one is, by progress, as a Mark is. The icon itself is not drawn
// for that time. It is not the icon that is moved: a row that takes a new
// height cuts what is in it (EaseRow), and an icon that comes from another
// row would be drawn only once it is inside its own.
//
// The picture has the size of the place it is at, so an icon that goes to a
// row with smaller icons gets smaller on the way. A clone is drawn without
// the opacity of what its source is in: it has the opacity the icons of the
// row it left had, and goes to that of the row it is in now.
const Flyer = GObject.registerClass({
    Properties: {
        'progress': GObject.ParamSpec.double('progress', 'progress', 'progress',
            GObject.ParamFlags.READWRITE, 0, 1, 0),
    },
}, class KelpFlyer extends Clutter.Clone {
    _init(cell, from, opacity) {
        super._init({source: cell, reactive: false, opacity});
        this.cell = cell;
        this.from = from;   // [x, y, width, height] in the list
        this.box = from;    // where it was put by the last layout
        cell._flying = true;
        cell.opacity = 0;
        cell.connectObject('destroy', () => {
            this.cell = null;
            this.destroy();
        }, this);
        // The icon is drawn again, unless it is gone first.
        this.connect('destroy', () => {
            const shown = this.cell;
            this.cell = null;
            if (!shown)
                return;
            shown.disconnectObject(this);
            shown._flying = false;
            shown.opacity = 255;
        });
    }

    get progress() {
        return this._progress ?? 0;
    }

    set progress(value) {
        if (value === this._progress)
            return;
        this._progress = value;
        this.notify('progress');
        this.get_parent()?.queue_relayout();
    }

    /**
     * To the place of its icon over ROW_MS, or over `duration` for one that
     * goes on from a flight a rebuild cut short, and to the opacity the
     * icons there have.
     */
    start(opacity, duration = ROW_MS) {
        this.ease_property('progress', 1, {
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => this.destroy(),
        });
        const held = ['progress'];
        if (opacity !== this.opacity) {
            this.ease({opacity, duration, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
            held.push('opacity');
        }
        // The rows have just been built, as in EaseList.start().
        holdTransitions(this, held);
    }
});

// The list of the minimap with its two marks under it, and over it the icons
// that are on their way to a new place.
const MarkedList = GObject.registerClass(
class KelpMarkedList extends St.Viewport {
    _init(list) {
        super._init({layout_manager: new Clutter.BinLayout(), x_expand: true});
        this.rowMark = new Mark('kelp-ws-mark');
        this.cellMark = new Mark('kelp-win-mark');
        // [rows, icons] the workspaces and the windows are past an end by,
        // see vfunc_allocate and Sidebar._syncBetween.
        this.stretch = [0, 0];
        this.add_child(this.rowMark);
        this.add_child(this.cellMark);
        this.add_child(list);
    }

    /**
     * Where an icon of the list is drawn now, [x, y, width, height] in this
     * actor: the place of its picture while it is on its way. null for one
     * that has not been laid out.
     */
    drawnAt(cell) {
        const flyer = this.get_children().find(a => a instanceof Flyer && a.cell === cell);
        if (flyer)
            return flyer.box;
        return cell.has_allocation() ? this._place(cell) : null;
    }

    /**
     * Draw cell, an icon that has just been built, from `from` to its
     * place. opacity: of the picture at `from`, and at the place.
     */
    fly(cell, from, [before, after], duration = ROW_MS) {
        if (!St.Settings.get().enable_animations)
            return;
        const flyer = new Flyer(cell, from, before);
        this.add_child(flyer);
        flyer.start(after, duration);
    }

    /** The share of its flight a picture of cell has still to go, 0 if none. */
    leftOf(cell) {
        const flyer = this.get_children().find(a => a instanceof Flyer && a.cell === cell);
        return flyer ? 1 - flyer.progress : 0;
    }

    /** The icons are built again: the pictures on their way are gone with them. */
    land() {
        for (const actor of this.get_children()) {
            if (actor instanceof Flyer)
                actor.destroy();
        }
    }

    /** [x, y, width, height] of an actor of the list, in this actor. */
    _place(actor) {
        const [width, height] = actor.get_allocation_box().get_size();
        let x = 0;
        let y = 0;
        for (let a = actor; a !== this; a = a.get_parent()) {
            if (!a)
                return null;
            const box = a.get_allocation_box();
            x += box.x1;
            y += box.y1;
        }
        return [x, y, width, height];
    }

    vfunc_allocate(box) {
        super.vfunc_allocate(box);
        for (const mark of [this.rowMark, this.cellMark]) {
            const to = mark.target ? this._place(mark.target) : null;
            // With no target it fades out where it is.
            let at = mark.box ?? [0, 0, 0, 0];
            // Held by a swipe, see Mark.hold(): an end with a weight of 0
            // has no place for it.
            const [pa, pb, share, weights] = mark.pair ?? [];
            const a = pa && weights?.[0] !== 0 ? this._place(pa) : null;
            const b = pb && weights?.[1] !== 0 ? this._place(pb) : null;
            if (a && b) {
                at = a.map((v, i) => v + (b[i] - v) * share);
            } else if (weights && (a || b)) {
                at = a ?? b;
            } else if (to) {
                const t = mark.progress;
                at = mark.from && t < 1 ? mark.from.map((v, i) => v + (to[i] - v) * t) : to;
            }
            // Past an end, by a rubber band: the row fill goes on past its
            // row the way the swipe goes, against the workspaces, and the
            // window fill past its icon against the windows of the strip.
            // MARK_STRETCH times as far as they move, in rows and in
            // icons, at most MARK_STRETCH_MAX of them. At their own share a
            // key's bounce moved the row fill 2 px.
            const stretch = n => Math.max(-MARK_STRETCH_MAX, Math.min(MARK_STRETCH_MAX, -n * MARK_STRETCH));
            if (mark === this.rowMark)
                at = [at[0], at[1] + stretch(this.stretch[0]) * (at[3] || 0), at[2], at[3]];
            else
                at = [at[0] + stretch(this.stretch[1]) * (at[2] || 0), at[1], at[2], at[3]];
            mark.box = at;
            mark.allocate(new Clutter.ActorBox({
                x1: at[0], y1: at[1], x2: at[0] + at[2], y2: at[1] + at[3],
            }));
        }
        for (const flyer of this.get_children()) {
            if (!(flyer instanceof Flyer))
                continue;
            const to = flyer.cell ? this._place(flyer.cell) : null;
            const t = flyer.progress;
            const at = to ? flyer.from.map((v, i) => v + (to[i] - v) * t) : flyer.box;
            flyer.box = at;
            flyer.allocate(new Clutter.ActorBox({
                x1: at[0], y1: at[1], x2: at[0] + at[2], y2: at[1] + at[3],
            }));
        }
    }
});

// A bar with a fill over the left `fraction` of its width: how far a track
// has played, and the meters of the system card. The fill is placed when
// the bar is laid out.
//
// The fill is not given a width, the bar's width times the fraction, each
// time a value is read. An actor that waits for a layout reports its
// natural width, and for such a bar that is the width of the fill. The
// cards are hidden over a fullscreen window and are not laid out there, so
// with each reading the fill would become its own width times the fraction,
// down to nothing. When the cards come back the bar would be empty until
// the next reading, and then jump to its value.
const FillBar = GObject.registerClass(
class KelpFillBar extends St.Widget {
    /** knobClass: a knob at the end of the fill, kept inside the bar's ends. */
    _init(fillClass, props, knobClass = null) {
        super._init(props);
        this._fraction = 0;
        this._fill = new St.Widget({style_class: fillClass});
        this.add_child(this._fill);
        this._knob = knobClass ? new St.Widget({style_class: knobClass}) : null;
        if (this._knob)
            this.add_child(this._knob);
    }

    get fill() {
        return this._fill;
    }

    get fraction() {
        return this._fraction;
    }

    set fraction(value) {
        if (value === this._fraction)
            return;
        this._fraction = value;
        this.queue_relayout();
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const content = this.get_theme_node().get_content_box(box);
        const fill = new Clutter.ActorBox();
        fill.set_origin(content.x1, content.y1);
        fill.set_size(
            Math.round((content.x2 - content.x1) * this._fraction),
            content.y2 - content.y1);
        this._fill.allocate(fill);
        if (!this._knob)
            return;
        const [, knobW] = this._knob.get_preferred_width(-1);
        const [, knobH] = this._knob.get_preferred_height(knobW);
        const width = content.x2 - content.x1;
        const middle = content.x1 + Math.max(knobW / 2, Math.min(width - knobW / 2, width * this._fraction));
        const knob = new Clutter.ActorBox();
        knob.set_origin(Math.round(middle - knobW / 2),
            Math.round((content.y1 + content.y2 - knobH) / 2));
        knob.set_size(knobW, knobH);
        this._knob.allocate(knob);
    }
});

// Children of one size, side by side, on as many lines as the width needs.
// Clutter.FlowLayout does this too, but in a row of the minimap it gave every
// child a height of 0.
//
// `ahead` returns the px the container is still going to grow by. While the
// sidebar widens from its collapsed width, the lines are those of the final
// width, and the children that do not fit yet are past the right edge. With
// the lines of the current width every icon would have a line of its own at
// first, and the card would be several times its final height for the first
// frames.
const WrapLayout = GObject.registerClass(
class KelpWrapLayout extends Clutter.LayoutManager {
    _init(spacing, ahead = null) {
        super._init();
        this._spacing = spacing;
        this._ahead = ahead;
    }

    /** Width and height of the largest child, and the number of children. */
    _measure(container) {
        let width = 0, height = 0, count = 0;
        for (const child of container.get_children()) {
            if (!child.visible)
                continue;
            count++;
            width = Math.max(width, child.get_preferred_width(-1)[1]);
            height = Math.max(height, child.get_preferred_height(-1)[1]);
        }
        return [width, height, count];
    }

    _perLine(forWidth, width, count) {
        if (forWidth < 0)
            return Math.max(1, count);
        // The container's width is whole pixels and the sidebar's is not,
        // so the sum is within a fraction of a pixel of the final width.
        // Four icons fill a line of the expanded card exactly (126 px), and
        // at 125.9 px the fourth went to a line of its own and back, from
        // frame to frame.
        const ahead = this._ahead?.() ?? 0;
        if (ahead > 0)
            forWidth = Math.round(forWidth + ahead);
        return Math.max(1, Math.floor((forWidth + this._spacing) / (width + this._spacing)));
    }

    vfunc_get_preferred_width(container, _forHeight) {
        const [width, , count] = this._measure(container);
        return [width, count * width + Math.max(0, count - 1) * this._spacing];
    }

    vfunc_get_preferred_height(container, forWidth) {
        const [width, height, count] = this._measure(container);
        if (count === 0)
            return [0, 0];
        const lines = Math.ceil(count / this._perLine(forWidth, width, count));
        const total = lines * height + (lines - 1) * this._spacing;
        return [total, total];
    }

    vfunc_allocate(container, box) {
        const [width, height, count] = this._measure(container);
        const perLine = this._perLine(box.get_width(), width, count);
        let i = 0;
        for (const child of container.get_children()) {
            if (!child.visible)
                continue;
            const x = box.x1 + (i % perLine) * (width + this._spacing);
            const y = box.y1 + Math.floor(i / perLine) * (height + this._spacing);
            child.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height}));
            i++;
        }
    }
});

function iconButton(iconName, styleClass, onClick) {
    const button = new St.Button({
        style_class: `kelp-icon-button ${styleClass}`,
        child: new St.Icon({icon_name: iconName, style_class: 'kelp-icon'}),
        can_focus: true,
        x_expand: true,
    });
    button.connect('clicked', onClick);
    return button;
}

/**
 * Turn a button on or off. A button turned off under the pointer, held or
 * with the key focus keeps that state's fill; it is cleared here, so the
 * button shows no fill while it is off nor when it is turned on again.
 */
function setEnabled(button, on) {
    if (button.reactive === on)
        return;
    if (!on) {
        if (button.pressed)
            button.fake_release();
        button.hover = false;
        if (button.has_key_focus())
            global.stage.set_key_focus(null);
    }
    button.reactive = on;
    button.can_focus = on;
    if (on)
        button.sync_hover();
}

// ---------------------------------------------------------------- clock

class ClockCard {
    constructor(sidebar) {
        this._sidebar = sidebar;
        this._time = new St.Label({style_class: 'kelp-clock-time', y_align: Clutter.ActorAlign.END});
        this._ampm = new St.Label({style_class: 'kelp-clock-ampm', y_align: Clutter.ActorAlign.END});
        this._date = label('', 'kelp-clock-date');
        this._short = new St.Label({
            style_class: 'kelp-clock-short', x_align: Clutter.ActorAlign.CENTER, visible: false,
        });
        this._timeRow = new St.BoxLayout({style_class: 'kelp-clock-row'});
        this._timeRow.add_child(this._time);
        this._timeRow.add_child(this._ampm);
        // The current week, one cell per day, today highlighted.
        this._week = new St.BoxLayout({style_class: 'kelp-week', x_expand: true});
        this._weekKey = '';
        // The collapsed style goes at once when the sidebar expands, and
        // the card widens over COLLAPSE_MS. For its first four frames the
        // card is narrower than the time at its large size (68 px), and a
        // label that shortens its text would show an ellipsis there, which
        // is seen as a flash. So the text is not shortened. It is cut off
        // at the edge of the card, and shows as the card widens. The date
        // does not wrap either: it would break as "Saturd-" on the first
        // frame.
        for (const text of [this._time, this._ampm, this._date])
            text.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._date.clutter_text.line_wrap = false;
        // The markup of the collapsed time, see _update(). It is set again
        // once the label has given its text the font of a new style.
        // Without that the text is laid out without the line height of the
        // markup after every style change, until the next minute sets the
        // markup again: the collapsed card is 92 px high for that time and
        // 81 px after it, and every card under it moves up by 11 px with
        // the minute.
        this._stacked = null;
        this._time.connect_after('style-changed', () => {
            if (this._collapsed && this._stacked)
                this._time.clutter_text.set_markup(this._stacked);
        });
        const box = new St.BoxLayout({
            orientation: VERTICAL, x_expand: true, clip_to_allocation: true,
        });
        box.add_child(this._timeRow);
        box.add_child(this._short);
        box.add_child(this._date);
        box.add_child(this._week);

        const surface = new St.Button({
            style_class: 'kelp-card kelp-clock',
            child: box,
            can_focus: true,
        });
        surface.connect('clicked', () => sidebar.toggleToday(this.actor));
        this.actor = sidebar.backdrop.wrap(surface, '', {x_expand: true});

        this._settings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._settings.connectObject('changed::clock-format', () => this._update(), this);
        this._clock = new GnomeDesktop.WallClock();
        this._clock.connectObject('notify::clock', () => this._update(), this);
        this._update();
    }

    setCollapsed(collapsed) {
        this._collapsed = collapsed;
        this._date.visible = !collapsed;
        this._week.visible = !collapsed;
        this._short.visible = collapsed;
        this._timeRow.x_align = collapsed ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.START;
        this._update();
    }

    /** Rebuild the week strip when the day changes. */
    _updateWeek(now) {
        const key = now.format('%F');
        if (key === this._weekKey)
            return;
        this._weekKey = key;
        this._week.destroy_all_children();
        // get_day_of_week() is 1 (Monday) to 7; the week start is 0 (Sunday) to 6.
        const offset = (now.get_day_of_week() % 7 - Shell.util_get_week_start() + 7) % 7;
        for (let i = 0; i < 7; i++) {
            const day = now.add_days(i - offset);
            const cell = new St.BoxLayout({
                orientation: VERTICAL,
                style_class: 'kelp-week-day',
                x_expand: true,
            });
            if (i === offset)
                cell.add_style_class_name('today');
            cell.add_child(new St.Label({
                text: day.format('%a').slice(0, 1).toUpperCase(),
                style_class: 'kelp-week-letter',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            cell.add_child(new St.Label({
                text: day.format('%-e'),
                style_class: 'kelp-week-number',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            // Not shortened while the card widens, see the constructor.
            for (const text of cell.get_children())
                text.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            this._week.add_child(cell);
        }
    }

    _update() {
        const now = GLib.DateTime.new_now_local();
        const h24 = this._settings.get_string('clock-format') === '24h';
        const hour = h24 ? now.format('%H') : now.format('%l').trim();
        const minute = now.format('%M');
        if (this._collapsed) {
            // Hours over minutes, and the weekday and day under them. The
            // hour has two digits here ("01"), so the two lines are the
            // same width. The line height comes from markup, because St
            // replaces the attributes of the text on every style change.
            const stacked = h24 ? hour : now.format('%I');
            this._stacked = `<span line_height="0.8">${stacked}\n${minute}</span>`;
            this._time.clutter_text.set_markup(this._stacked);
            this._ampm.visible = false;
            this._short.text = now.format('%a %-e').toUpperCase();
        } else {
            this._time.text = `${hour}:${minute}`;
            this._ampm.text = h24 ? '' : now.format('%p');
            this._ampm.visible = !h24;
        }
        this._date.text = now.format('%A, %b %-e');
        this._updateWeek(now);
    }

    destroy() {
        this._settings.disconnectObject(this);
        this._clock.disconnectObject(this);
        this._clock = null;
    }
}

// ---------------------------------------------------------------- preview

/** Put a floating card next to the sidebar, see besidePlace() in lib/apart.js. */
function placeBeside(sidebar, actor, anchor) {
    const [, natW] = actor.get_preferred_width(-1);
    const [, natH] = actor.get_preferred_height(natW);
    const {x, y} = besidePlace(sidebar, natW, natH, anchorRect(anchor));
    actor.set_position(x, y);
    setLayer(actor, 'beside-sidebar');
}

/** Show a card placed with placeBeside(): it comes out of the sidebar (lib/motion.js). */
function showBeside(actor) {
    comeOut(actor);
}

/**
 * Hide a card placed with placeBeside(): it slides into the cards of the
 * sidebar, under them, fading as it goes, and is gone when its left edge
 * is at theirs: no part of it passes them.
 */
function hideBeside(actor, onHidden = null, sidebar = null) {
    if (!actor.visible || isLeaving(actor))
        return;
    const edge = sidebar?.actor?.visible ? sidebar.leftEdge : null;
    const [x] = actor.get_transformed_position();
    const distance = edge === null ? 0 : x - edge;
    if (distance <= 0) {
        goIn(actor, {
            onStopped: finished => {
                if (!finished)
                    return;
                actor.hide();
                actor.translation_x = 0;
                onHidden?.();
            },
        });
        return;
    }
    goUnder(actor, distance, {
        onStopped: finished => {
            if (!finished)
                return;
            actor.hide();
            actor.translation_x = 0;
            onHidden?.();
        },
    });
}

// The largest size of the thumbnail, px.
const PREVIEW_WIDTH = 400;
const PREVIEW_HEIGHT = 270;

/** A live thumbnail of a window, shown next to the minimap icon under the pointer. */
class Preview {
    constructor(sidebar) {
        this._sidebar = sidebar;
        this._thumb = new St.Widget({style_class: 'kelp-preview-thumb', clip_to_allocation: true});
        this._title = label('', 'kelp-preview-title');
        const surface = new St.BoxLayout({
            style_class: 'kelp-card kelp-preview',
            orientation: VERTICAL,
        });
        surface.add_child(this._thumb);
        surface.add_child(this._title);
        this.actor = sidebar.backdrop.wrap(surface, 'kelp-shadow-float', {
            reactive: false,
            visible: false,
            opacity: 0,
        });
        Main.layoutManager.addTopChrome(this.actor);
    }

    show(win, anchor) {
        // The surface and not the window actor: a tiled window's actor is
        // clipped to the view, and a column out of view is clipped to nothing.
        const source = win.get_compositor_private()?.get_first_child();
        if (!source)
            return;
        const s = scaleFactor();
        const frame = contentRect(this._sidebar.config, win);
        const buffer = win.get_buffer_rect();
        const k = Math.min(PREVIEW_WIDTH * s / frame.width, PREVIEW_HEIGHT * s / frame.height, 1);
        this._clear();
        this._thumb.set_size(Math.round(frame.width * k), Math.round(frame.height * k));
        this._thumb.add_child(new Thumbnail({
            source,
            x: Math.round((buffer.x - frame.x) * k),
            y: Math.round((buffer.y - frame.y) * k),
            width: Math.round(buffer.width * k),
            height: Math.round(buffer.height * k),
        }));
        this._title.text = win.get_title() ?? '';
        this._title.set_width(Math.round(frame.width * k));

        placeBeside(this._sidebar, this.actor, anchor);
        showBeside(this.actor);
    }

    hide() {
        hideBeside(this.actor, () => this._clear(), this._sidebar);
    }

    _clear() {
        this._thumb.destroy_all_children();
    }

    destroy() {
        this._clear();
        Main.layoutManager.removeChrome(this.actor);
        this.actor.destroy();
    }
}

// ---------------------------------------------------------------- minimap

// Opacity of the icons of a workspace that is not the active one, 0 to 255.
const REST_OPACITY = 150;
// Size of the icon that follows the pointer in a drag, px.
const DRAG_ICON = 36;
// The number of the active workspace lies this many px lower than the number
// of another row: in the middle of a line of icons of 30 px, not 24 (15 px
// high, so 4 from 4.5 and 8 from 7.5). It is a translation, and the margin
// in the stylesheet is the one of a row at rest for both. With a margin of
// 8 px the number is 25 px high with its padding, 1 px more than the icons
// of a row at rest: the row a swipe leaves was 29 px high at its end and
// 28 px when it was built again, and the cards under the workspace card
// moved by that pixel after every swipe.
const NUMBER_DROP = 4;
// The colour of the number of a row at rest is the colour of the active
// one at this opacity, that of $text-tertiary (.kelp-ws-number).
// At 0.36 the number of the row a swipe goes to was 13 levels of 255 darker
// in the first frame of the swipe than at rest.
const NUMBER_REST = 0.42;
// The icons of a workspace grow in when it becomes the active one.
const ARRIVE_MS = 200;
const ARRIVE_STAGGER_MS = 25;
const ARRIVE_SCALE = 0.6;

// Units of a smooth scroll over a card that make one step: the next
// workspace, the next player. A touchpad gives about 0.4 a frame, 1 to 6
// for a swipe.
const CARD_SCROLL = 1.5;
// ms with no scroll after a step before a scroll counts again, see
// ScrollSteps.
const CARD_SCROLL_QUIET_MS = 300;

/**
 * The steps of a scroll over a card that goes through things one at a
 * time: the workspaces, the players. A notch of a mouse wheel is a step,
 * and so is one swipe of a touchpad: after a step the swipe moves nothing
 * more until the fingers lift, or no scroll has come for
 * CARD_SCROLL_QUIET_MS. The smooth scroll of a wheel, and the steps
 * of a touchpad, count for nothing.
 */
class ScrollSteps {
    constructor() {
        this._sum = 0;
        this._at = 0;      // µs of the last smooth scroll
        this._held = false;
    }

    /** 1 or -1 for a step, 0 for none yet, null for a scroll that is not up or down. */
    step(event) {
        // Mutter sends each scroll twice: as steps and as a smooth scroll.
        // A wheel counts by its steps, a touchpad by its smooth scroll:
        // the steps Mutter made from a swipe went to the next player now
        // and then, past the hold below.
        const source = event.get_scroll_source();
        const finger = source === Clutter.ScrollSource.FINGER ||
            source === Clutter.ScrollSource.CONTINUOUS;
        const wheel = source === Clutter.ScrollSource.WHEEL;
        switch (event.get_scroll_direction()) {
        case Clutter.ScrollDirection.DOWN:
            return finger ? 0 : 1;
        case Clutter.ScrollDirection.UP:
            return finger ? 0 : -1;
        case Clutter.ScrollDirection.SMOOTH: {
            if (wheel)
                return 0;
            // The fingers lifted: the next swipe starts its own count.
            if (event.get_scroll_finish_flags() !== Clutter.ScrollFinishFlags.NONE) {
                this._sum = 0;
                this._held = false;
                this._at = 0;
                return 0;
            }
            const now = GLib.get_monotonic_time();
            const quiet = now - this._at >= CARD_SCROLL_QUIET_MS * 1000;
            this._at = now;
            if (this._held && !quiet)
                return 0;
            this._held = false;
            if (quiet)
                this._sum = 0;
            // Up and down only: the sideways part of a swipe moves nothing,
            // and a slanting one counts only when it is twice as much up or
            // down as sideways.
            const [dx, dy] = event.get_scroll_delta();
            if (Math.abs(dy) > 2 * Math.abs(dx))
                this._sum += dy;
            if (Math.abs(this._sum) < CARD_SCROLL)
                return 0;
            const step = Math.sign(this._sum);
            this._sum = 0;
            this._held = true;
            return step;
        }
        default:
            return null;
        }
    }
}

/**
 * Give the widgets inside actor :first-child and :last-child as St gives
 * them, to the first and the last shown child of each widget. St does it in
 * an idle after the widgets are on the stage, a level at a time, and each
 * level styled everything under it again: a row of the minimap was styled
 * three to four times when it was built, with styles St had never computed
 * before on the first switch of workspace (8 ms). St keeps the classes it
 * finds already there.
 */
function markEdges(actor) {
    const children = actor.get_children();
    if (actor instanceof St.Widget) {
        const shown = children.filter(child => child.visible);
        if (shown[0] instanceof St.Widget)
            shown[0].add_style_pseudo_class('first-child');
        if (shown.at(-1) instanceof St.Widget)
            shown.at(-1).add_style_pseudo_class('last-child');
    }
    for (const child of children)
        markEdges(child);
}

class Minimap {
    constructor(sidebar) {
        this._sidebar = sidebar;
        this._tiling = sidebar.tiling;
        this._tracker = Shell.WindowTracker.get_default();
        this._signature = '';
        this._scrollSteps = new ScrollSteps();
        this._iconGeometry = new Set();   // windows given a rectangle to minimize to

        this._rows = new EaseList({
            orientation: VERTICAL,
            style_class: 'kelp-ws-list',
            x_expand: true,
        });
        this._marked = new MarkedList(this._rows);
        // A workspace row dragged to another place, see _makeMovable(). The
        // rows take only dragged windows and pass a row on to here.
        this._rows._delegate = {
            handleDragOver: (source, _actor, _x, y) => {
                if (!source?.workspaceRow)
                    return DND.DragMotionResult.CONTINUE;
                this._moveOver(source.workspaceRow, y);
                return DND.DragMotionResult.MOVE_DROP;
            },
            acceptDrop: source => {
                if (!source?.workspaceRow)
                    return false;
                this._moveDrop(source.workspaceRow);
                return true;
            },
        };
        this._scroll = new St.ScrollView({
            style_class: 'kelp-ws-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.EXTERNAL,
            child: this._marked,
            x_expand: true,
        });
        const surface = new St.BoxLayout({
            style_class: 'kelp-card kelp-minimap',
            orientation: VERTICAL,
            reactive: true,
        });
        // The list and, over its top and bottom edge, a chevron while there
        // is more of it that way: a full list scrolls, which nothing showed.
        // y_expand is false on purpose: unset, it follows the expanding
        // chevrons and the card takes all the height of the sidebar.
        const view = new St.Widget({
            layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: false,
        });
        view.add_child(this._scroll);
        this._more = [-1, 1].map(dir => {
            const more = new St.Button({
                style_class: 'kelp-ws-more',
                child: new St.Icon({
                    icon_name: dir < 0 ? 'pan-up-symbolic' : 'pan-down-symbolic',
                    style_class: 'kelp-ws-more-icon',
                }),
                x_align: Clutter.ActorAlign.CENTER,
                y_align: dir < 0 ? Clutter.ActorAlign.START : Clutter.ActorAlign.END,
                x_expand: true,
                y_expand: true,
                opacity: 0,
                visible: false,
            });
            more.connect('clicked', () => {
                const adj = this._scroll.vadjustment;
                adj.ease(adj.value + dir * adj.page_size * 0.8, {
                    duration: ROW_MS, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            });
            view.add_child(more);
            return more;
        });
        const adj = this._scroll.vadjustment;
        adj.connectObject('notify::value', () => this._syncMore(),
            'changed', () => this._syncMore(), this);
        surface.add_child(view);
        // On the scroll view too: it takes a scroll over the rows for
        // itself, and the surface did not get it.
        surface.connect('scroll-event', (_a, event) => this._onScroll(event));
        this._scroll.connect('scroll-event', (_a, event) => this._onScroll(event));
        this.actor = sidebar.backdrop.wrap(surface, '', {x_expand: true});

        // A card for every monitor but the primary, under this one, with
        // the icons of the windows on that monitor. Workspaces are on the
        // primary monitor only, so such a card has one row and no numbers.
        this.monitors = new St.BoxLayout({
            orientation: VERTICAL,
            x_expand: true,
            visible: false,
        });
        this._monitorCards = new Map();   // monitor index -> {actor, surface, row}
        this.monitorSlot = null;          // the CardSlot of this.monitors, set by the sidebar
        this._seen = new Map();           // window id -> where its icon was last drawn, see _rebuild
        this._across = new Set();         // stops for the flights of _flyAcross
        this._prepared = null;            // rows built ahead, see prepareCollapsed
        this._warm = null;                // rows built hidden, see warmSwitch

        this._preview = new Preview(sidebar);
        this._menu = new WindowMenu(sidebar, this);
        // Delete is taken from the windows only while the pointer is on an
        // icon: {win, cell, action} of that icon.
        this._deleteKey = null;
        global.display.connectObject('accelerator-activated', (_d, action) => {
            const held = this._deleteKey;
            if (held && action === held.action)
                this._menu.openFor(held.win, held.cell, true);
        }, this);
        this._tiling.onChanged(() => this.queueRebuild());
        // A window that is recorded or shared has a fill behind its icon.
        sidebar.privacy?.onChanged(() => this.queueRebuild());
        this._settleId = 0;
        this._tiling.onBetween(() => this._syncBetween());
        Main.layoutManager.connectObject('monitors-changed', () => this.queueRebuild(), this);
        this._rebuild();
    }

    /**
     * Build the rows of the form collapsed now, off the stage, for
     * setCollapsed(collapsed) to put in if the windows, the focus and the
     * scale are the same by then. The sidebar does it while the windows make
     * room for the wide cards: in the frame in which the cards widen, the
     * minimap built its rows in 2.5 to 4 ms of a frame that takes 16 ms
     * (2880x1920, 120 Hz).
     */
    prepareCollapsed(collapsed) {
        this._dropPrepared();
        if (collapsed === this._collapsed || this._destroyed)
            return;
        const state = this._state();
        const was = this._collapsed;
        this._collapsed = collapsed;
        try {
            const rows = state.model.map((wins, index) =>
                this._buildRow(index, wins, index === state.active, state.focus));
            this._prepared = {
                collapsed, rows, signature: state.signature, focusId: state.focusId, scale: scaleFactor(),
            };
        } finally {
            this._collapsed = was;
        }
    }

    /**
     * Have St compute the styles of the two rows a switch to another
     * workspace builds again, the one it leaves and the one it shows: the
     * first switch after a login spent 8 ms in matching their selectors,
     * and its third frame came 15 to 16 ms after the second (2880x1920,
     * 120 Hz). St keeps a style for a parent's style, a class and a pseudo
     * class, so the rows are built hidden in the list itself, as the first,
     * a middle and the last of it, styled, and thrown away. See
     * lib/warm.js.
     */
    warmSwitch() {
        this._dropWarm();
        if (this._destroyed || !this._rows.get_stage())
            return;
        const state = this._state();
        if (state.model.length < 2)
            return;
        const other = state.active > 0 ? state.active - 1 : state.active + 1;
        const rows = [];
        for (const edge of [null, 'first-child', 'last-child']) {
            for (const [index, active] of [[other, true], [state.active, false]]) {
                const row = this._buildRow(index, state.model[index], active, state.focus);
                row.visible = false;
                if (edge)
                    row.add_style_pseudo_class(edge);
                this._rows.add_child(row);
                rows.push(row);
            }
        }
        // Each widget for itself: St styles the children of a hidden widget
        // when they are shown. With the styles, an St.Icon loads its
        // picture at the size of its row.
        const styles = actor => {
            if (actor instanceof St.Widget)
                actor.ensure_style();
            for (const child of actor.get_children())
                styles(child);
        };
        rows.forEach(styles);
        // St checks the first and the last child in an idle, which finds
        // them marked already (markEdges).
        const id = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this._warm = null;
            for (const row of rows)
                discard(row);
            return GLib.SOURCE_REMOVE;
        });
        this._warm = {rows, id};
    }

    _dropWarm() {
        if (!this._warm)
            return;
        GLib.source_remove(this._warm.id);
        for (const row of this._warm.rows)
            discard(row);
        this._warm = null;
    }

    /** The prepared rows, if they are those of state in the form there is now. */
    _takePrepared(state) {
        const prepared = this._prepared;
        this._prepared = null;
        if (prepared && prepared.collapsed === this._collapsed && prepared.signature === state.signature &&
            prepared.focusId === state.focusId && prepared.scale === scaleFactor())
            return prepared.rows;
        for (const row of prepared?.rows ?? [])
            discard(row);
        return null;
    }

    _dropPrepared() {
        for (const row of this._prepared?.rows ?? [])
            row.destroy();
        this._prepared = null;
    }

    setCollapsed(collapsed) {
        this._collapsed = collapsed;
        this._signature = '';
        // The rows change their form and the card its width: the heights
        // of the rows before say nothing about the new ones.
        this._plain = true;
        this._rebuild();
    }

    /** Build the rows now, with no animation from the rows before. */
    rebuildNow() {
        if (this._idleId)
            GLib.source_remove(this._idleId);
        this._idleId = 0;
        this._plain = true;
        this._rebuild();
    }

    queueRebuild() {
        // The tiling still reports changes while the shell ends, after the
        // sidebar is gone. Rows built again then are logged as "has been
        // already disposed".
        if (this._idleId || this._destroyed)
            return;
        this._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idleId = 0;
            if (this._dragging)
                this._pending = true;
            else
                this._rebuild();
            return GLib.SOURCE_REMOVE;
        });
    }

    /** A scroll over the card goes to the workspace above or below, one per step (ScrollSteps). */
    _onScroll(event) {
        const step = this._scrollSteps.step(event);
        if (step === null)
            return Clutter.EVENT_PROPAGATE;
        if (step)
            this._tiling.switchWorkspace(step);
        return Clutter.EVENT_STOP;
    }

    /**
     * What the rows show now: the workspaces, their windows, the focus and
     * the cards of the other monitors, with a signature of all of it that
     * tells whether the rows have to be built again.
     */
    _state() {
        const wm = global.workspace_manager;
        const n = wm.get_n_workspaces();
        const active = wm.get_active_workspace_index();
        const focus = global.display.focus_window;
        // The windows of each workspace, and the workspace: a row stands
        // for a workspace, whatever its number is.
        const model = [];
        const spaces = [];
        for (let i = 0; i < n; i++) {
            spaces.push(wm.get_workspace_by_index(i));
            model.push(this._tiling.windowsOf(spaces[i]));
        }
        // With dynamic workspaces the shell keeps one empty workspace after
        // the last one in use. For a moment it has two: a new window (a file
        // chooser, for example) counts on the empty one until it is placed,
        // so the shell adds another and removes it again. Only one empty
        // row is shown after the last workspace with a window, and every
        // row up to the active workspace.
        if (Meta.prefs_get_dynamic_workspaces()) {
            let last = model.length - 1;
            while (last > 0 && model[last].length === 0)
                last--;
            model.length = Math.min(model.length, Math.max(last + 2, active + 1));
            spaces.length = model.length;
        }
        const activeSpace = spaces[active] ?? null;

        const primary = global.display.get_primary_monitor();
        const others = [];
        for (let m = 0; m < global.display.get_n_monitors(); m++) {
            if (m !== primary)
                others.push({monitor: m, wins: this._tiling.windowsOn(m)});
        }

        const attention = w => w.urgent || w.demands_attention;
        const cast = w => this._sidebar.privacy?.castOf(w) ?? null;
        // The icon of a minimized window is dimmed: a window minimized or
        // brought back in its place (Super+Shift+W) builds the rows again.
        const ids = wins => wins.map(w => [w.get_id(), attention(w), cast(w), w.minimized]);
        // With the workspaces themselves: after a window has gone to the
        // next workspace and the one it left is removed, the rows show the
        // same icons under the same numbers, and stand for other
        // workspaces.
        const signature = JSON.stringify([
            model.map(ids), active,
            others.map(o => [o.monitor, ids(o.wins)]),
            spaces.map(space => this._tiling.workspaceId(space)),
        ]);
        const focusId = focus?.get_id() ?? 0;
        return {n, active, focus, focusId, model, spaces, activeSpace, others, ids, signature};
    }

    /**
     * What a row that is kept from one rebuild to the next (_rebuild) has to
     * be the same in, or null for a row that is built again every time.
     */
    _rowKey({n, active, focus, model, ids}, index) {
        // The empty workspace at the end of dynamic workspaces.
        const spare = Meta.prefs_get_dynamic_workspaces() &&
            index === n - 1 && model[index].length === 0;
        return index === active || model[index].includes(focus) ? null
            : JSON.stringify([this._collapsed, index, spare, ids(model[index])]);
    }

    _rebuild() {
        this._dropWarm();
        const state = this._state();
        const {active, focus, focusId, model, spaces, activeSpace, others, signature} = state;
        if (signature === this._signature) {
            // Only the focus has moved: the icons are the same, and only
            // their fill and the title lines change, in place.
            if (focusId !== this._focusId)
                this._refocus(focus, activeSpace);
            return;
        }
        this._signature = signature;
        this._focusId = focusId;

        // The title lines as they are now, before the rows are built again.
        const titleOf = row => row?._line
            ? {space: row._space, opacity: row._line.opacity, text: row._caption.text} : null;
        const before = titleOf(this._rows.rows.find(r => r._line));
        const beforeOn = new Map();
        for (const [monitor, card] of this._monitorCards)
            beforeOn.set(monitor, titleOf(card.row));

        const old = this._rows.rows;
        const ease = !this._plain && old.length > 0 && this._rows.mapped &&
            St.Settings.get().enable_animations;
        // The empty row at the end stays where it is. With two empty
        // workspaces at the end, after the last window of one closed, the
        // shell removes the last one: the row that closes is the one
        // whose window closed, and the row at the end stands for the
        // workspace that is left.
        const end = old[old.length - 1];
        const endSpace = spaces[spaces.length - 1];
        const emptied = old.find(row => row._space === endSpace);
        if (end && emptied && end !== emptied && !spaces.includes(end._space) &&
            !end._slots?.length && model[model.length - 1].length === 0) {
            emptied._space = end._space;
            end._space = end.stackKey = endSpace;
        }
        this._plain = false;
        this._rows.capture();
        // Where the icon of each window is drawn now, and at which place of
        // the row of which workspace it is: id -> {space, at, box, opacity}.
        const places = new Map();
        if (ease) {
            for (const row of old) {
                row._slots?.forEach(({win, cell}, at) => {
                    const box = this._marked.drawnAt(cell);
                    if (!box)
                        return;
                    places.set(win.get_id(), {
                        space: row._space, at, box, opacity: row._cellBox?.opacity ?? 255,
                        left: this._marked.leftOf(cell),
                    });
                });
            }
            // The cards of the other monitors, while they are open: a
            // window of a monitor that goes, as the laptop's screen at a
            // lid close, flies from its card to its workspace's row.
            if (this.monitorSlot?.shown ?? this.monitors.visible) {
                for (const card of this._monitorCards.values()) {
                    card.row?._slots?.forEach(({win, cell}, at) => {
                        const across = cell._across;
                        const box = across?.box() ?? this._outsidePlace(cell);
                        if (box) {
                            places.set(win.get_id(),
                                {space: card, at, box, opacity: 255, cell, left: across?.left() ?? 0});
                        }
                    });
                }
            }
            // Kept for a while: such a window is in no row while it waits
            // for its workspace (Tiling._settleMonitors).
            const now = GLib.get_monotonic_time();
            // Without the icon itself, which is gone with its row.
            for (const [id, was] of places)
                this._seen.set(id, {...was, cell: null, left: 0, time: now});
            for (const [id, was] of this._seen) {
                if (now - was.time > SEEN_MS * 1000)
                    this._seen.delete(id);
                else if (!places.has(id))
                    places.set(id, was);
            }
        }
        // The icons of the row of a workspace that has become the active
        // one grow in (_arrive). Not after a swipe: the icons of that row
        // have grown to their size with the fingers. A workspace that has
        // another number because one before it is gone is the same one.
        const arrives = this._activeSpace !== undefined && this._activeSpace !== activeSpace &&
            !this._collapsed && !this._morphed;

        this._hidePreview();
        this._marked.land();
        for (const stop of [...this._across])
            stop();
        // A row that is not the active one, with the same number, windows
        // and form as before, is kept as it is. Building a row takes 0.3 to
        // 1 ms and destroying one about half that: at a switch between two
        // workspaces, only their two rows change.
        const keyOf = index => this._rowKey(state, index);
        const kept = new Map();
        if (ease) {
            // The row of a workspace that is gone closes where it is,
            // before the row of the workspace that came after it (_next).
            // The icons of windows that are in other rows by now are taken
            // out of it; the icon of a window that closed goes out with it.
            const shown = new Set([...model.flat(), ...others.flatMap(o => o.wins)]);
            old.forEach((row, index) => {
                if (spaces.includes(row._space)) {
                    if (row._key && row._key === keyOf(spaces.indexOf(row._space)) && row._amount === row._built)
                        kept.set(row._space, row);
                    else
                        discard(row);
                    return;
                }
                row._next = old.slice(index + 1).find(r => spaces.includes(r._space))?._space ?? null;
                row._slots?.forEach(({win, cell}) => {
                    if (shown.has(win))
                        cell.opacity = 0;
                });
                row.close();
            });
        } else {
            // A closing row destroys itself at the end of its transition,
            // which ends when it is destroyed.
            for (const row of this._rows.get_children()) {
                if (row.closing)
                    row.destroy();
                else
                    discard(row);
            }
        }
        const closing = this._rows.get_children().filter(row => !kept.has(row._space) || row.closing);
        const prepared = this._takePrepared(state);
        const built = model.map((wins, index) => {
            const same = kept.get(spaces[index]);
            if (same)
                return same;
            const row = prepared?.[index] ?? this._buildRow(index, wins, index === active, focus);
            row._space = row.stackKey = spaces[index];
            row._key = keyOf(index);
            this._rows.add_child(row);
            return row;
        });
        // The rows in their order, each closing row before the row of the
        // workspace that came after its own, or at the end.
        const order = [];
        for (const row of built)
            order.push(...closing.filter(c => c._next === row._space), row);
        order.push(...closing.filter(c => !order.includes(c)));
        order.forEach((row, index) => this._rows.set_child_at_index(row, index));
        this._rows.start(ease);
        // The two fills move to the active workspace and to the icon of the
        // focused window.
        const rows = built;
        const cellOf = id => {
            let cell = null;
            for (const row of rows)
                cell ??= row._slots?.find(slot => slot.win.get_id() === id)?.cell ?? null;
            return cell;
        };
        // An icon whose window is at another place of its row, or in
        // another row, goes there from where it was drawn (Flyer). In the
        // row that grows in, only the icons that came from another row.
        let focusMoved = false;
        const flights = [];
        rows.forEach((row, index) => row._slots?.forEach(({win, cell}, at) => {
            const was = places.get(win.get_id());
            if (!was || (was.space === row._space && was.at === at && !was.left))
                return;
            focusMoved ||= win === focus;
            if (was.space !== row._space || !(arrives && index === active))
                flights.push({win, cell, was, opacity: row._cellBox?.opacity ?? 255});
        }));
        // Two pictures that pass each other are drawn as their windows
        // are: the one of the window that is over the other on the screen
        // is over the other one. A picture is over the ones before it, so
        // they start in the order of the windows from the lowest up.
        const stack = global.display.sort_windows_by_stacking(flights.map(f => f.win));
        flights.sort((a, b) => stack.indexOf(a.win) - stack.indexOf(b.win));
        // Not after a workspace row was dropped in another place: the rows
        // were drawn there already, and the icons were drawn where the
        // rows had been laid out.
        const still = this._stillIcons;
        this._stillIcons = false;
        for (const {cell, was, opacity} of still ? [] : flights) {
            // Out of the card of a monitor that has gone, which closes
            // with the icon it showed taken out of it.
            if (was.cell)
                was.cell.opacity = 0;
            // One cut short by this rebuild goes on for the time it had left.
            this._marked.fly(cell, was.box, [was.opacity, opacity], flightMs(was));
        }
        const focused = focus ? cellOf(focus.get_id()) : null;
        // By its workspace: the row of a workspace that has another
        // number now is the same target, and the fill stays on it as it
        // moves up.
        this._marked.rowMark.moveTo(rows[active] ?? null, activeSpace, ease);
        // With no focused window among the icons, on an empty workspace for
        // one, the fill fades out on the icon it was on.
        const mark = this._marked.cellMark;
        const left = mark.key ?? mark.last;
        mark.moveTo(focused, focus?.get_id(), ease,
            focused || left === null ? null : cellOf(left), focusMoved);
        // A swipe that holds a fill holds it between the new rows.
        this._syncBetween();
        // The title line closes when the focus leaves the windows of the
        // active workspace, and opens when it comes back. It starts from the
        // height the line of the same workspace had, with the title that
        // line showed while it closes.
        this._settleCaption(rows[active] ?? null,
            before && before.space === activeSpace ? before : null, ease);
        this._rebuildMonitors(others, focus, beforeOn, ease);
        // An icon that comes to the card of another monitor from a row, as
        // a window going back to the laptop's screen at a lid open.
        // Only into the cards of monitors there are: the card of one that
        // went stays, closed, until a monitor comes again.
        if (ease && !still && others.length > 0) {
            for (const card of this._monitorCards.values()) {
                card.row?._slots?.forEach(({win, cell}) => {
                    const was = places.get(win.get_id());
                    if (was && (was.space !== card || was.left))
                        this._flyAcross(cell, was.box, flightMs(was));
                });
            }
        }
        if (arrives)
            this._arrive(rows[active] ?? null);
        this._morphed = false;
        this._activeSpace = activeSpace;
    }

    /**
     * The focus has moved to another window and the rows show the same
     * icons: what _rebuild() would change, changed on the rows there are.
     * Building every row and card again takes several milliseconds, more
     * than a frame at 144 Hz, at the start of the move of the windows.
     */
    _refocus(focus, activeSpace) {
        this._focusId = focus?.get_id() ?? 0;
        const rows = this._rows.rows;
        const ease = !this._plain && rows.length > 0 && this._rows.mapped &&
            St.Settings.get().enable_animations;
        this._plain = false;
        this._stillIcons = false;
        this._hidePreview();
        const titleOf = row => row?._line
            ? {space: row._space, opacity: row._line.opacity, text: row._caption.text} : null;
        // The title line keeps the title it showed while it closes.
        const settle = row => {
            const before = titleOf(row);
            row._named = row._slots.refocus(focus) !== null;
            this._settleCaption(row, before, ease);
        };
        this._rows.capture();
        for (const row of rows) {
            if (row._slots?.refocus)
                settle(row);
        }
        for (const card of this._monitorCards.values()) {
            const row = card.row;
            if (!row?._slots?.refocus)
                continue;
            settle(row);
            if (row._named)
                row.add_style_pseudo_class('checked');
            else
                row.remove_style_pseudo_class('checked');
        }
        this._rows.start(ease);
        const cellOf = id => {
            let cell = null;
            for (const row of rows)
                cell ??= row._slots?.find(slot => slot.win.get_id() === id)?.cell ?? null;
            return cell;
        };
        const focused = focus ? cellOf(focus.get_id()) : null;
        const mark = this._marked.cellMark;
        const left = mark.key ?? mark.last;
        mark.moveTo(focused, focus?.get_id(), ease,
            focused || left === null ? null : cellOf(left), false);
        this._syncBetween();
        this._morphed = false;
        this._activeSpace = activeSpace;
    }

    /**
     * A swipe has the workspaces or the windows between two of them, or
     * has ended (Tiling.between). While it lasts, the fill of the active
     * workspace lies between the rows of the two workspaces, and the fill
     * of the focused window between the icons of the two windows.
     *
     * Between two workspaces, the two rows are drawn between their forms
     * by the same share (_morphRow), and the fill of the focused window
     * lies between the icon it is on and the icon of the window that has
     * the focus of the other workspace. A workspace with no window has no
     * such icon: the fill stays on the one it has and fades by the share
     * of the way there.
     *
     * When it ends, the rows are built for the new workspace or focus at
     * once, where that is queued, and the fills go on from where they are
     * to their new places. Left to the idle callback, that came 50 ms
     * after the fingers had lifted (measured), with the windows on their
     * way and the fill at rest. A fill that has no new place goes back to
     * its own from an idle callback: sent on at once in every case, it
     * would start back towards the window the swipe began on before the
     * rows are built, and turn round.
     */
    _syncBetween() {
        if (this._destroyed)
            return;
        const {workspaces, windows} = this._tiling.between;
        const rows = this._rows.rows;
        const cellOf = win => {
            for (const row of rows) {
                const cell = row._slots?.find(slot => slot.win === win)?.cell;
                if (cell)
                    return cell;
            }
            return null;
        };
        let ended = false;
        // With weights it is held with no actor at either end too, until
        // the swipe is over. Let go at the end of the slide, a frame before
        // the workspace changes, it would settle on the window that still
        // has the focus.
        const place = (mark, a, b, share, weights = null) => {
            if (a && b || weights)
                mark.hold(a, b, share, weights);
            else if (mark.release())
                ended = true;
        };
        const stretch = [workspaces?.[3] ?? 0, windows?.[3] ?? 0];
        if (stretch.some((v, i) => v !== this._marked.stretch[i])) {
            this._marked.stretch = stretch;
            this._marked.queue_relayout();
        }
        place(this._marked.rowMark,
            workspaces && rows[workspaces[0]], workspaces && rows[workspaces[1]], workspaces?.[2]);
        // The window a workspace shows as focused: the one that has the
        // focus, in the active workspace, else the one its strip has.
        const active = global.workspace_manager.get_active_workspace_index();
        const focus = global.display.focus_window;
        const focusOf = index => index === active && focus && rows[index]?._slots?.some(slot => slot.win === focus)
            ? focus : this._tiling.focusOf(index);
        let pair = windows;
        let weights = null;
        if (!pair && workspaces) {
            const [a, b, share] = workspaces;
            pair = [focusOf(a), focusOf(b), share];
            // Whether the fill is on the icon when the swipe rests at that
            // workspace. On the active one, if the icon is that of the
            // focused window. On the other, if the focus goes there with the
            // workspace: not while a window that is in no row has it, one on
            // another monitor.
            const shown = !!focus && cellOf(focus) !== null;
            weights = [a, b].map((index, i) => {
                if (!pair[i] || !cellOf(pair[i]))
                    return 0;
                if (index === active)
                    return pair[i] === focus ? 1 : 0;
                return shown || !focus ? 1 : 0;
            });
        }
        place(this._marked.cellMark,
            pair && cellOf(pair[0]), pair && cellOf(pair[1]), pair?.[2], weights);
        if (workspaces && !this._collapsed) {
            const [a, b, share] = workspaces;
            rows.forEach((row, index) => {
                let amount = 0;
                if (index === a)
                    amount = a === b ? 1 : 1 - share;
                else if (index === b)
                    amount = share;
                // Not a row that has its form: at rest and built at rest.
                if (amount !== row._amount)
                    this._morphRow(row, amount, focusOf(index));
            });
            this._morphing = true;
        }
        // The rows that were drawn between two forms are built again in
        // any case: their icons have a picture of another size.
        const morphed = this._morphing && !workspaces;
        if (!ended && !morphed)
            return;
        if (morphed) {
            this._morphing = false;
            this._morphed = true;
            this._signature = '';
        }
        if ((this._idleId || morphed) && !this._dragging) {
            if (this._idleId)
                GLib.source_remove(this._idleId);
            this._idleId = 0;
            this._rebuild();
        }
        // After a rebuild that is queued later: an idle of a lower
        // priority than the one of queueRebuild().
        this._settleId ||= GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this._settleId = 0;
            this._marked.rowMark.settle();
            this._marked.cellMark.settle();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Open or close the title line of a row, as its windows call for. The
     * height follows in the list (EaseList); the line fades from what the
     * line `before` it had (null: the row is new, and so is the line).
     */
    _settleCaption(row, before, ease) {
        const line = row?._line;
        if (!line)
            return;
        const open = row._named;
        const to = open ? 255 : 0;
        line.open = open;
        line.remove_transition('opacity');
        line.opacity = ease && before ? before.opacity : to;
        if (line.opacity === to)
            return;
        // It keeps the title it showed while it closes.
        if (!open)
            row._caption.text = before.text;
        line.ease({opacity: to, duration: ROW_MS, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        holdTransitions(line, ['opacity']);
    }

    /**
     * Some window whose icon was last in the card of another monitor is in
     * no row yet: it waits for its workspace (Tiling._settleMonitors). A
     * rebuild after SEEN_MS closes the card in any case.
     */
    _waiting() {
        const inRows = new Set(this._rows.rows.flatMap(r => r._slots ?? []).map(s => s.win.get_id()));
        const waiting = [...this._seen].some(([id, was]) =>
            !inRows.has(id) && [...this._monitorCards.values()].includes(was.space));
        if (waiting && !this._seenId) {
            this._seenId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SEEN_MS, () => {
                this._seenId = 0;
                this._seen.clear();
                this._signature = null;
                this._rebuild();
                return GLib.SOURCE_REMOVE;
            });
        }
        return waiting;
    }

    /**
     * Draw cell, an icon in the card of another monitor, from `from` (in
     * the list's coordinates) to its place, over the cards: the list cuts
     * what is drawn in it at its edges.
     */
    _flyAcross(cell, from, duration = ROW_MS) {
        if (!St.Settings.get().enable_animations)
            return;
        const [mx, my] = this._marked.get_transformed_position();
        const start = [from[0] + mx, from[1] + my, from[2], from[3]];
        const clone = new Clutter.Clone({source: cell, reactive: false});
        Main.layoutManager.uiGroup.add_child(clone);
        cell.opacity = 0;
        const timeline = new Clutter.Timeline({actor: clone, duration});
        timeline.set_progress_mode(Clutter.AnimationMode.EASE_OUT_CUBIC);
        const step = () => {
            const t = timeline.get_progress();
            const [x, y] = cell.get_transformed_position();
            const [w, h] = cell.get_transformed_size();
            // Not laid out yet in its first frame: it starts where it was.
            const to = [x, y, w, h].some(Number.isNaN) ? start : [x, y, w, h];
            const at = start.map((v, i) => v + (to[i] - v) * t);
            clone.set_position(Math.round(at[0]), Math.round(at[1]));
            clone.set_size(at[2], at[3]);
        };
        step();
        timeline.connect('new-frame', step);
        let gone = false;
        timeline.connect('stopped', () => {
            clone.destroy();
            if (gone)
                return;
            cell.disconnectObject(clone);
            cell._across = null;
            cell.opacity = 255;
        });
        cell.connectObject('destroy', () => {
            gone = true;
            timeline.stop();
        }, clone);
        // Where it is drawn, in the list's coordinates, and the share of
        // the flight it has still to go: for a rebuild that cuts it short.
        cell._across = {
            box: () => {
                const [lx, ly] = this._marked.get_transformed_position();
                return [clone.x - lx, clone.y - ly, clone.width, clone.height];
            },
            left: () => 1 - timeline.get_progress(),
        };
        const stop = () => timeline.stop();
        this._across.add(stop);
        timeline.connect('stopped', () => this._across.delete(stop));
        timeline.start();
    }

    /** [x, y, width, height] of an icon out of the list, in the list's coordinates. */
    _outsidePlace(cell) {
        if (!cell.mapped)
            return null;
        const [cx, cy] = cell.get_transformed_position();
        const [mx, my] = this._marked.get_transformed_position();
        const [width, height] = cell.get_transformed_size();
        return [cx - mx, cy - my, width, height];
    }

    /** One card for each monitor in `others`: [{monitor, wins}]. */
    _rebuildMonitors(others, focus, before, ease) {
        // The last card of another monitor gets shorter in its slot and
        // goes, as at a lid close, with what it showed: it is replaced at
        // the next rebuild with cards in it.
        const slot = this.monitorSlot;
        if (others.length === 0 && slot) {
            // Open until the windows it showed are in rows: their icons
            // fly out of it as it closes (_rebuild).
            if (!this._waiting())
                slot.setShown(false);
            return;
        }
        const live = new Set(others.map(o => o.monitor));
        for (const [monitor, card] of this._monitorCards) {
            if (live.has(monitor))
                continue;
            this._rows.followers.delete(card.list);
            card.actor.destroy();
            this._monitorCards.delete(monitor);
        }
        for (const {monitor, wins} of others) {
            let card = this._monitorCards.get(monitor);
            if (!card) {
                const surface = new St.BoxLayout({
                    style_class: 'kelp-card kelp-minimap kelp-monitor-card',
                    orientation: VERTICAL,
                    reactive: true,
                });
                // On the clock of the workspaces' rows: a focus that goes
                // to another monitor closes a title line in one card and
                // opens one in the other.
                const list = new EaseList({orientation: VERTICAL, x_expand: true});
                surface.add_child(list);
                this._rows.followers.add(list);
                card = {
                    list,
                    actor: this._sidebar.backdrop.wrap(surface, '', {x_expand: true}),
                };
                this._monitorCards.set(monitor, card);
                this.monitors.add_child(card.actor);
            }
            card.list.destroy_all_children();
            const row = this._buildMonitorRow(monitor, wins, focus);
            row.stackKey = monitor;
            card.row = row;
            card.list.add_child(row);
            this._settleCaption(row, before.get(monitor) ?? null, ease);
        }
        if (slot)
            slot.setShown(others.length > 0);
        else
            this.monitors.visible = others.length > 0;
    }

    /**
     * The row of a monitor's card: a mark where a workspace has its number,
     * then the icons of the windows on the monitor, at the size the active
     * workspace has. The title line is that of the focused window, when it
     * is on this monitor. A click on the row makes the monitor the one the
     * keys act on. Icons are dragged to and from it as for a workspace row.
     */
    _buildMonitorRow(monitor, wins, focus) {
        const grid = !this._collapsed;
        const cells = this._cellBox();
        const box = new St.BoxLayout({style_class: 'kelp-ws-box', x_expand: true});
        let caption = null;
        let line = null;
        if (grid) {
            box.add_child(new St.Icon({
                icon_name: 'video-display-symbolic',
                style_class: 'kelp-monitor-mark',
                y_align: Clutter.ActorAlign.START,
            }));
            caption = label('', 'kelp-ws-caption', {x_expand: true});
            line = new TitleLine(caption, true);
            const column = new St.BoxLayout({orientation: VERTICAL, x_expand: true});
            column.add_child(cells);
            column.add_child(line);
            box.add_child(column);
        } else {
            box.add_child(cells);
        }
        const row = new EaseRow({
            style_class: 'kelp-ws',
            child: box,
            x_expand: true,
            can_focus: true,
        });
        row.connect('clicked', () => this._tiling.focusMonitor(monitor));
        const slots = [];
        row._sideBySide = grid;
        this._takeDrops(row, slots,
            (win, prev, next) => this._tiling.placeOnMonitor(win, monitor, prev, next));
        if (wins.length === 0) {
            this._addCell(cells, this._addButton(() => {
                this._tiling.focusMonitor(monitor);
                this._sidebar.launcher?.open();
            }));
        }
        const named = this._fillCells(cells, wins, focus, true, caption, slots);
        if (named)
            row.add_style_pseudo_class('checked');
        row._caption = caption;
        row._line = line;
        row._named = named !== null;
        return row;
    }

    /** The container of a row's icons: lines side by side, or a column collapsed. */
    _cellBox() {
        const gap = 2 * scaleFactor();   // .kelp-ws-cells spacing
        return this._collapsed
            ? new St.BoxLayout({
                orientation: VERTICAL,
                style_class: 'kelp-ws-cells',
                x_expand: true,
            })
            : new St.Widget({
                layout_manager: new WrapLayout(gap, () => this._sidebar.widthAhead()),
                x_expand: true,
            });
    }

    _addCell(cells, cell) {
        // Collapsed, the cells sit in the middle of the row, so the
        // space is the same on both sides for any card width.
        if (this._collapsed)
            cell.x_align = Clutter.ActorAlign.CENTER;
        cells.add_child(cell);
    }

    /** The plus of a row with no window. */
    _addButton(run) {
        const add = new St.Button({
            style_class: 'kelp-win kelp-win-add',
            child: new St.Icon({icon_name: 'list-add-symbolic', style_class: 'kelp-icon'}),
        });
        add.connect('clicked', run);
        return add;
    }

    /**
     * Add the icons of wins to a row, and show in its title line (caption,
     * or null) the title of the focused window or of the icon under the
     * pointer. slots collects {win, cell} for the drop position. Returns
     * the focused window if it is one of wins, else null, and slots.refocus
     * gives the icons and the title line another focused window in place.
     */
    _fillCells(cells, wins, focus, active, caption, slots) {
        let named = wins.includes(focus) ? focus : null;
        let shown = named;
        const showTitle = (win, hovered) => {
            shown = win;
            caption.text = win?.title ?? '';
            if (hovered)
                caption.add_style_pseudo_class('hover');
            else
                caption.remove_style_pseudo_class('hover');
        };
        // A terminal changes its title many times a second. The text is
        // set in place, so that does not rebuild the list.
        const followTitle = win => win.connectObject('notify::title', () => {
            if (shown === win)
                caption.text = win.title ?? '';
        }, caption);
        const onHover = (cell, win) => showTitle(cell.hover ? win : named, cell.hover);
        for (const win of wins) {
            const cell = this._buildCell(win, win === focus, active);
            slots.push({win, cell});
            this._addCell(cells, cell);
            if (!caption)
                continue;
            cell.connect('notify::hover', () => onHover(cell, win));
            followTitle(win);
        }
        if (caption)
            showTitle(named, false);
        slots.refocus = to => {
            named = wins.includes(to) ? to : null;
            for (const {win, cell} of slots) {
                if (win === to)
                    cell.add_style_pseudo_class('checked');
                else
                    cell.remove_style_pseudo_class('checked');
            }
            // The icon under the pointer keeps its title, as a new icon
            // under the pointer would show it.
            const hovered = slots.find(slot => slot.cell.hover);
            if (caption)
                showTitle(hovered ? hovered.win : named, !!hovered);
            return named;
        };
        return named;
    }

    /**
     * Grow the icons of a row in, one after the other. Not an icon that
     * comes from another row: its picture is on its way here (Flyer).
     */
    _arrive(row) {
        row?._slots.forEach(({cell}, i) => {
            if (cell._flying)
                return;
            cell.set_pivot_point(0.5, 0.5);
            cell.set_scale(ARRIVE_SCALE, ARRIVE_SCALE);
            cell.opacity = 0;
            cell.ease({
                scale_x: 1,
                scale_y: 1,
                opacity: 255,
                delay: i * ARRIVE_STAGGER_MS,
                duration: ARRIVE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        });
    }

    /**
     * One workspace: its number, then the icons of its windows, side by side.
     * The active workspace has larger icons at full opacity, and one line of
     * text under them: the title of the focused window, or of the window
     * under the pointer. Collapsed, every workspace is a column of icons.
     */
    _buildRow(index, wins, active, focus) {
        const grid = !this._collapsed;
        const cells = this._cellBox();
        const box = new St.BoxLayout({style_class: 'kelp-ws-box', x_expand: true});
        if (grid) {
            box.add_child(new St.Label({
                text: `${index + 1}`,
                style_class: 'kelp-ws-number',
                y_align: Clutter.ActorAlign.START,
            }));
        }
        // The title line of the active workspace. It has its height while
        // a window of the workspace has the focus, and keeps it when the
        // pointer moves over an icon. With no focused window here it has no
        // height: _rebuild() closes and opens it.
        // Every other row has the line too, with no height. A swipe to that
        // workspace opens it with the fingers, see _morphRow.
        let caption = null;
        let titleLine = null;
        let restCaption = null;
        let restLine = null;
        if (grid) {
            const line = label('', 'kelp-ws-caption', {x_expand: true});
            const shown = new TitleLine(line, active);
            if (active) {
                caption = line;
                titleLine = shown;
            } else {
                restCaption = line;
                restLine = shown;
            }
            const column = new St.BoxLayout({orientation: VERTICAL, x_expand: true});
            column.add_child(cells);
            column.add_child(shown);
            box.add_child(column);
        } else {
            box.add_child(cells);
        }

        const row = new EaseRow({
            style_class: grid && !active ? 'kelp-ws kelp-ws-rest' : 'kelp-ws',
            child: box,
            x_expand: true,
            can_focus: true,
        });
        if (active)
            row.add_style_pseudo_class('checked');
        row.connect('clicked', () => this._tiling.gotoWorkspace(index));
        if (grid && !active) {
            cells.opacity = REST_OPACITY;
            row.connect('notify::hover', () => cells.ease({
                opacity: row.hover ? 255 : REST_OPACITY,
                duration: HOVER_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            }));
        }
        const slots = [];
        row._sideBySide = grid;
        this._takeDrops(row, slots,
            (win, prev, next) => this._tiling.placeWindow(win, index, prev, next));

        if (wins.length === 0) {
            this._addCell(cells, this._addButton(() => {
                this._tiling.gotoWorkspace(index);
                this._sidebar.launcher?.open();
            }));
        }
        const named = this._fillCells(cells, wins, focus, active, caption, slots);
        row._caption = caption;
        row._line = titleLine;
        row._named = named !== null;
        // For _morphRow(): the form the row was built in, and its parts.
        row._built = active ? 1 : 0;
        row._amount = row._built;
        row._cellBox = cells;
        row._number = grid ? box.first_child : null;
        if (row._number && active)
            row._number.translation_y = NUMBER_DROP * scaleFactor();
        row._restCaption = restCaption;
        row._restLine = restLine;
        // The empty workspace at the end of dynamic workspaces stays there.
        const wm = global.workspace_manager;
        const spare = Meta.prefs_get_dynamic_workspaces() &&
            index === wm.get_n_workspaces() - 1 && wins.length === 0;
        if (!spare)
            this._makeMovable(row, index);
        markEdges(row);
        return row;
    }

    /**
     * A workspace row is dragged up or down by any part of it that is not
     * an icon (the icons drag their windows): the rows between move to
     * make room for it, and the drop puts the workspace there, its windows
     * with it. The marks of the active workspace and the focused window,
     * which stay where the rows were laid out, fade out meanwhile.
     */
    _makeMovable(row, index) {
        row._movable = true;
        row._index = index;
        Object.assign(row._delegate, {
            workspaceRow: row,
            getDragActor: () => this._rowPicture(row),
            getDragActorSource: () => row,
        });
        let gone = false;
        row.connect('destroy', () => (gone = true));
        const draggable = DND.makeDraggable(row, {dragActorOpacity: 230});
        // Not dropped on the list, the tile flies back to the row. The
        // shell scales it to the width of the row on the way, about three
        // times its own: it goes back at its own size, to the start of the
        // row, where its number and icons are in the row too.
        const restore = draggable._getRestoreLocation;
        if (typeof restore === 'function') {
            draggable._getRestoreLocation = function () {
                const tile = this._dragActor;
                if (!row.visible || !tile)
                    return restore.call(this);
                const [x, y] = row.get_transformed_position();
                const [, h] = row.get_transformed_size();
                return [x, y + (h - tile.height) / 2, 1];
            };
        }
        draggable.connect('drag-begin', () => {
            this._dragging = true;
            this._moveTo = this._movableRows().indexOf(row);
            this._hidePreview();
            row.opacity = 0;
            // At once: they would fade where the row was while it moves.
            for (const mark of [this._marked.rowMark, this._marked.cellMark]) {
                mark.remove_transition('opacity');
                mark.opacity = 0;
            }
        });
        draggable.connect('drag-end', () => {
            this._dragging = false;
            this._moveTo = null;
            if (this._destroyed)
                return;
            // Not dropped, or dropped where it was: back in place. Dropped
            // in another place, the rows are already where the rebuild puts
            // them, with their new numbers: it builds them there at once,
            // with no icons flying from where they were and no heights
            // easing from the old order.
            const dropped = this._reordered;
            this._reordered = false;
            const fadeIn = () => {
                for (const mark of [this._marked.rowMark, this._marked.cellMark]) {
                    mark.ease({
                        opacity: mark.key !== null ? 255 : 0,
                        duration: ROW_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    });
                }
            };
            if (dropped) {
                this._pending = false;
                this._stillIcons = true;
                this.rebuildNow();
                fadeIn();
                return;
            }
            fadeIn();
            if (!gone) {
                row.opacity = 255;
                this._renumber(this._movableRows(), -1, null);
                for (const other of this._rows.rows) {
                    other.ease({
                        translation_y: 0, duration: ROW_MS,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    });
                }
            }
            if (this._pending) {
                this._pending = false;
                this.queueRebuild();
            }
        });
    }

    /**
     * What follows the pointer while a row is dragged: its number and the
     * icons of its windows on a small tile. Not a copy of the row, which
     * changes under it while the other rows move.
     */
    _rowPicture(row) {
        const box = new St.BoxLayout({
            style_class: 'kelp-ws-drag',
            orientation: this._collapsed ? VERTICAL : Clutter.Orientation.HORIZONTAL,
        });
        if (row._number) {
            row._dragNumber = new St.Label({
                text: row._number.text,
                style_class: 'kelp-ws-number',
                y_align: Clutter.ActorAlign.CENTER,
            });
            box.add_child(row._dragNumber);
            box.connect('destroy', () => (row._dragNumber = null));
        }
        for (const {win} of row._slots ?? []) {
            const app = this._tracker.get_window_app(win);
            box.add_child(app
                ? app.create_icon_texture(DRAG_ICON / 2)
                : new St.Icon({icon_name: 'application-x-executable', icon_size: DRAG_ICON / 2}));
        }
        return box;
    }

    /** A chevron at each end of the list that has more of it out of view. */
    _syncMore() {
        const adj = this._scroll?.vadjustment;
        if (!adj || !this._more)
            return;
        const slack = 1;
        const hidden = [adj.value > adj.lower + slack,
            adj.value + adj.page_size < adj.upper - slack];
        this._more.forEach((more, i) => {
            const show = hidden[i];
            if (show === more._shown)
                return;
            more._shown = show;
            more.reactive = show;
            if (show)
                more.show();
            more.ease({
                opacity: show ? 255 : 0,
                duration: ROW_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (!more._shown)
                        more.hide();
                },
            });
        });
    }

    /** The rows that can move, in order. */
    _movableRows() {
        return this._rows.rows.filter(r => r._movable);
    }

    /** row is dragged with the pointer at y in the list: the others make room. */
    _moveOver(row, y) {
        const rows = this._movableRows();
        const from = rows.indexOf(row);
        if (from < 0)
            return;
        // Where the rows are laid out, not where they are drawn.
        const to = rows.filter(r => r !== row && r.y + r.height / 2 < y).length;
        if (to === this._moveTo)
            return;
        this._moveTo = to;
        const spacing = this._rows.layout_manager?.spacing ?? 0;
        const shift = row.height + spacing;
        rows.forEach((r, i) => {
            if (r === row)
                return;
            let dy = 0;
            if (from < to && i > from && i <= to)
                dy = -shift;
            else if (to < from && i >= to && i < from)
                dy = shift;
            r.ease({translation_y: dy, duration: ROW_MS, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        });
        this._renumber(rows, from, to);
    }

    /**
     * The numbers of the rows as they will be after the drop, while they
     * move there, so none changes at the drop. to null: as they are.
     */
    _renumber(rows, from, to) {
        const order = [...rows];
        if (to !== null && from >= 0) {
            const [moved] = order.splice(from, 1);
            order.splice(to, 0, moved);
        }
        order.forEach((r, k) => {
            if (r._number)
                r._number.text = `${k + 1}`;
            if (r._dragNumber)
                r._dragNumber.text = `${k + 1}`;
        });
    }

    _moveDrop(row) {
        const rows = this._movableRows();
        const from = rows.indexOf(row);
        const to = this._moveTo;
        if (from < 0 || to === null || to === from)
            return;
        const ws = global.workspace_manager.get_workspace_by_index(rows[from]._index);
        const index = rows[to]._index;
        if (ws) {
            this._reordered = true;
            global.workspace_manager.reorder_workspace(ws, index);
        }
    }

    /**
     * Draw a row of the grid between its form at rest (amount 0) and the
     * form of the active workspace (1): the cells from 24 to 30 px and
     * their icons from 16 to 24 px, the icons from REST_OPACITY to full,
     * the number from its place and colour at rest to those of the active
     * row, and the title line from closed to open. A swipe up or down
     * gives the row it leaves and the row it goes to their amounts, so
     * both change with the fingers (_syncBetween). focus: the window whose
     * title the line of a row at rest shows as it opens, or null.
     *
     * The rows are built again when the workspace has changed, and take
     * these forms then in one step: the active row with its icons at their
     * size from the first frame. With nothing drawn in between, the icons
     * and the title line stood still for the whole swipe and changed after
     * it.
     *
     * An icon is scaled from a picture of 24 px, also in the row that
     * grows: its picture of 16 px would be drawn at one and a half times
     * its size by the end of the swipe.
     */
    _morphRow(row, amount, focus) {
        if (!row?._cellBox || !row._number || row._amount === amount)
            return;
        // The heights of its two forms, once per swipe: a row that was
        // between two forms is built again when the swipe is over.
        if (!row._forms && row.has_allocation()) {
            const width = row.get_allocation_box().get_width();
            row._forms = [0, 1].map(form => {
                this._drawBetween(row, form, focus);
                // An icon that was not laid out since its last size does
                // not tell its parents of the next one.
                row._cellBox.queue_relayout();
                return row.contentHeight(width);
            });
        }
        this._drawBetween(row, amount, focus);
        if (row._forms)
            row.setBetween(row._forms, amount);
    }

    /** The row between its two forms by amount, see _morphRow. */
    _drawBetween(row, amount, focus) {
        row._amount = amount;
        const k = scaleFactor();
        // A whole pixel. An actor is laid out on whole pixels, rounded
        // down: under icons of 29.994 px, in the first frame of a swipe,
        // the title line was 1 px higher than under icons of 30 px, and
        // went back down by that pixel when the row was built again. The
        // height of the row does not go by this, see EaseRow.setBetween.
        const size = (24 + Math.round(6 * amount)) * k;
        for (const cell of row._cellBox.get_children()) {
            cell.set_size(size, size);
            const icon = cell._icon;
            if (!icon)
                continue;
            if (cell._iconPx < 24 && icon instanceof St.Icon) {
                icon.icon_size = 24;
                cell._iconPx = 24;
            }
            const scale = (16 + 8 * amount) / cell._iconPx;
            icon.set_pivot_point(0.5, 0.5);
            icon.set_scale(scale, scale);
        }
        if (!row.hover)
            row._cellBox.opacity = Math.round(REST_OPACITY + (255 - REST_OPACITY) * amount);
        // The number of a row at rest has the colour of the active one at
        // NUMBER_REST (.kelp-ws-number), and lies NUMBER_DROP higher.
        row.add_style_pseudo_class('checked');
        row._number.opacity = Math.round(255 * (NUMBER_REST + (1 - NUMBER_REST) * amount));
        row._number.translation_y = NUMBER_DROP * amount * k;
        const line = row._line ?? row._restLine;
        if (!line)
            return;
        if (row._restCaption)
            row._restCaption.text = focus?.title ?? '';
        const open = row._built ? row._named : focus !== null;
        line.remove_transition('opacity');
        line.open = open && amount > 0;
        line.opacity = open ? Math.round(255 * amount) : 0;
    }

    /**
     * Make a row take dragged icons. slots is the row's icons in order,
     * [{win, cell}], for the drop position. place(win, prev, next) puts a
     * dropped window between the windows prev and next of the row.
     */
    _takeDrops(row, slots, place) {
        row._slots = slots;
        row._place = place;
        row._delegate = {
            handleDragOver: (source, _actor, x, y) => {
                if (!source?.metaWindow)
                    return DND.DragMotionResult.CONTINUE;
                this._setDropRow(row);
                this._showInsert(this._dropPlace(row, slots, source.metaWindow, x, y));
                return DND.DragMotionResult.MOVE_DROP;
            },
            acceptDrop: (source, _actor, x, y) => {
                if (!source?.metaWindow)
                    return false;
                const at = this._dropPlace(row, slots, source.metaWindow, x, y);
                place(source.metaWindow, at.prev, at.next);
                return true;
            },
        };
    }

    /**
     * A click on a window's icon goes to the window. A click on the icon of
     * the window that has the focus minimizes it, as a dock does, and a
     * click on a minimized window brings it back.
     */
    _onCellClicked(win, cell) {
        if (win === global.display.focus_window && !win.minimized && win.can_minimize())
            this.minimize(win, cell);
        else
            this._activate(win, cell);
    }

    /**
     * The shell animates a window that is minimized or brought back to and
     * from this rectangle. Without one it uses the top left corner of the
     * monitor.
     */
    _toIcon(win, cell) {
        if (!cell?.mapped)
            return;
        const [x, y] = cell.get_transformed_position();
        const [width, height] = cell.get_transformed_size();
        this._iconGeometry.add(win);
        win.set_icon_geometry(new Mtk.Rectangle({
            x: Math.round(x), y: Math.round(y),
            width: Math.round(width), height: Math.round(height),
        }));
    }

    /** Minimize win into its icon. */
    minimize(win, cell) {
        this._toIcon(win, cell);
        win.minimize();
    }

    _activate(win, cell) {
        this._toIcon(win, cell);
        this._tiling.centreOn(win);
        Main.activateWindow(win);
    }

    /** Delete is taken while the pointer is on the icon of win, see WindowMenu. */
    _holdDelete(win, cell, hold) {
        const held = this._deleteKey;
        if (!hold) {
            if (held?.cell !== cell)
                return;
            global.display.ungrab_accelerator(held.action);
            this._deleteKey = null;
            return;
        }
        if (held)
            this._holdDelete(held.win, held.cell, false);
        const action = global.display.grab_accelerator('Delete', Meta.KeyBindingFlags.IGNORE_AUTOREPEAT);
        if (action === Meta.KeyBindingAction.NONE)
            return;
        Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action), Shell.ActionMode.NORMAL);
        this._deleteKey = {win, cell, action};
    }

    /** A square cell with the icon of the window's app. It can be dragged. */
    _buildCell(win, focused, active) {
        let s = 16;
        if (this._collapsed)
            s = 22;
        else if (active)
            s = 24;
        const app = this._tracker.get_window_app(win);
        const icon = app
            ? app.create_icon_texture(s)
            : new St.Icon({icon_name: 'application-x-executable', icon_size: s});
        const cell = new St.Button({
            style_class: 'kelp-win',
            child: icon,
            can_focus: true,
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.SECONDARY,
        });
        // A window that is recorded or shared has a fill behind its icon,
        // in the colour of the outline on the window itself.
        const cast = this._sidebar.privacy?.castOf(win);
        if (cast) {
            cell.add_style_class_name(`kelp-win-${cast}`);
            cell.accessible_name = cast === 'record' ? 'Recorded window' : 'Shared window';
        }
        // For _morphRow(): the icon, and the size its picture has.
        cell._icon = icon;
        cell._iconPx = s;
        if (focused)
            cell.add_style_pseudo_class('checked');
        if (win.urgent || win.demands_attention)
            cell.add_style_class_name('urgent');
        if (win.minimized)
            icon.opacity = MINIMIZED_OPACITY;
        cell.connect('clicked', (_b, button) => {
            if (button === Clutter.BUTTON_SECONDARY) {
                this._hidePreview();
                this._menu.openFor(win, cell);
            } else {
                // No preview of the clicked window until the pointer leaves
                // its icon. The rows are built again after the focus moves,
                // and the new icon under the pointer would show it again.
                this._clickedWin = win;
                this._hidePreview();
                this._onCellClicked(win, cell);
            }
        });
        cell.connect('notify::hover', () => {
            if (cell.hover) {
                this._queuePreview(win, cell);
            } else {
                // An icon taken away in a rebuild also ends its hover;
                // only a pointer that moved off the window's icon counts.
                const [px, py] = global.get_pointer();
                if (cell.mapped && this.windowAt(px, py)?.win !== this._clickedWin)
                    this._clickedWin = null;
                this._hidePreview();
            }
            this._holdDelete(win, cell, cell.hover);
        });
        // The rows are built again often, with the pointer on an icon.
        cell.connect('destroy', () => this._holdDelete(win, cell, false));
        cell.track_hover = true;

        // The dragged icon is DRAG_ICON px for every row, whatever the size
        // of the icons in the row.
        cell._delegate = {
            metaWindow: win,
            getDragActor: () => app
                ? app.create_icon_texture(DRAG_ICON)
                : new St.Icon({icon_name: 'application-x-executable', icon_size: DRAG_ICON}),
            getDragActorSource: () => cell,
        };
        const draggable = DND.makeDraggable(cell, {dragActorOpacity: 230});
        draggable.connect('drag-begin', () => {
            this._dragging = true;
            this._hidePreview();
        });
        draggable.connect('drag-end', () => {
            this._dragging = false;
            // The shell ends a drag after the sidebar has gone, too.
            if (this._destroyed)
                return;
            this._setDropRow(null);
            this._showInsert(null);
            if (this._pending) {
                this._pending = false;
                this.queueRebuild();
            }
        });
        return cell;
    }

    /**
     * The window whose icon is at a stage point, with the icon: {win,
     * cell}, or null.
     */
    windowAt(x, y) {
        const find = actor => {
            for (const child of actor.get_children()) {
                if (!child.mapped)
                    continue;
                const win = child._delegate?.metaWindow;
                if (!win) {
                    const found = find(child);
                    if (found)
                        return found;
                    continue;
                }
                const [cx, cy] = child.get_transformed_position();
                const [cw, ch] = child.get_transformed_size();
                if (x >= cx && x < cx + cw && y >= cy && y < cy + ch)
                    return {win, cell: child};
            }
            return null;
        };
        return find(this.actor) ?? find(this.monitors);
    }

    /** The workspace or monitor row under a stage point, and that point in the row. */
    _rowAt(x, y) {
        const rows = [
            ...this._rows.rows,
            ...[...this._monitorCards.values()].map(card => card.row),
        ];
        for (const row of rows) {
            const [rx, ry] = row.get_transformed_position();
            const [rw, rh] = row.get_transformed_size();
            if (x >= rx && x < rx + rw && y >= ry && y < ry + rh)
                return [row, x - rx, y - ry];
        }
        return [null, 0, 0];
    }

    /**
     * A window is being dragged over the sidebar with the pointer at x, y:
     * mark the row and the place it would land, as for a dragged icon.
     */
    windowDragOver(win, x, y) {
        this._dragging = true;
        this._hidePreview();
        const [row, rowX, rowY] = this._rowAt(x, y);
        this._setDropRow(row);
        this._showInsert(row ? this._dropPlace(row, row._slots, win, rowX, rowY) : null);
    }

    /** The window was dropped at x, y. Returns whether a row took it. */
    windowDrop(win, x, y) {
        const [row, rowX, rowY] = this._rowAt(x, y);
        if (row) {
            const at = this._dropPlace(row, row._slots, win, rowX, rowY);
            row._place(win, at.prev, at.next);
        }
        this.windowDragLeave();
        return !!row;
    }

    windowDragLeave() {
        if (!this._dragging)
            return;
        this._dragging = false;
        this._setDropRow(null);
        this._showInsert(null);
        if (this._pending) {
            this._pending = false;
            this.queueRebuild();
        }
    }

    _setDropRow(row) {
        if (this._dropRow === row)
            return;
        this._dropRow?.remove_style_pseudo_class('drop');
        this._dropRow = row;
        row?.add_style_pseudo_class('drop');
        if (!row)
            this._showInsert(null);
    }

    /**
     * Where a dragged icon lands in a row. x, y is the pointer in the row's
     * coordinates. Returns the windows whose icons end up before and
     * after it (prev, next, either can be null), and the stage rectangle of
     * the insertion mark, or mark: null when the drop changes nothing.
     */
    _dropPlace(row, slots, dragged, x, y) {
        const [rowX, rowY] = row.get_transformed_position();
        const px = rowX + x;
        const py = rowY + y;
        const sideBySide = row._sideBySide;
        const boxes = slots.map(({cell}) => {
            const [cx, cy] = cell.get_transformed_position();
            const [cw, ch] = cell.get_transformed_size();
            return {x: cx, y: cy, width: cw, height: ch};
        });
        // The windows before the pointer: those whose middle is above it.
        // Side by side, those on a line above it, and those on its line
        // whose middle is left of it.
        let at = 0;
        for (const b of boxes) {
            const before = sideBySide
                ? b.y + b.height <= py || (b.y <= py && b.x + b.width / 2 < px)
                : b.y + b.height / 2 < py;
            if (before)
                at++;
        }
        const others = (from, step) => {
            for (let i = from; i >= 0 && i < slots.length; i += step) {
                if (slots[i].win !== dragged)
                    return slots[i].win;
            }
            return null;
        };
        const place = {prev: others(at - 1, -1), next: others(at, 1), mark: null};
        const own = slots.findIndex(slot => slot.win === dragged);
        if (boxes.length === 0 || (own >= 0 && (at === own || at === own + 1)))
            return place;

        // The mark sits in the gap before the window at the position, or
        // after the last one.
        const gap = 2 * scaleFactor();      // .kelp-ws-cells spacing
        const thick = 2 * scaleFactor();
        const behind = at >= boxes.length;
        const b = behind ? boxes[at - 1] : boxes[at];
        if (sideBySide) {
            const mx = behind ? b.x + b.width + (gap - thick) / 2 : b.x - (gap + thick) / 2;
            place.mark = {x: mx, y: b.y, width: thick, height: b.height};
        } else {
            const my = behind ? b.y + b.height + (gap - thick) / 2 : b.y - (gap + thick) / 2;
            place.mark = {x: b.x, y: my, width: b.width, height: thick};
        }
        return place;
    }

    _showInsert(place) {
        const mark = place?.mark ?? null;
        if (!mark) {
            this._insert?.hide();
            return;
        }
        if (!this._insert) {
            this._insert = new InsertMark({style_class: 'kelp-ws-insert', reactive: false});
            Main.uiGroup.add_child(this._insert);
        }
        this._insert.set_position(Math.round(mark.x), Math.round(mark.y));
        this._insert.set_size(Math.round(mark.width), Math.round(mark.height));
        setLayer(this._insert, 'drop-mark');
        this._insert.show();
    }

    _queuePreview(win, cell) {
        this._cancelPreviewTimer();
        if (this._dragging || this._destroyed)
            return;
        if (win !== this._clickedWin)
            this._clickedWin = null;
        if (this._clickedWin)
            return;
        const delay = this._preview.actor.visible
            ? 40 : this._sidebar.config.values.sidebar.previewDelay;
        this._previewId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._previewId = 0;
            if (cell.mapped && cell.hover)
                this._preview.show(win, cell);
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelPreviewTimer() {
        if (this._previewId)
            GLib.source_remove(this._previewId);
        this._previewId = 0;
    }

    _hidePreview() {
        this._cancelPreviewTimer();
        // An icon under the pointer reports the end of its hover when the
        // sidebar is taken off the stage, after destroy().
        if (!this._destroyed)
            this._preview.hide();
    }

    destroy() {
        this._destroyed = true;
        this._dropPrepared();
        this._dropWarm();
        this._cancelPreviewTimer();
        if (this._idleId)
            GLib.source_remove(this._idleId);
        this._idleId = 0;
        if (this._settleId)
            GLib.source_remove(this._settleId);
        this._settleId = 0;
        if (this._seenId)
            GLib.source_remove(this._seenId);
        this._seenId = 0;
        this._insert?.destroy();
        this._insert = null;
        this._dropRow = null;
        // The windows minimize to the shell's own place again.
        const live = new Set(global.display.list_all_windows());
        for (const win of this._iconGeometry) {
            if (live.has(win))
                win.set_icon_geometry(null);
        }
        this._iconGeometry.clear();
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        if (this._deleteKey)
            global.display.ungrab_accelerator(this._deleteKey.action);
        this._deleteKey = null;
        this._menu.destroy();
        this._preview.destroy();
    }
}

// ---------------------------------------------------------------- media

// The bar of the track's position opens and closes in this time.
const BAR_MS = 200;
// With no position to show, the bar closes after this time without one.
const BAR_CLOSE_MS = 900;
// After a seek, positions the player gives more than SEEK_SLACK_US (us) from
// the new one are passed over for SEEK_HOLD_MS, see MediaCard._beforeSeek().
const SEEK_HOLD_MS = 2000;
// ms the media details stay after the pointer leaves the cover, to reach them.
const DETAILS_LEAVE_MS = 250;
const SEEK_SLACK_US = 2000000;

/** m:ss, or h:mm:ss from an hour on, for a time in microseconds. */
function clockTime(us) {
    const all = Math.max(0, Math.floor(us / 1e6));
    const h = Math.floor(all / 3600);
    const m = Math.floor(all / 60) % 60;
    const sec = String(all % 60).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/**
 * What the collapsed media card has no room for, next to it while the
 * pointer is on it: a large cover, the title and artist, and how
 * far the track has played. It is placed and shown as the window preview is.
 */
/**
 * The bar of a track's position: the slider of the volume and the
 * brightness, with its bar and handle. A scroll over it is the card's,
 * which goes to another player, not a move of the handle.
 */
const MediaSlider = GObject.registerClass(
class KelpMediaSlider extends Slider {
    _init() {
        super._init(0);
        this.add_style_class_name('kelp-slider');
        this.x_expand = true;
    }

    vfunc_scroll_event() {
        return Clutter.EVENT_PROPAGATE;
    }
});

class MediaDetails {
    constructor(sidebar) {
        this._sidebar = sidebar;
        this._cover = new St.Bin({style_class: 'kelp-media-details-cover', clip_to_allocation: true});
        this._title = label('', 'kelp-media-details-title');
        this._artist = label('', 'kelp-media-details-artist');
        this._album = label('', 'kelp-media-details-album');
        this._progress = new MediaSlider();
        this._progress.add_style_class_name('kelp-media-details-progress');
        // A drag moves the track on release, as on the card: onSeek(fraction).
        this.onSeek = null;
        this._length_us = 0;
        this._scrubbing = false;
        this._progress.connect('drag-begin', () => (this._scrubbing = true));
        this._progress.connect('drag-end', () => {
            this._scrubbing = false;
            this.onSeek?.(this._progress.value);
        });
        this._progress.connect('notify::value', () => {
            if (this._scrubbing && this._length_us > 0)
                this._elapsed.text = clockTime(this._progress.value * this._length_us);
        });
        this._elapsed = label('', 'kelp-media-details-time');
        this._length = label('', 'kelp-media-details-time', {
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
        });
        const times = new St.BoxLayout({x_expand: true});
        times.add_child(this._elapsed);
        times.add_child(this._length);
        this._timeBox = new St.BoxLayout({orientation: VERTICAL, x_expand: true});
        this._timeBox.add_child(this._progress);
        this._timeBox.add_child(times);

        const text = new St.BoxLayout({
            style_class: 'kelp-media-details-text',
            orientation: VERTICAL,
            x_expand: true,
        });
        text.add_child(this._title);
        text.add_child(this._artist);
        text.add_child(this._album);
        const column = new St.BoxLayout({orientation: VERTICAL, x_expand: true});
        column.add_child(text);
        column.add_child(this._timeBox);
        const surface = new St.BoxLayout({style_class: 'kelp-card kelp-media-details'});
        surface.add_child(this._cover);
        surface.add_child(column);
        // Reactive, so the pointer can go from the cover to it and scrub.
        this.actor = sidebar.backdrop.wrap(surface, 'kelp-shadow-float', {
            reactive: true,
            track_hover: true,
            visible: false,
            opacity: 0,
        });
        Main.layoutManager.addTopChrome(this.actor);
    }

    get shown() {
        return this.actor.visible;
    }

    /** The pointer is over it, or it is being dragged. */
    get held() {
        return this.actor.hover || this._scrubbing;
    }

    show(anchor) {
        placeBeside(this._sidebar, this.actor, anchor);
        showBeside(this.actor);
    }

    hide() {
        hideBeside(this.actor, null, this._sidebar);
    }

    /** cover: the media card's cover box, whose picture or icon is shown larger. */
    setTrack({title, artist, album, cover}) {
        this._title.text = title;
        this._artist.text = artist;
        this._artist.visible = artist !== '';
        this._album.text = album;
        this._album.visible = album !== '';
        if (cover.child instanceof St.Icon) {
            this._cover.style = null;
            this._cover.child = new St.Icon({
                gicon: cover.child.gicon,
                style_class: 'kelp-media-details-cover-icon',
            });
        } else {
            this._cover.child = null;
            this._cover.style = cover.style;
        }
        if (this.shown)
            this._reflow();
    }

    /** position and length in microseconds; length 0 when there is none. */
    setPosition(position, length) {
        const known = length > 0 && Number.isFinite(position);
        if (this._timeBox.visible !== known) {
            this._timeBox.visible = known;
            if (this.shown)
                this._reflow();
        }
        if (!known)
            return;
        this._length_us = length;
        this._length.text = clockTime(length);
        if (this._scrubbing)
            return;
        this._progress.value = Math.max(0, Math.min(1, position / length));
        this._elapsed.text = clockTime(Math.min(position, length));
    }

    /** Keep the middle where it was when the height changes while shown. */
    _reflow() {
        const before = this.actor.height;
        const [, natW] = this.actor.get_preferred_width(-1);
        const [, natH] = this.actor.get_preferred_height(natW);
        this.actor.y = Math.round(this.actor.y + (before - natH) / 2);
    }

    destroy() {
        Main.layoutManager.removeChrome(this.actor);
        this.actor.destroy();
    }
}

// Draws an actor into a texture as it paints it, for a picture of it, see
// MediaCard._snapshot().
const SnapshotEffect = GObject.registerClass(
class SnapshotEffect extends Clutter.OffscreenEffect {});

// The switch between players, see MediaCard._choose(): ms it takes, px
// the card that goes under the other dips down on the way, and px the
// other rises over it.
const MEDIA_SWAP_MS = 260;
const MEDIA_SWAP_DIP = 26;
const MEDIA_SWAP_RISE = 8;
// The share of the switch, to each side of its middle, over which what the
// cards show goes out and comes in again.
const MEDIA_SWAP_BLINK = 0.08;
// Paintings of the stage, of one monitor each, that the picture of the
// media card waits for at most, see MediaCard._snapshot().
const SNAPSHOT_TRIES = 5;
// ms the next card waits for its cover at most, see MediaCard._choose().
const MEDIA_COVER_WAIT_MS = 400;
// Covers kept on disk: those of the open players, and at least this many.
const MEDIA_COVERS_KEPT = 4;
// s after a cover could not be fetched before it is fetched again.
const MEDIA_COVER_RETRY_S = 10;
// px, logical: how far the card behind shows under the media card.
const MEDIA_STACK_PEEK = 8;
// The card behind: its scale, around its lower edge, and its opacity, 0 to 255.
const MEDIA_STACK_SCALE = 0.92;
const MEDIA_STACK_OPACITY = 150;
// ms a player that leaves the list of players stays on the card and in the
// stack. Firefox and Chromium turn CanPlay off and on again as a tab changes
// its media, and GNOME's MprisSource takes the player out and puts it back.
const MEDIA_LEAVE_MS = 1500;

class MediaCard {
    constructor(sidebar) {
        this._sidebar = sidebar;
        this._player = null;

        // Cut at its box: St draws a background of size cover past the box
        // for a picture that is not square, as a video's is.
        this._cover = new St.Bin({style_class: 'kelp-media-cover', clip_to_allocation: true});
        this._title = label('', 'kelp-media-title');
        this._artist = label('', 'kelp-media-artist');
        this._text = new St.BoxLayout({
            orientation: VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._text.add_child(this._title);
        this._text.add_child(this._artist);
        const head = new St.BoxLayout({style_class: 'kelp-media-head', x_expand: true});
        head.add_child(this._cover);
        head.add_child(this._text);
        // The cover, title and artist are one button that goes to the
        // player's window.
        this._head = new St.Button({
            style_class: 'kelp-media-jump',
            child: head,
            can_focus: true,
            x_expand: true,
        });
        this._head.connect('clicked', () => this._jump());

        this._prev = iconButton('media-skip-backward-symbolic', 'kelp-media-button',
            () => this._player?.previous());
        this._play = iconButton('media-playback-start-symbolic', 'kelp-media-button',
            () => this._player?.playPause());
        this._next = iconButton('media-skip-forward-symbolic', 'kelp-media-button',
            () => this._player?.next());
        this._controls = new St.BoxLayout({style_class: 'kelp-media-controls', x_expand: true});
        this._controls.add_child(this._prev);
        this._controls.add_child(this._play);
        this._controls.add_child(this._next);

        // How far the track has played. MPRIS sends no signal as the
        // position advances, so it is read once a second while a track plays.
        //
        // With no position to show the bar has no height, and the card is
        // 12 px lower: the bar opens and closes over BAR_MS, and the card
        // follows it. A browser reports no length between two videos, and
        // a bar that closed at once would change the height of the card
        // each time. So the bar waits BAR_CLOSE_MS before it closes, and
        // does not close when a position is back by then.
        this._progress = new MediaSlider();
        this._progress.add_style_class_name('kelp-media-progress');
        // Expanded, the time played and the length of the track are under
        // the bar, as in the details beside the collapsed card.
        this._elapsed = label('', 'kelp-media-time');
        this._length = label('', 'kelp-media-time', {x_expand: true, x_align: Clutter.ActorAlign.END});
        this._times = new St.BoxLayout({style_class: 'kelp-media-times', x_expand: true});
        this._times.add_child(this._elapsed);
        this._times.add_child(this._length);
        // A press or a drag on the bar moves the track there, on release,
        // see _scrubEnd(). The time follows the handle while it moves.
        this._scrubbing = null;   // {player, length} while the bar is held
        this._progress.connect('drag-begin', () => this._scrubStart());
        this._progress.connect('drag-end', () => this._scrubEnd());
        this._progress.connect('notify::value', () => {
            if (this._scrubbing)
                this._elapsed.text = clockTime(this._progress.value * this._scrubbing.length);
        });
        const barBox = new St.BoxLayout({orientation: VERTICAL, x_expand: true});
        barBox.add_child(this._progress);
        barBox.add_child(this._times);
        this._bar = new Reveal(barBox);
        this._bar.share = 0;
        this._barOpen = false;
        this._barCloseId = 0;

        // The card is in a slot that closes when no player is left. What
        // is in the card keeps its height then, and is cut off at the
        // card's border: the padding is on the inner box.
        const inner = new St.BoxLayout({
            style_class: 'kelp-media',
            orientation: VERTICAL,
            x_expand: true,
        });
        inner.add_child(this._head);
        inner.add_child(this._bar);
        inner.add_child(this._controls);
        this._inner = inner;
        // Reactive, so a click anywhere on the card stays on it: a button
        // that is turned off is not picked, and the card behind, which is
        // as large as this one, would take the click and switch players.
        const surface = new St.Bin({
            style_class: 'kelp-card kelp-card-cut',
            child: new FullHeight(inner, true),
            reactive: true,
        });
        const card = sidebar.backdrop.wrap(surface, '', {x_expand: true});
        card.set_pivot_point(0.5, 1);
        this._card = card;

        // With more than one player, a second card is behind this one, as
        // in a stack of widgets on iOS: a whole card, a little smaller and
        // dimmer, whose lower edge shows MEDIA_STACK_PEEK under it. A click
        // there, or the mouse wheel over the card, brings the next player
        // forward.
        const edge = new St.Button({style_class: 'kelp-card kelp-media-back', can_focus: true});
        edge.connect('clicked', () => this._step(1));
        this._stackEdge = edge;
        const back = sidebar.backdrop.wrap(edge, 'kelp-media-back-shadow', {
            x_expand: true, y_expand: true, opacity: 0,
        }, false);
        back.set_pivot_point(0.5, 1);
        back.set_scale(MEDIA_STACK_SCALE, MEDIA_STACK_SCALE);
        edge.connect('notify::hover', () => back.ease({
            opacity: edge.hover ? 220 : MEDIA_STACK_OPACITY, duration: HOVER_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        }));
        this._back = back;
        // The room it shows in under the card.
        this._peek = new Reveal(new St.Widget({height: MEDIA_STACK_PEEK * scaleFactor()}));
        this._peek.share = 0;
        this._stackShown = false;
        const column = new St.BoxLayout({orientation: VERTICAL, x_expand: true});
        column.add_child(card);
        column.add_child(this._peek);
        // The card behind fills the stack from the peek down to its
        // bottom: as high as the card, MEDIA_STACK_PEEK lower.
        back.margin_top = MEDIA_STACK_PEEK * scaleFactor();
        this._stackBox = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true});
        this._stackBox.add_child(back);
        this._stackBox.add_child(column);
        this._chosen = null;
        this._chosenAt = 0;
        this._scrollSteps = new ScrollSteps();
        this._queued = 0;
        // Covers saved to disk by address, the newest last, and the fetches
        // on their way, see _fetchCover().
        this._covers = new Map();
        this._coverFetches = new Map();
        this._coverCancel = new Gio.Cancellable();
        this._coverSession = null;
        this._coverRetryId = 0;
        this._coverWait = null;
        this._coverWaitId = 0;

        this.actor = new St.BoxLayout({orientation: VERTICAL, x_expand: true, visible: false, reactive: true});
        this.actor.add_child(this._stackBox);
        this.actor.connect('scroll-event', (_a, event) => this._onScroll(event));
        this.slot = new CardSlot(this.actor, true);

        // Collapsed, the title, artist and position are shown next to the
        // card while the pointer is on the cover, after the delay of the
        // window preview.
        this._detailsLeaveId = 0;
        this._details = new MediaDetails(sidebar);
        this._details.onSeek = fraction => {
            const p = this._player;
            const length = p ? this._trackLength(p) : 0;
            if (length > 0)
                this._seek(p, Math.round(fraction * length), length);
            // A drag that ends away from the details lets them go.
            this._syncDetails(this._head);
        };
        this._details.actor.connect('notify::hover', () => this._syncDetails(this._head));
        this._detailsId = 0;
        this._head.connect('notify::hover', () => this._syncDetails(this._head));

        // The one of GNOME's own message list: a source cannot be ended.
        this._source = Main.panel.statusArea.dateMenu?._messageList?._messageView?._mediaSource ??
            new shell.MprisSource();
        this._since = new Map();   // player that plays -> when it started, monotonic us
        this._leaving = new Map();   // player that left -> timeout id, see _players()
        this._positions = new Map();   // player -> {position, length, at}, see _knownPosition()
        this._barPlayer = null;   // the player whose position the bar shows
        // Every player is watched, because a player that starts playing
        // while the shown one is paused sends 'changed' only on itself.
        this._source.connectObject(
            'player-added', (_s, p) => {
                this._stopLeaving(p);
                p.disconnectObject(this);
                p.connectObject('changed', () => this._onChanged(), this);
                this._pick();
            },
            'player-removed', (_s, p) => this._onRemoved(p),
            this);
        for (const p of this._source.players)
            p.connectObject('changed', () => this._onChanged(), this);
        // The position is read every second only while the card is on the
        // screen, and once when it comes back.
        this.actor.connect('notify::mapped', () => {
            if (!this._source)
                return;
            // Until the player answers, where the track has got to since
            // the last reading.
            const p = this._player;
            const length = p ? this._trackLength(p) : 0;
            if (this.actor.mapped && length > 0 && this._positions.get(p)?.length === length)
                this._showPosition(this._knownPosition(p, length), length);
            this._syncProgress();
        });
        this._pick();
    }

    /** Collapsed: the cover, with the three buttons in a column under it. */
    setCollapsed(collapsed) {
        this._collapsed = collapsed;
        this._text.visible = !collapsed;
        this._times.visible = !collapsed;
        // Collapsed, the bar only shows the position; the details beside
        // the cover are where it is moved.
        this._progress.reactive = !collapsed;
        this._controls.orientation = collapsed ? VERTICAL : Clutter.Orientation.HORIZONTAL;
        const align = collapsed ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.FILL;
        this._head.x_align = align;
        this._controls.x_align = align;
        if (!collapsed)
            this._hideDetails();
    }

    /** cover: the button of the cover, which the details are shown beside. */
    _syncDetails(cover) {
        if (!this._collapsed || !this._player) {
            this._hideDetails();
            return;
        }
        if (!cover.hover && !this._details.held) {
            // A moment for the pointer to cross from the cover to the
            // details beside it, which keep themselves open while it is
            // over them.
            if (this._details.shown && !this._detailsLeaveId) {
                this._detailsLeaveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DETAILS_LEAVE_MS, () => {
                    this._detailsLeaveId = 0;
                    if (!this._head.hover && !this._details.held)
                        this._hideDetails();
                    return GLib.SOURCE_REMOVE;
                });
            } else if (!this._details.shown) {
                this._hideDetails();
            }
            return;
        }
        if (this._detailsLeaveId) {
            GLib.source_remove(this._detailsLeaveId);
            this._detailsLeaveId = 0;
        }
        if (this._detailsId || this._details.shown)
            return;
        this._detailsId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            this._sidebar.config.values.sidebar.previewDelay, () => {
                this._detailsId = 0;
                if (cover.mapped && cover.hover && this._collapsed && this._player) {
                    this._details.show(cover);
                    this._readPosition();
                }
                return GLib.SOURCE_REMOVE;
            });
    }

    _hideDetails() {
        if (this._detailsId)
            GLib.source_remove(this._detailsId);
        this._detailsId = 0;
        if (this._detailsLeaveId)
            GLib.source_remove(this._detailsLeaveId);
        this._detailsLeaveId = 0;
        this._details.hide();
    }

    /** Focus the player's window, on whichever workspace it is. */
    _jump() {
        const p = this._player;
        if (!p)
            return;
        const win = this._windowOf(p);
        if (win)
            Main.activateWindow(win);
        else
            p.raise();
    }

    /**
     * The most recently used window of the player's app. A player whose
     * desktop entry names no installed app has none, so the window is then
     * looked up by the last part of the player's bus name
     * (org.mpris.MediaPlayer2.spotify gives "spotify") in the window classes.
     */
    _windowOf(p) {
        return this._windowsOf(p)[0] ?? null;
    }

    /** The windows of the player's app, most recently used first. */
    _windowsOf(p) {
        const own = p.app?.get_windows() ?? [];
        if (own.length)
            return own;
        const name = (p._busName ?? '')
            .replace(/^org\.mpris\.MediaPlayer2\./, '').split('.')[0].toLowerCase();
        if (!name)
            return [];
        return global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null).filter(
            w => (w.get_wm_class() ?? '').toLowerCase().includes(name));
    }

    /**
     * The card shows what is playing. With several players playing it shows
     * the one that started first, and stays with it until it stops. With
     * none playing it stays with the player it showed, so that one can be
     * started again from here.
     *
     * A player whose window has the focus is not left out, though its
     * window shows the track already. The card would change player with
     * the focus, and show a paused player while the focused one plays.
     *
     * A change of player, as when a new one starts playing or the shown
     * one is closed, is the switch of _choose(): the new player comes
     * forward from the card behind. animate: false draws the change in one
     * step.
     */
    _pick(animate = true) {
        const all = this._players();
        for (const p of [...this._since.keys()]) {
            if (!all.includes(p))
                this._since.delete(p);
        }
        for (const p of [...this._positions.keys()]) {
            if (!all.includes(p))
                this._positions.delete(p);
        }
        for (const p of all) {
            if (p.status !== 'Playing')
                this._since.delete(p);
            else if (!this._since.has(p))
                this._since.set(p, GLib.get_monotonic_time());
        }
        const playing = [...this._since.keys()]
            .sort((a, b) => this._since.get(a) - this._since.get(b));
        const kept = all.includes(this._player) ? this._player : null;
        // A player chosen here stays, until it goes or another one starts
        // playing after the choice. It starting to play itself, as from
        // the card's play button, keeps it.
        if (!all.includes(this._chosen) ||
            playing.some(p => p !== this._chosen && this._since.get(p) > this._chosenAt))
            this._chosen = null;
        const next = this._chosen ?? playing[0] ?? kept ?? all[0] ?? null;
        // Also when the shown player has gone: the card that goes back
        // stands for it, and fades out there when no card stays behind.
        if (animate && this._player && next && next !== this._player) {
            // The picture for a switch is on its way, and the switch draws
            // the player shown by then.
            if (this._snapshotId)
                return;
            if (this._switch(1))
                return;
        }
        this._player = next;
        this._syncStack();
        this._update();
        this._fetchCovers();
        this._readOtherPositions();
    }

    /**
     * Show player p, chosen here: it stays until a player starts after the
     * choice. direction: 1 for the next player, -1 for the one before.
     *
     * The card behind stands for the next player, so the two cards change
     * places. To the next, the shown card dips down, goes under and back
     * to the place of the card behind, while the next comes forward from
     * there. To the one before, the same played backwards: the card coming
     * forward dips down out of the stack and over, while the shown card
     * goes back. The card that goes back is a copy of the shown card with
     * a picture of what it showed (_swapGhost); the card itself shows the
     * player that comes forward. What each shows fades out just before the
     * one in front changes and in just after, and the cover of the next is
     * waited for, see _afterCover().
     */
    _choose(p, direction = 1) {
        if (p === this._player)
            return;
        this._chosen = p;
        this._chosenAt = GLib.get_monotonic_time();
        if (!this._switch(direction))
            this._pick(false);
    }

    /**
     * Change the card to the player _pick() finds, with the switch of
     * _choose() towards direction. Returns false when the card is not
     * shown or animations are off, and nothing was done.
     */
    _switch(direction) {
        this._endSwap();
        if (!this.actor.mapped || !St.Settings.get().enable_animations)
            return false;
        const before = this._player;
        // No hover while the cards move, in the picture neither: the
        // pointer stays where it was and the cards move under it.
        this._holdHover(true);
        this._snapshot(shot => {
            this._pick(false);
            if (!shot || !this.actor.mapped || this._player === before) {
                this._holdHover(false);
                this._syncHover();
                return;
            }
            const ghost = this._swapGhost(shot);
            // Until it starts: the shown card as it was, the card that comes
            // in the place of the one behind.
            this._swapPose(0, direction, ghost);
            this._afterCover(() => this._runSwap(direction, ghost));
        });
        return true;
    }

    /**
     * fn(content): a picture of what the shown card shows, as a
     * Clutter.Content, taken at the next frame; null when it was not drawn.
     */
    _snapshot(fn) {
        const inner = this._inner;
        const effect = new SnapshotEffect();
        inner.add_effect(effect);
        inner.queue_redraw();
        // The stage paints each monitor on its own and tells each: the card
        // is in the picture once the monitor it is on has been painted.
        // That is the next painting, or one of the few after it.
        let tries = SNAPSHOT_TRIES;
        const id = global.stage.connect('after-paint', () => {
            let texture = null;
            try {
                texture = effect.get_texture();
            } catch (e) {
                console.warn(`kelpshell: media card picture: ${e.message}`);
            }
            if (!texture && --tries > 0) {
                inner.queue_redraw();
                return;
            }
            global.stage.disconnect(id);
            this._snapshotId = 0;
            const content = texture ? Clutter.TextureContent.new_from_texture(texture, null) : null;
            inner.remove_effect(effect);
            fn(content);
        });
        this._snapshotId = id;
    }

    /** A copy of the shown card, over the card behind, showing shot. */
    _swapGhost(shot) {
        // The picture has the pixels of the screen: twice the logical size
        // at a scale of 2.
        const [ok, width, height] = shot.get_preferred_size();
        const k = this._inner.get_resource_scale() || 1;
        const image = new Clutter.Actor({content: shot});
        if (ok)
            image.set_size(width / k, height / k);
        const holder = new Clutter.Actor({x_expand: true, y_expand: true, clip_to_allocation: true});
        holder.add_child(image);
        const surface = new St.Bin({
            style_class: 'kelp-card kelp-card-cut',
            child: holder,
            x_expand: true,
            y_expand: true,
        });
        const ghost = this._sidebar.backdrop.wrap(surface, '', {
            x_expand: true,
            y_align: Clutter.ActorAlign.START,
            height: this._card.height,
        });
        ghost.set_pivot_point(0.5, 1);
        ghost.image = image;
        // Going back it takes the height of the card in front, which opens
        // or closes its bar for the player that comes: the card behind has
        // that height.
        ghost.fromHeight = this._card.height;
        this._stackBox.insert_child_above(ghost, this._back);
        this._back.opacity = 0;
        return ghost;
    }

    _runSwap(direction, ghost) {
        const timeline = new Clutter.Timeline({
            actor: this._card,
            duration: MEDIA_SWAP_MS * St.Settings.get().slow_down_factor,
        });
        timeline.connect('new-frame', () => this._swapPose(timeline.get_progress(), direction, ghost));
        timeline.connect('stopped', (_t, finished) => {
            this._endSwap();
            const queued = this._queued;
            this._queued = 0;
            if (finished && queued)
                this._step(queued);
        });
        this._swap = {timeline, ghost};
        timeline.start();
    }

    /**
     * The two cards at progress t, 0 to 1: the shown card, as ghost, goes
     * from the front to the place of the card behind, and the card comes
     * from there to the front.
     */
    _swapPose(t, direction, ghost) {
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const peek = MEDIA_STACK_PEEK * s;
        // Eased out: the cards move at once and pass each other early,
        // when e is 0.5, then settle.
        const e = 1 - (1 - t) ** 3;
        const arc = Math.sin(Math.PI * e);
        const lerp = (a, b) => a + (b - a) * e;
        // To the next the card that goes back dips under; to the one before
        // the card that comes forward dips out from under it.
        const [goDip, comeDip] = direction > 0
            ? [MEDIA_SWAP_DIP, -MEDIA_SWAP_RISE] : [-MEDIA_SWAP_RISE, MEDIA_SWAP_DIP];
        const goScale = lerp(1, MEDIA_STACK_SCALE);
        ghost.set_scale(goScale, goScale);
        ghost.height = lerp(ghost.fromHeight, this._card.height);
        ghost.translation_y = lerp(0, peek) + goDip * s * arc;
        // To the opacity of the card behind, or out when there is none
        // after the switch: the player it showed has gone.
        ghost.opacity = Math.round(lerp(255, this._stackShown ? MEDIA_STACK_OPACITY : 0));
        const card = this._card;
        const comeScale = lerp(MEDIA_STACK_SCALE, 1);
        card.set_scale(comeScale, comeScale);
        card.translation_y = lerp(peek, 0) + comeDip * s * arc;
        card.opacity = Math.round(lerp(MEDIA_STACK_OPACITY, 255));
        // Only the card in front shows what it has: the cards are glass, and
        // what the one under it shows would be seen through it. It goes out
        // and in again around the moment the card in front changes,
        // MEDIA_SWAP_BLINK of the way to each side of it.
        const shown = Math.round(255 * Math.min(1, Math.abs(e - 0.5) / MEDIA_SWAP_BLINK));
        ghost.image.opacity = e < 0.5 ? shown : 0;
        this._inner.opacity = e < 0.5 ? 0 : shown;
        // The one going back is in front until they meet.
        const column = card.get_parent();
        if (e < 0.5)
            this._stackBox.set_child_above_sibling(ghost, column);
        else
            this._stackBox.set_child_below_sibling(ghost, column);
    }

    /** Whether a switch is on its way: its picture, its cover or its motion. */
    _switching() {
        return !!(this._snapshotId || this._coverWaitId || this._swap);
    }

    /** End a switch at once: the card at the front, the card behind in its place. */
    _endSwap() {
        if (this._snapshotId) {
            global.stage.disconnect(this._snapshotId);
            this._snapshotId = 0;
            for (const effect of this._inner.get_effects()) {
                if (effect instanceof SnapshotEffect)
                    this._inner.remove_effect(effect);
            }
        }
        this._stopCoverWait();
        const swap = this._swap;
        this._swap = null;
        swap?.timeline.stop();
        swap?.ghost.destroy();
        for (const ghost of this._stackBox.get_children().filter(c => c.image))
            ghost.destroy();
        const card = this._card;
        card.set({scale_x: 1, scale_y: 1, translation_y: 0, opacity: 255});
        this._inner.opacity = 255;
        this._back.opacity = this._stackShown ? MEDIA_STACK_OPACITY : 0;
        this._holdHover(false);
        this._syncHover();
    }

    /**
     * Hold the buttons of the stack without hover, press or key focus
     * (true), or let them have those again. The fill of a hover fades out
     * over the theme's transition, so it was still in the picture of the
     * card and on the moving cards: while held, the change has no
     * transition.
     */
    _holdHover(hold) {
        for (const button of [this._stackEdge, this._head, this._prev, this._play, this._next]) {
            if (!button)
                continue;
            button.track_hover = !hold;
            if (!hold) {
                button.style = null;
                continue;
            }
            button.style = 'transition-duration: 0ms;';
            if (button.pressed)
                button.fake_release();
            button.hover = false;
            if (button.has_key_focus())
                global.stage.set_key_focus(null);
        }
    }

    /**
     * The hover of the buttons of the stack, from what is under the pointer
     * now. Clutter finds that again only when the pointer moves, so a card
     * that moved or changed under a pointer that stayed kept the hover of
     * the last player, or of the card behind.
     */
    _syncHover() {
        const [x, y] = global.get_pointer();
        const under = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        for (const button of [this._stackEdge, this._head, this._prev, this._play, this._next]) {
            if (button?.reactive)
                button.hover = !!under && button.contains(under);
        }
    }

    /** Run fn once the cover of the shown track is on the card, or after MEDIA_COVER_WAIT_MS. */
    _afterCover(fn) {
        if (!this._coverPending()) {
            fn();
            return;
        }
        const done = () => {
            this._stopCoverWait();
            fn();
        };
        this._coverWait = done;
        this._coverWaitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, MEDIA_COVER_WAIT_MS, () => {
            this._coverWaitId = 0;
            done();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopCoverWait() {
        if (this._coverWaitId)
            GLib.source_remove(this._coverWaitId);
        this._coverWaitId = 0;
        this._coverWait = null;
    }

    /** Whether the cover of the shown track is still being fetched. */
    _coverPending() {
        const url = this._coverUrl;
        return !!url && !url.startsWith('file://') && !this._covers.has(url);
    }

    /**
     * The open players, in the order they came. A player that left stays
     * for MEDIA_LEAVE_MS, so one that comes back by then does not take the
     * stack away and back, or the card to another player and back. A player
     * whose bus name is gone is not kept: it has closed.
     */
    _players() {
        if (!this._source)
            return [];
        return [...this._source._players.values()]
            .filter(p => p.canPlay || this._leaving.has(p));
    }

    _onRemoved(p) {
        const open = this._source._players.get(p._busName) === p;
        this._stopLeaving(p);
        if (open) {
            this._leaving.set(p, GLib.timeout_add(GLib.PRIORITY_DEFAULT, MEDIA_LEAVE_MS, () => {
                this._leaving.delete(p);
                if (!p.canPlay)
                    p.disconnectObject(this);
                this._pick();
                return GLib.SOURCE_REMOVE;
            }));
            return;
        }
        p.disconnectObject(this);
        this._pick();
    }

    _stopLeaving(p) {
        const id = this._leaving.get(p);
        if (id)
            GLib.source_remove(id);
        this._leaving.delete(p);
    }

    /** The next player (1) or the one before (-1), in the order of the players. */
    _step(direction) {
        const all = this._players();
        if (all.length < 2)
            return;
        // During a switch the next step waits for it to end, and plays
        // then: a switch cut short to start the next was not seen. Steps
        // beyond one are dropped.
        if (this._switching()) {
            this._queued = direction;
            return;
        }
        const i = all.indexOf(this._player);
        this._choose(all[(i + direction + all.length) % all.length], direction);
    }

    /** A scroll over the card goes to the next player or the one before, one per step (ScrollSteps). */
    _onScroll(event) {
        if (this._players().length < 2)
            return Clutter.EVENT_PROPAGATE;
        const step = this._scrollSteps.step(event);
        if (step === null)
            return Clutter.EVENT_PROPAGATE;
        if (step)
            this._step(step);
        return Clutter.EVENT_STOP;
    }

    /** The edge of the stack shows while there is more than one player. */
    _syncStack() {
        const shown = this._players().length > 1;
        if (shown === this._stackShown)
            return;
        this._stackShown = shown;
        this._peek.remove_transition('share');
        this._back.remove_transition('opacity');
        const opacity = shown ? MEDIA_STACK_OPACITY : 0;
        if (!this.actor.mapped) {
            this._peek.share = shown ? 1 : 0;
            this._back.opacity = opacity;
        } else {
            this._peek.ease_property('share', shown ? 1 : 0, {duration: BAR_MS, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
            this._back.ease({opacity, duration: BAR_MS, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        }
    }

    /** A player's status or track changed. _pick() also draws the card again. */
    _onChanged() {
        this._pick();
    }

    /** Track length in microseconds, 0 when the player does not give one. */
    _trackAlbum(p) {
        try {
            return p._playerProxy?.Metadata?.['xesam:album']?.deepUnpack() ?? '';
        } catch {
            return '';
        }
    }

    _trackLength(p) {
        try {
            return Number(p._playerProxy?.Metadata?.['mpris:length']?.deepUnpack() ?? 0) || 0;
        } catch {
            return 0;
        }
    }

    _syncDetailsTrack() {
        const p = this._player;
        if (!p)
            return;
        this._details.setTrack({
            title: this._title.text,
            artist: this._artist.text,
            album: this._trackAlbum(p),
            cover: this._cover,
        });
    }

    /**
     * Read the position now, and keep reading it while the player plays.
     *
     * On a change of player the bar shows the new player's position at
     * once: the one last read, moved on by the time since while it plays,
     * see _knownPosition(). Without it the bar showed the last player's
     * position until the read came back, and a player with no position
     * kept the last player's bar for BAR_CLOSE_MS, a wait meant for one
     * player between two videos.
     */
    _syncProgress() {
        const p = this._player;
        if (p !== this._barPlayer) {
            this._barPlayer = p;
            const length = p ? this._trackLength(p) : 0;
            const position = this._knownPosition(p, length);
            this._showPosition(position, length);
            this._wantBar(length > 0, true);
        }
        const playing = p?.status === 'Playing' && this.actor.mapped;
        if (playing && !this._tickId) {
            this._tickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                this._readPosition();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!playing && this._tickId) {
            GLib.source_remove(this._tickId);
            this._tickId = 0;
        }
        this._readPosition();
    }

    _readPosition() {
        const p = this._player;
        const length = p ? this._trackLength(p) : 0;
        if (!p?._busName || length <= 0) {
            this._wantBar(false);
            this._details.setPosition(NaN, 0);
            return;
        }
        this._queryPosition(p, position => {
            // The card was destroyed, or the player or track changed,
            // while the call was out.
            if (!this._source || this._player !== p || this._trackLength(p) !== length)
                return;
            this._wantBar(Number.isFinite(position));
            this._showPosition(position, length);
        });
    }

    /** Read the position of the players that are not shown, for a switch to one. */
    _readOtherPositions() {
        for (const p of this._players()) {
            if (p !== this._player && this._trackLength(p) > 0)
                this._queryPosition(p, () => {});
        }
    }

    _showPosition(position, length) {
        // While the bar is dragged it shows where the drag is.
        if (this._scrubbing)
            return;
        if (Number.isFinite(position) && length > 0) {
            this._progress.value = Math.max(0, Math.min(1, position / length));
            this._elapsed.text = clockTime(Math.min(position, length));
            this._length.text = clockTime(length);
        }
        this._details.setPosition(position, length);
    }

    /**
     * Where p's track is now, from the last position read: moved on by the
     * time since while p plays. 0 when none was read for this track.
     */
    _knownPosition(p, length) {
        const known = p && this._positions.get(p);
        if (!known || known.length !== length || length <= 0)
            return length > 0 ? 0 : NaN;
        const since = p.status === 'Playing' ? GLib.get_monotonic_time() - known.at : 0;
        return Math.min(length, known.position + since);
    }

    /** done(position): p's position in microseconds, NaN when it gives none. It is also kept, see _knownPosition(). */
    _queryPosition(p, done) {
        if (!p?._busName)
            return;
        const length = this._trackLength(p);
        Gio.DBus.session.call(
            p._busName, '/org/mpris/MediaPlayer2', 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', ['org.mpris.MediaPlayer2.Player', 'Position']),
            new GLib.VariantType('(v)'), Gio.DBusCallFlags.NONE, 1000, null,
            (connection, result) => {
                let position;
                try {
                    const [value] = connection.call_finish(result).deepUnpack();
                    position = Number(value.deepUnpack());
                } catch {
                    position = NaN;
                }
                if (!this._source)
                    return;
                if (Number.isFinite(position) && this._beforeSeek(p, position))
                    return;
                if (Number.isFinite(position))
                    this._positions.set(p, {position, length, at: GLib.get_monotonic_time()});
                else
                    this._positions.delete(p);
                done(position);
            });
    }

    _scrubStart() {
        const p = this._player;
        const length = p ? this._trackLength(p) : 0;
        this._scrubbing = length > 0 ? {player: p, length} : null;
    }

    _scrubEnd() {
        const scrub = this._scrubbing;
        this._scrubbing = null;
        if (scrub && scrub.player === this._player && this._trackLength(scrub.player) === scrub.length)
            this._seek(scrub.player, Math.round(this._progress.value * scrub.length), scrub.length);
    }

    _scrubDone() {
        this._scrubbing = null;
    }

    /**
     * Move p's track to position, in microseconds: SetPosition with the
     * track's id, or Seek by the distance from where it is when the player
     * gives no id. The bar shows the new position at once.
     */
    _seek(p, position, length) {
        let trackId = null;
        try {
            trackId = p._playerProxy?.Metadata?.['mpris:trackid']?.deepUnpack() ?? null;
        } catch {}
        const call = (method, params) => Gio.DBus.session.call(p._busName, '/org/mpris/MediaPlayer2',
            'org.mpris.MediaPlayer2.Player', method, params, null, Gio.DBusCallFlags.NONE, 1000,
            null, (connection, result) => {
                try {
                    connection.call_finish(result);
                } catch (e) {
                    console.warn(`kelpshell: seeking ${p._busName}: ${e.message}`);
                }
                if (this._source && this._player === p)
                    this._readPosition();
            });
        if (trackId && GLib.Variant.is_object_path(trackId)) {
            call('SetPosition', new GLib.Variant('(ox)', [trackId, position]));
        } else {
            const from = this._knownPosition(p, length);
            call('Seek', new GLib.Variant('(x)', [Math.round(position - (Number.isFinite(from) ? from : 0))]));
        }
        this._positions.set(p, {position, length, at: GLib.get_monotonic_time()});
        this._seekHold = {player: p, position, at: GLib.get_monotonic_time()};
        this._showPosition(position, length);
    }

    /**
     * Whether a position p gives is one from before a seek: the player
     * takes a moment to move, and gave the old position for the next
     * reading or two, so the bar went back and forth. One more than
     * SEEK_SLACK_US from where the seek put the track is passed over for
     * SEEK_HOLD_MS after it, or until one near it comes.
     */
    _beforeSeek(p, position) {
        const hold = this._seekHold;
        if (!hold || hold.player !== p)
            return false;
        const since = GLib.get_monotonic_time() - hold.at;
        if (since > SEEK_HOLD_MS * 1000) {
            this._seekHold = null;
            return false;
        }
        const expected = hold.position + (p.status === 'Playing' ? since : 0);
        if (Math.abs(position - expected) > SEEK_SLACK_US)
            return true;
        this._seekHold = null;
        return false;
    }

    /**
     * Whether there is a position to show. now: close without the wait of
     * BAR_CLOSE_MS, for a change of player.
     */
    _wantBar(open, now = false) {
        if (open || now || !this.actor.mapped) {
            if (this._barCloseId)
                GLib.source_remove(this._barCloseId);
            this._barCloseId = 0;
            this._setBar(open);
        } else if (this._barOpen && !this._barCloseId) {
            this._barCloseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, BAR_CLOSE_MS, () => {
                this._barCloseId = 0;
                this._setBar(false);
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _setBar(open) {
        if (open === this._barOpen)
            return;
        this._barOpen = open;
        this._bar.remove_transition('share');
        // A card that is not on the screen has the bar in its place when
        // it is shown.
        if (!this.actor.mapped) {
            this._bar.share = open ? 1 : 0;
            return;
        }
        this._bar.ease_property('share', open ? 1 : 0, {
            duration: BAR_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    _update() {
        const p = this._player;
        // A card that closes keeps the track it showed.
        this.slot.setShown(!!p);
        this._syncProgress();
        if (!p) {
            this._hideDetails();
            return;
        }
        this._title.text = p.trackTitle || p.app?.get_name() || 'Media';
        this._artist.text = p.trackArtists?.join(', ') ?? '';
        this._artist.visible = this._artist.text !== '';
        this._play.child.icon_name = p.status === 'Playing'
            ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        setEnabled(this._prev, p.canGoPrevious);
        setEnabled(this._next, p.canGoNext);

        const url = p.trackCoverUrl;
        if (url !== this._coverUrl) {
            this._coverUrl = url;
            if (url?.startsWith('file://')) {
                this._showCover(url);
            } else if (url) {
                this._fetchCover(url, file => {
                    if (this._coverUrl !== url)
                        return;
                    if (file) {
                        this._showCover(file.get_uri());
                    } else {
                        this._showCoverIcon();
                        this._retryCover();
                    }
                });
            } else {
                this._showCoverIcon();
            }
        }
        this._syncDetailsTrack();
    }

    /** The cover fills the box. `uri` is a local file. */
    _showCover(uri) {
        this._cover.child = null;
        this._cover.style = `background-image: url("${uri}"); background-size: cover;`;
        this._syncDetailsTrack();
        this._coverWait?.();
    }

    /** No cover: the icon of the player's app on the grey box. */
    _showCoverIcon() {
        const gicon = this._player?.app?.get_icon() ??
            new Gio.ThemedIcon({name: 'audio-x-generic-symbolic'});
        this._cover.style = null;
        this._cover.child = new St.Icon({gicon, style_class: 'kelp-media-cover-icon'});
        this._syncDetailsTrack();
        this._coverWait?.();
    }

    /**
     * A cover at a web address, as Spotify sends. It is saved to the cache
     * directory and shown from there. The stylesheet reads a background
     * image while the shell waits: with a web address the shell would stop
     * for the time of the download (2167 ms measured with a server that
     * answers after 2 s). The cover of the last track stays until the new
     * one is there. done(file) gets the saved file, or null when it could
     * not be fetched.
     *
     * The covers of every open player are kept, and fetched before their
     * player is shown (see _fetchCovers), so a switch between players
     * shows the cover at once.
     *
     * A web address is fetched with Soup. GIO's http backend makes one
     * gvfsd-http mount per address, and the shell keeps its lookup of an
     * address to a mount after gvfsd-http drops that mount: on 2026-12-13
     * every Spotify cover failed with "Object does not exist at path
     * /org/gtk/vfs/mount/1" while gvfsd-http ran and held mounts 2 to 10.
     */
    _fetchCover(url, done) {
        const kept = this._covers.get(url);
        if (kept) {
            // The newest last, see _trimCovers().
            this._covers.delete(url);
            this._covers.set(url, kept);
            done(kept);
            return;
        }
        const waiting = this._coverFetches.get(url);
        if (waiting) {
            waiting.push(done);
            return;
        }
        this._coverFetches.set(url, [done]);
        const cancellable = this._coverCancel;
        const dir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'kelpshell']);
        // The file is named after the address: St keeps a loaded image
        // under its file name, so one name for every cover would show the
        // first cover for every track.
        const sum = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, url, -1);
        const file = Gio.File.new_for_path(GLib.build_filenamev([dir, `cover-${sum}`]));
        const loaded = (load, result) => {
            let saved = file;
            try {
                const bytes = load(result);
                if (cancellable.is_cancelled())
                    return;
                privateFolder(dir);
                file.replace_contents(bytes, null, false,
                    Gio.FileCreateFlags.REPLACE_DESTINATION, null);
            } catch (e) {
                if (cancellable.is_cancelled())
                    return;
                console.warn(`kelpshell: media cover of ${siteOf(url)}: ${e.message}`);
                saved = null;
            }
            const callbacks = this._coverFetches.get(url) ?? [];
            this._coverFetches.delete(url);
            if (saved) {
                this._covers.set(url, saved);
                this._trimCovers();
            }
            for (const fn of callbacks)
                fn(saved);
        };
        if (/^https?:/.test(url)) {
            this._coverSession ??= new Soup.Session({timeout: 15, user_agent: 'kelpshell'});
            const message = Soup.Message.new('GET', url);
            this._coverSession.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable,
                (session, result) => loaded(r => {
                    const bytes = session.send_and_read_finish(r);
                    if (message.get_status() !== Soup.Status.OK)
                        throw new Error(`HTTP ${message.get_status()}`);
                    return bytes.get_data();
                }, result));
        } else {
            Gio.File.new_for_uri(url).load_contents_async(cancellable,
                (source, result) => loaded(r => source.load_contents_finish(r)[1], result));
        }
    }

    /**
     * After a cover could not be fetched, fetch it again in
     * MEDIA_COVER_RETRY_S, while its track is still shown.
     */
    _retryCover() {
        if (this._coverRetryId)
            return;
        this._coverRetryId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, MEDIA_COVER_RETRY_S, () => {
            this._coverRetryId = 0;
            if (this._player?.trackCoverUrl === this._coverUrl) {
                this._coverUrl = null;
                this._update();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Fetch the covers of the players that are not shown. */
    _fetchCovers() {
        for (const p of this._players()) {
            const url = p.trackCoverUrl;
            if (url && !url.startsWith('file://'))
                this._fetchCover(url, () => {});
        }
    }

    /**
     * Delete the oldest covers on disk that no open player shows, down to
     * MEDIA_COVERS_KEPT.
     */
    _trimCovers() {
        const shown = new Set(this._players().map(p => p.trackCoverUrl));
        for (const [url, file] of this._covers) {
            if (this._covers.size <= MEDIA_COVERS_KEPT)
                break;
            if (shown.has(url))
                continue;
            this._covers.delete(url);
            try {
                file.delete(null);
            } catch {
                // Already gone.
            }
        }
    }

    destroy() {
        this._scrubDone();
        if (this._detailsId)
            GLib.source_remove(this._detailsId);
        this._detailsId = 0;
        if (this._detailsLeaveId)
            GLib.source_remove(this._detailsLeaveId);
        this._detailsLeaveId = 0;
        this._details.destroy();
        this._endSwap();
        this._coverCancel.cancel();
        if (this._coverRetryId)
            GLib.source_remove(this._coverRetryId);
        this._coverRetryId = 0;
        for (const file of this._covers.values()) {
            try {
                file.delete(null);
            } catch {
                // Already gone.
            }
        }
        this._covers.clear();
        if (this._tickId)
            GLib.source_remove(this._tickId);
        this._tickId = 0;
        if (this._barCloseId)
            GLib.source_remove(this._barCloseId);
        this._barCloseId = 0;
        for (const id of this._leaving.values())
            GLib.source_remove(id);
        this._leaving.clear();
        for (const p of this._source._players.values())
            p.disconnectObject(this);
        this._source.disconnectObject(this);
        this._source = null;
    }
}

// ---------------------------------------------------------------- notifications

class NotificationsCard {
    constructor(sidebar) {
        this._sidebar = sidebar;

        this._count = new St.Label({style_class: 'kelp-badge', y_align: Clutter.ActorAlign.CENTER});
        this._heading = label('Notifications', 'kelp-heading', {
            x_expand: true, y_align: Clutter.ActorAlign.CENTER,
        });
        this._bell = new St.Icon({
            icon_name: 'preferences-system-notifications-symbolic',
            style_class: 'kelp-icon',
        });
        const headBox = new St.BoxLayout({style_class: 'kelp-notif-head', x_expand: true});
        headBox.add_child(this._bell);
        headBox.add_child(this._heading);
        headBox.add_child(this._count);
        this._headBox = headBox;
        this._head = new St.Button({
            style_class: 'kelp-row-button',
            child: headBox,
            x_expand: true,
            can_focus: true,
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.MIDDLE | St.ButtonMask.SECONDARY,
        });
        // A middle or right click clears every notification, as one on a
        // row clears that row.
        this._head.connect('clicked', (_b, button) => {
            if (button !== 1)
                this._clear();
            else
                sidebar.toggleToday(this.actor);
        });

        this._list = new St.BoxLayout({orientation: VERTICAL, style_class: 'kelp-notif-list', x_expand: true});
        // The list is built again when a notification comes or goes, and
        // the card moves to its new height over CARD_MS.
        this._listHold = new FullHeight(this._list, true);
        // As in the media card: the slot closes with the last notification.
        const inner = new St.BoxLayout({
            style_class: 'kelp-notifications',
            orientation: VERTICAL,
            x_expand: true,
        });
        inner.add_child(this._head);
        inner.add_child(this._listHold);
        const surface = new St.Bin({
            style_class: 'kelp-card kelp-card-cut',
            child: new FullHeight(inner, true),
        });
        this.actor = sidebar.backdrop.wrap(surface, '', {x_expand: true, visible: false});
        this.slot = new CardSlot(this.actor, true);

        Main.messageTray.connectObject(
            'source-added', (_t, source) => {
                this._watch(source);
                this._sync();
            },
            'source-removed', (_t, source) => {
                source.disconnectObject(this);
                this._sync();
            },
            this);
        for (const source of Main.messageTray.getSources())
            this._watch(source);
        this._sync();
    }

    _watch(source) {
        source.connectObject(
            'notification-added', () => this._sync(),
            'notification-removed', () => this._sync(),
            this);
    }

    setCollapsed(collapsed) {
        this._collapsed = collapsed;
        this._heading.visible = !collapsed;
        this._listHold.visible = !collapsed;
        // The collapsed card is too narrow for the bell and the count side
        // by side, so the count goes under the bell, both centred.
        this._headBox.orientation = collapsed ? VERTICAL : HORIZONTAL;
        const align = collapsed ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.FILL;
        this._bell.x_align = align;
        this._count.x_align = align;
        this._sync();
    }

    _all() {
        const all = Main.messageTray.getSources().flatMap(s => s.notifications ?? []);
        all.sort((a, b) => (b.datetime?.to_unix() ?? 0) - (a.datetime?.to_unix() ?? 0));
        return all;
    }

    _clear() {
        for (const n of this._all()) {
            if (!n.resident)
                n.destroy();
        }
    }

    _sync() {
        const all = this._all();
        this.slot.setShown(all.length > 0);
        // A card that closes keeps the rows it showed.
        if (all.length === 0 && this.actor.mapped)
            return;
        this._count.text = `${all.length}`;
        this._listHold.easeOver(() => this._fill(all));
    }

    _fill(all) {
        this._list.destroy_all_children();
        if (this._collapsed)
            return;
        const max = Math.max(0, this._sidebar.config.values.sidebar.notifications);
        for (const n of all.slice(0, max)) {
            const title = label(n.title ?? n.source?.title ?? '', 'kelp-notif-title');
            const box = new St.BoxLayout({orientation: VERTICAL, x_expand: true});
            box.add_child(title);
            const body = (n.body ?? '').replace(/\s+/g, ' ').trim();
            if (body)
                box.add_child(label(body, 'kelp-notif-body'));
            const row = new St.Button({
                style_class: 'kelp-row-button kelp-notif',
                child: box,
                x_expand: true,
                can_focus: true,
                button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.MIDDLE | St.ButtonMask.SECONDARY,
            });
            row.connect('clicked', (_b, button) => {
                if (button === 1)
                    n.activate();
                else
                    n.destroy();
            });
            this._list.add_child(row);
        }
    }

    destroy() {
        Main.messageTray.disconnectObject(this);
        for (const source of Main.messageTray.getSources())
            source.disconnectObject(this);
    }
}

// ---------------------------------------------------------------- system

const SYSTEM_POLL_S = 2;

/** One labelled meter: name, bar, value. */
class Meter {
    constructor(name, styleClass) {
        this.name = label(name, 'kelp-meter-label', {y_align: Clutter.ActorAlign.CENTER});
        this.track = new FillBar(`kelp-meter-fill ${styleClass}`, {
            style_class: 'kelp-meter',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.value = new St.Label({
            style_class: 'kelp-meter-value', y_align: Clutter.ActorAlign.CENTER,
        });
        this.actor = new St.BoxLayout({style_class: 'kelp-meter-row', x_expand: true});
        this.actor.add_child(this.name);
        this.actor.add_child(this.track);
        this.actor.add_child(this.value);
    }

    /** text defaults to the fraction as a percentage. */
    set(fraction, text = null) {
        const f = Math.max(0, Math.min(1, fraction));
        this.value.text = text ?? `${Math.round(f * 100)}%`;
        this.track.fraction = f;
    }

    setCollapsed(collapsed) {
        this.name.visible = !collapsed;
        this.value.visible = !collapsed;
    }
}

/** Short form of a byte rate: 0K, 850K, 1.2M, 34M, 1.1G. */
function formatRate(bytesPerSecond) {
    const k = bytesPerSecond / 1024;
    if (k < 1000)
        return `${Math.round(k)}K`;
    const m = k / 1024;
    if (m < 1000)
        return `${m < 10 ? m.toFixed(1) : Math.round(m)}M`;
    return `${(m / 1024).toFixed(1)}G`;
}

/**
 * Processor, memory, disk space, disk activity and network use, read every
 * SYSTEM_POLL_S seconds. DISK is the share of the home filesystem in use.
 * I/O is bytes read plus written per second on the physical disks, NET is
 * bytes received plus sent per second on the physical interfaces. Both are on
 * a logarithmic bar from 1 KB/s (empty) to 1 GB/s (full).
 */
class SystemCard {
    constructor(sidebar) {
        this._sidebar = sidebar;
        this._cancellable = new Gio.Cancellable();   // the disk space question, see _tickDisk
        this._cpu = new Meter('CPU', 'cpu');
        this._mem = new Meter('RAM', 'mem');
        this._disk = new Meter('DISK', 'disk');
        this._io = new Meter('I/O', 'io');
        this._net = new Meter('NET', 'net');
        this._meters = [this._cpu, this._mem, this._disk, this._io, this._net];

        const box = new St.BoxLayout({
            orientation: VERTICAL, style_class: 'kelp-meters', x_expand: true,
        });
        for (const meter of this._meters)
            box.add_child(meter.actor);
        // The padding of the card is on the box of the meters, so the
        // meters are cut off at the border of the card while it closes.
        const surface = new St.Button({
            style_class: 'kelp-card kelp-system',
            child: new FullHeight(box),
            can_focus: true,
        });
        surface.connect('clicked', () => this._openMonitor());
        this.actor = sidebar.backdrop.wrap(surface, '', {x_expand: true});

        this._lastCpu = null;
        this._lastNet = null;
        this._lastIo = null;
        this._physical = new Map();   // interface name -> has a device behind it
        this._disks = new Map();      // block device name -> is a whole physical disk
        this._ticks = 0;
        this._timerId = 0;
        this._polling = false;
        this._tickedAt = 0;
        this.actor.connect('notify::mapped', () => this._syncTimer());
    }

    /**
     * The meters are read while the card is in use (sidebar.system) and
     * not at all while it is not. A rate is the difference of two
     * readings, so the readings from before a pause are dropped.
     */
    setPolling(polling) {
        if (polling === this._polling)
            return;
        this._polling = polling;
        if (polling) {
            this._lastCpu = this._lastNet = this._lastIo = null;
            this._ticks = 0;
            this._io.set(0, formatRate(0));
            this._net.set(0, formatRate(0));
            this._tick();
        }
        this._syncTimer();
    }

    /**
     * The timer runs while the card is on the screen. Hidden, behind a
     * fullscreen window or crowded out, the card reads nothing; it reads
     * at once when it is shown again. A rate after a pause is the average
     * over the pause, as the rates use the time between readings.
     */
    _syncTimer() {
        const run = this._polling && this.actor.mapped;
        if (run === !!this._timerId)
            return;
        if (!run) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
            return;
        }
        if (GLib.get_monotonic_time() - this._tickedAt >= SYSTEM_POLL_S * 1e6)
            this._tick();
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, SYSTEM_POLL_S, () => {
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _read(path) {
        try {
            const [ok, bytes] = GLib.file_get_contents(path);
            return ok ? new TextDecoder().decode(bytes) : '';
        } catch {
            return '';
        }
    }

    _tick() {
        this._tickedAt = GLib.get_monotonic_time();
        this._tickCpu();
        this._tickMemory();
        this._tickIo();
        this._tickNetwork();
        // The disk fills slowly: every 30 s.
        if (this._ticks++ % 15 === 0)
            this._tickDisk();
    }

    _tickCpu() {
        // /proc/stat, first line: cpu user nice system idle iowait irq softirq steal
        const fields = this._read('/proc/stat').split('\n')[0].trim().split(/\s+/).slice(1, 9).map(Number);
        if (fields.length < 5 || !fields.every(Number.isFinite))
            return;
        const total = fields.reduce((a, b) => a + b, 0);
        const idle = fields[3] + fields[4];
        if (this._lastCpu && total > this._lastCpu.total)
            this._cpu.set(1 - (idle - this._lastCpu.idle) / (total - this._lastCpu.total));
        this._lastCpu = {total, idle};
    }

    _tickMemory() {
        const meminfo = this._read('/proc/meminfo');
        const kb = key => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(meminfo)?.[1]);
        const total = kb('MemTotal');
        const available = kb('MemAvailable');
        if (total > 0 && Number.isFinite(available))
            this._mem.set(1 - available / total);
    }

    /** Asked off the main loop: a home on a network mount can take long to answer. */
    _tickDisk() {
        Gio.File.new_for_path(GLib.get_home_dir()).query_filesystem_info_async(
            'filesystem::size,filesystem::free', GLib.PRIORITY_LOW, this._cancellable,
            (file, result) => {
                try {
                    const info = file.query_filesystem_info_finish(result);
                    const size = info.get_attribute_uint64('filesystem::size');
                    const free = info.get_attribute_uint64('filesystem::free');
                    if (size > 0 && !this._cancellable.is_cancelled())
                        this._disk.set(1 - free / size);
                } catch {
                    // Cancelled, or the filesystem gave no answer: the
                    // meter keeps its last value.
                }
            });
    }

    /** Fraction of a logarithmic bar from 1 KB/s to 1 GB/s. */
    _rateFraction(bytesPerSecond) {
        return Math.log10(Math.max(bytesPerSecond, 1) / 1e3) / 6;
    }

    _tickIo() {
        // /proc/diskstats: major minor name reads merged sectors_read ms
        // writes merged sectors_written ... A sector here is 512 bytes.
        let bytes = 0;
        for (const line of this._read('/proc/diskstats').split('\n')) {
            const f = line.trim().split(/\s+/);
            if (f.length < 10)
                continue;
            const name = f[2];
            // Whole disks with hardware behind them: partitions are not in
            // /sys/block, and loop, zram and device-mapper have no device.
            if (!this._disks.has(name)) {
                this._disks.set(name, GLib.file_test(
                    `/sys/block/${name}/device`, GLib.FileTest.EXISTS));
            }
            if (this._disks.get(name))
                bytes += (Number(f[5]) + Number(f[9])) * 512;
        }
        const time = GLib.get_monotonic_time() / 1e6;
        if (this._lastIo && time > this._lastIo.time && bytes >= this._lastIo.bytes) {
            const rate = (bytes - this._lastIo.bytes) / (time - this._lastIo.time);
            this._io.set(this._rateFraction(rate), formatRate(rate));
        }
        this._lastIo = {time, bytes};
    }

    _tickNetwork() {
        // /proc/net/dev: "name: rx_bytes 7 more fields tx_bytes ...", two header lines.
        let bytes = 0;
        for (const line of this._read('/proc/net/dev').split('\n').slice(2)) {
            const [name, rest] = line.split(':');
            if (!rest)
                continue;
            const iface = name.trim();
            // Only interfaces with hardware behind them. Traffic through a
            // tunnel or bridge is counted once, on the card that carries it.
            if (!this._physical.has(iface)) {
                this._physical.set(iface, GLib.file_test(
                    `/sys/class/net/${iface}/device`, GLib.FileTest.EXISTS));
            }
            if (!this._physical.get(iface))
                continue;
            const fields = rest.trim().split(/\s+/).map(Number);
            bytes += (fields[0] || 0) + (fields[8] || 0);
        }
        const time = GLib.get_monotonic_time() / 1e6;
        if (this._lastNet && time > this._lastNet.time && bytes >= this._lastNet.bytes) {
            const rate = (bytes - this._lastNet.bytes) / (time - this._lastNet.time);
            this._net.set(this._rateFraction(rate), formatRate(rate));
        }
        this._lastNet = {time, bytes};
    }

    _openMonitor() {
        const system = Shell.AppSystem.get_default();
        for (const id of ['org.gnome.SystemMonitor.desktop', 'net.nokyan.Resources.desktop',
            'io.missioncenter.MissionCenter.desktop', 'org.gnome.Usage.desktop']) {
            const app = system.lookup_app(id);
            if (app) {
                app.activate();
                return;
            }
        }
    }

    setCollapsed(collapsed) {
        for (const meter of this._meters)
            meter.setCollapsed(collapsed);
    }

    destroy() {
        this._polling = false;
        if (this._timerId)
            GLib.source_remove(this._timerId);
        this._timerId = 0;
        this._cancellable.cancel();
    }
}

// ---------------------------------------------------------------- controls

// ---------------------------------------------------------------- privacy

const CHIP_MS = 200;
// The icon of the microphone chip changes over this long, as the colours
// of a chip do (stylesheet).

// A chip of the privacy card: icons and labels in a row, with a click or
// without. A chip that stops what it stands for ends in a stop button, a
// square on a dark ground. Its row is as wide as the chip, so the button is
// at the far edge of every such chip and what is stopped at the near one.
function chip(styleClass, children, onClick, stops = false) {
    const box = new St.BoxLayout({
        style_class: 'kelp-chip-box',
        x_expand: stops,
        x_align: stops ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });
    for (const child of children)
        box.add_child(child);
    if (stops) {
        box.add_child(new St.Bin({
            style_class: 'kelp-chip-stop',
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Widget({style_class: 'kelp-chip-stop-mark'}),
        }));
    }
    const button = new St.Button({
        style_class: `kelp-chip ${styleClass}${stops ? ' kelp-chip-stops' : ''}`,
        child: box,
        reactive: !!onClick,
        can_focus: !!onClick,
        track_hover: !!onClick,
        clip_to_allocation: true,
        visible: false,
    });
    if (onClick) {
        button.connect('clicked', onClick);
        // The pointing hand over a chip that a click acts on, the arrow
        // over one that only shows something.
        button.set_cursor_type(Clutter.CursorType.POINTER);
    }
    return button;
}

// The chips of the privacy card, in lines that are filled from edge to edge.
// A chip is as wide as what is in it and the chips of a line share the room
// that is left, so one chip is as wide as the card and two are half of it
// each. In a column (the collapsed sidebar) each chip is a line.
//
// When the chips that are shown change, every chip goes from the place it
// is drawn at to its new one over CHIP_MS, and the box from its height to
// the new one. A chip that comes grows from the edge of the chip before it
// and fades in, or from the lower edge of the box when it starts a line. A
// chip that goes does the reverse.
const ChipBox = GObject.registerClass({
    Properties: {
        'progress': GObject.ParamSpec.double('progress', 'progress', 'progress',
            GObject.ParamFlags.READWRITE, 0, 1, 1),
    },
}, class KelpChipBox extends St.Widget {
    _init(spacing) {
        super._init({style_class: 'kelp-privacy', x_expand: true, clip_to_allocation: true});
        this._spacing = spacing;
        this._column = false;
        this._shown = new Set();
        this._from = null;   // while the chips move: {boxes, opacity, height}
        this._progress = 1;
    }

    get progress() {
        return this._progress ?? 1;
    }

    set progress(value) {
        if (value === this._progress)
            return;
        this._progress = value;
        for (const child of this.get_children()) {
            const from = this._from?.opacity.get(child) ?? 0;
            const to = this._shown.has(child) ? 255 : 0;
            child.opacity = Math.round(from + (to - from) * value);
        }
        this.notify('progress');
        this.queue_relayout();
    }

    set column(column) {
        this._column = column;
        this._settle();
    }

    /** chips: the children that are shown from now on. */
    setShown(chips, animate) {
        const next = new Set(chips);
        if (next.size === this._shown.size && chips.every(c => this._shown.has(c)))
            return;
        // What is drawn now, also in the middle of an earlier change.
        const drawn = this.get_children().filter(c => c.visible && c.has_allocation());
        const from = {
            boxes: new Map(drawn.map(c => {
                const b = c.get_allocation_box();
                return [c, [b.x1, b.y1, b.x2, b.y2]];
            })),
            opacity: new Map(drawn.map(c => [c, c.opacity])),
            height: this.has_allocation() ? this.get_allocation_box().get_height() : 0,
        };
        this._restarting = true;
        this.remove_transition('progress');
        this._restarting = false;
        animate &&= this.mapped && this.has_allocation() && St.Settings.get().enable_animations;
        this._shown = next;
        if (!animate) {
            this._settle();
            return;
        }
        this._from = from;
        for (const child of chips) {
            if (!child.visible) {
                child.opacity = 0;
                child.show();
            }
        }
        this._progress = 0;
        this.ease_property('progress', 1, {
            duration: CHIP_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onStopped: () => {
                if (!this._restarting)
                    this._settle();
            },
        });
    }

    /** The chips are where they stay. */
    _settle() {
        this._from = null;
        this._progress = 1;
        for (const child of this.get_children()) {
            child.visible = this._shown.has(child);
            child.opacity = 255;
        }
        this.queue_relayout();
    }

    /**
     * The places of the shown chips in a box of this width, from its top
     * left corner: [Map chip -> [x1, y1, x2, y2], height].
     */
    _place(width) {
        const lines = [];
        let line = null, used = 0;
        for (const child of this.get_children()) {
            if (!this._shown.has(child))
                continue;
            const [, w] = child.get_preferred_width(-1);
            const [, h] = child.get_preferred_height(-1);
            if (line && !this._column && used + this._spacing + w <= width) {
                used += this._spacing;
            } else {
                line = [];
                lines.push(line);
                used = 0;
            }
            used += w;
            line.push({child, w, h});
        }
        const boxes = new Map();
        let y = 0;
        lines.forEach((chips, i) => {
            y += i > 0 ? this._spacing : 0;
            const height = Math.max(...chips.map(c => c.h));
            const taken = chips.reduce((sum, c) => sum + c.w, 0) + (chips.length - 1) * this._spacing;
            const more = Math.max(0, width - taken) / chips.length;
            let x = 0;
            for (const c of chips) {
                boxes.set(c.child, [x, y, x + c.w + more, y + height]);
                x += c.w + more + this._spacing;
            }
            y += height;
        });
        return [boxes, y];
    }

    /**
     * Where a chip that comes starts, or one that goes ends: with no width
     * at the right edge of the chip before it on its line, or with no
     * height on the lower edge of the other arrangement when that has no
     * line there.
     *
     * box: the chip's own place. others: the places of the other
     * arrangement. bottom: its lower edge.
     */
    _closed(child, box, others, bottom) {
        if (box[1] >= bottom)
            return [box[0], bottom, box[2], bottom];
        let x = 0;
        for (let before = child.get_previous_sibling(); before; before = before.get_previous_sibling()) {
            const other = others.get(before);
            if (other && other[1] < box[3] && other[3] > box[1]) {
                x = other[2];
                break;
            }
        }
        x = Math.max(box[0], Math.min(x, box[2]));
        return [x, box[1], x, box[3]];
    }

    vfunc_get_preferred_width(_forHeight) {
        let min = 0, nat = 0;
        for (const child of this.get_children()) {
            if (!this._shown.has(child))
                continue;
            const [, width] = child.get_preferred_width(-1);
            min = Math.max(min, width);
            nat = this._column ? min : nat + width + (nat > 0 ? this._spacing : 0);
        }
        return this.get_theme_node().adjust_preferred_width(min, nat);
    }

    vfunc_get_preferred_height(forWidth) {
        const node = this.get_theme_node();
        const [, height] = this._place(forWidth < 0 ? Infinity : node.adjust_for_width(forWidth));
        const [, full] = node.adjust_preferred_height(height, height);
        const from = this._from;
        // Not rounded: the card over it is placed from this height.
        const now = from ? from.height + (full - from.height) * this.progress : full;
        return [now, now];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const node = this.get_theme_node();
        const content = node.get_content_box(box);
        // Relative to this actor.
        const [left, top] = [content.x1 - box.x1, content.y1 - box.y1];
        const [placed, height] = this._place(content.x2 - content.x1);
        const target = new Map([...placed].map(([c, b]) =>
            [c, [b[0] + left, b[1] + top, b[2] + left, b[3] + top]]));
        const from = this._from;
        const p = this.progress;
        for (const child of this.get_children()) {
            if (!child.visible)
                continue;
            let to = target.get(child) ?? null;
            let start = from?.boxes.get(child) ?? null;
            if (from && !to && start)
                to = this._closed(child, start, target, top + height);
            else if (from && to && !start)
                start = this._closed(child, to, from.boxes, from.height - top);
            if (!to)
                continue;
            const at = start ? to.map((v, i) => start[i] + (v - start[i]) * p) : to;
            child.allocate(new Clutter.ActorBox({
                x1: Math.round(at[0]), y1: Math.round(at[1]),
                x2: Math.round(at[2]), y2: Math.round(at[3]),
            }));
        }
    }
});

// What is recorded, shared or listened to now (lib/privacy.js), one chip
// each: the screen recording with its time, a screen that is shared, the
// microphone, a camera. A click stops the recording, stops the sharing, or
// mutes the microphone. The card is there only while one of them is.
class PrivacyCard {
    constructor(sidebar) {
        this._privacy = sidebar.privacy;
        const icon = name => new St.Icon({
            icon_name: name, style_class: 'kelp-icon', y_align: Clutter.ActorAlign.CENTER,
        });

        this._time = new St.Label({
            style_class: 'kelp-chip-time', y_align: Clutter.ActorAlign.CENTER,
        });
        // The whole time or none of it while a chip opens.
        this._time.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._record = chip('kelp-chip-record', [this._time],
            () => this._privacy.stopRecording(), true);
        this._record.accessible_name = 'Stop recording';
        this._cast = chip('kelp-chip-cast', [icon('screen-shared-symbolic')],
            () => this._privacy.stopSharing(), true);
        this._cast.accessible_name = 'Stop sharing the screen';
        // The microphone chip shows what the microphone is, and under the
        // pointer what a click makes of it: the crossed microphone over one
        // that listens, the plain one over a muted one. After a click it
        // shows the new state until the pointer has left.
        this._micOn = icon('audio-input-microphone-symbolic');
        this._micOff = icon('microphone-disabled-symbolic');
        this._micOff.opacity = 0;
        const mic = new St.Widget({
            layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER,
        });
        mic.add_child(this._micOn);
        mic.add_child(this._micOff);
        this._mic = chip('kelp-chip-mic', [mic], () => {
            this._micClicked = this._mic.hover;
            this._privacy.toggleMicrophone();
        });
        this._mic.connect('notify::hover', () => {
            if (!this._mic.hover)
                this._micClicked = false;
            this._syncMic(true);
        });
        this._camera = chip('kelp-chip-camera', [icon('camera-web-symbolic')], null);
        this._camera.accessible_name = 'Camera in use';

        this._chips = new ChipBox(4 * scaleFactor());
        for (const child of [this._record, this._cast, this._mic, this._camera])
            this._chips.add_child(child);
        // As in the system card: the padding is on the box of the chips,
        // which is cut off at the border of the card while it closes.
        const surface = new St.Bin({
            style_class: 'kelp-card kelp-card-cut',
            child: new FullHeight(this._chips),
        });
        this.actor = sidebar.backdrop.wrap(surface, '', {x_expand: true, visible: false});
        this.slot = new CardSlot(this.actor);
        this._shown = false;

        this._privacy.onChanged(() => this._sync());
        this._sync();
    }

    _sync() {
        if (!this._chips)
            return;
        const p = this._privacy;
        const any = p.recording || p.sharing > 0 || !!p.microphone || p.camera;
        if (!any) {
            // The chips stay as they are while the card closes.
            this._shown = false;
            this.slot.setShown(false);
            return;
        }
        // A card that is hidden, or on its way there, gets its chips in
        // one frame: it is the card that opens.
        const animate = this._shown && this.actor.mapped;
        const seconds = p.recordingSeconds;
        const pad = n => String(n).padStart(2, '0');
        const [h, m] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60];
        if (p.recording)
            this._time.text = `${h > 0 ? `${h}:${pad(m)}` : m}:${pad(seconds % 60)}`;
        if (p.microphone)
            this._syncMic(animate);
        if (p.microphone === 'muted')
            this._mic.add_style_class_name('muted');
        else if (p.microphone)
            this._mic.remove_style_class_name('muted');
        const shown = [];
        if (p.recording)
            shown.push(this._record);
        if (p.sharing > 0)
            shown.push(this._cast);
        if (p.microphone)
            shown.push(this._mic);
        if (p.camera)
            shown.push(this._camera);
        this._chips.setShown(shown, animate);
        this._shown = true;
        this.slot.setShown(true);
    }

    _syncMic(animate) {
        const muted = this._privacy.microphone === 'muted';
        const crossed = muted !== (this._mic.hover && !this._micClicked);
        const ease = (actor, shown) => actor.ease({
            opacity: shown ? 255 : 0,
            duration: animate ? HOVER_MS : 0,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        ease(this._micOn, !crossed);
        ease(this._micOff, crossed);
        this._mic.accessible_name = muted ? 'Unmute the microphone' : 'Mute the microphone';
    }

    setCollapsed(collapsed) {
        // The collapsed card has room for one thing in a chip: the stop
        // button of the recording, the icon of the sharing.
        this._time.visible = !collapsed;
        this._cast.child.last_child.visible = !collapsed;
        for (const stops of [this._record, this._cast]) {
            stops.child.x_align = collapsed
                ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.FILL;
        }
        this._chips.column = collapsed;
    }

    destroy() {
        this._chips = null;
    }
}

// On mains power and not charging, the battery counts as full from this
// charge, percent.
const BATTERY_FULL_PERCENT = 95;

// The status row is filled up to this many places. An icon is one place, the
// battery icon with its time is two.
const STATUS_PLACES = 4;
// ms: the icons of the status row slide to their new places when one comes
// or goes, and one that comes grows in.
const STATUS_MOVE_MS = 200;

// Icons that can fill the status row, by their name in sidebar.statusFill.
// Each follows a toggle of quick settings. The shell has an icon of its own
// for each, shown only in one state: the power mode while it is not
// "balanced", Bluetooth while a device is connected, night light while the
// screen is tinted. These show the state the rest of the time.
const STATUS_FILLS = {
    powerMode: {
        indicator: '_powerProfiles',
        iconName: toggle => toggle.iconName,
        dim: () => false,
    },
    bluetooth: {
        indicator: '_bluetooth',
        iconName: toggle => toggle.checked
            ? 'bluetooth-active-symbolic' : 'bluetooth-disabled-symbolic',
        dim: toggle => !toggle.checked,
    },
    nightLight: {
        indicator: '_nightLight',
        iconName: toggle => toggle.iconName,
        dim: toggle => !toggle.checked,
    },
};

class ControlsCard {
    /** background: the row of the background apps before a lock, see TrayRow.state. */
    constructor(sidebar, background = null) {
        this._sidebar = sidebar;

        // The top bar's status icons (network, sound, battery, microphone in
        // use, ...) are moved here while the extension is enabled.
        this._qs = Main.panel.statusArea.quickSettings ?? null;
        this._indicators = this._qs?._indicators ?? null;
        this._statusBox = new St.BoxLayout({
            style_class: 'kelp-status-box',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._status = new St.Button({
            style_class: 'kelp-row-button kelp-status',
            child: this._statusBox,
            x_expand: true,
            can_focus: true,
        });
        if (this._indicators) {
            this._indicatorsParent = this._indicators.get_parent();
            this._indicatorsParent?.remove_child(this._indicators);
            this._indicators.x_align = Clutter.ActorAlign.CENTER;
            this._statusBox.add_child(this._indicators);
        } else {
            this._statusBox.add_child(new St.Icon({
                icon_name: 'applications-system-symbolic', style_class: 'kelp-icon',
            }));
        }
        this._status.connect('clicked', () => this.toggleControlCenter());

        // The icons that fill the row, see _syncStatus().
        this._fills = new Map();
        for (const [name, kind] of Object.entries(STATUS_FILLS)) {
            const icon = new St.Icon({
                style_class: 'system-status-icon', visible: false, x_align: Clutter.ActorAlign.CENTER,
            });
            this._statusBox.add_child(icon);
            this._fills.set(name, {...kind, icon, toggle: null, own: null});
        }

        // The battery: its icon, then the time until it is empty, or full
        // while it charges. The two are one group and the last thing in the
        // row, so no other icon comes between them. The icon is the shell's
        // own, moved out of the status icons. Until the shell has made it,
        // an icon made here stands in.
        this._batteryBox = new St.BoxLayout({
            style_class: 'kelp-battery',
            x_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._batteryFallback = new St.Icon({
            style_class: 'system-status-icon', x_align: Clutter.ActorAlign.CENTER,
        });
        this._batteryTime = new St.Label({
            style_class: 'kelp-battery-time',
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._batteryBox.add_child(this._batteryFallback);
        this._batteryBox.add_child(this._batteryTime);
        this._statusBox.add_child(this._batteryBox);
        this._batteryBox.connect('notify::visible', () => this._syncStatus());
        // A phone's hotspot shows its icon in place of the Wi-Fi bars.
        this._hotspots = new Hotspots();
        this._batteryTime.connect('notify::visible', () => this._syncStatus());
        this._batteryIcon = null;
        // The shell makes its icons after its own startup, so they are
        // looked for again whenever one is added.
        this._watched = new Set();
        this._shownIcons = null;
        this._statusFrom = null;
        this._statusPaintId = 0;
        this._status.connect('notify::mapped', () => this._iconsWillMove());
        this._indicators?.connectObject('child-added', () => {
            this._bindBatteryIcon();
            this._watchIndicators();
        }, this);
        this._bindBatteryIcon();

        this._cancellable = new Gio.Cancellable();
        const watch = (path, iface, set) => Gio.DBusProxy.new_for_bus(
            Gio.BusType.SYSTEM, Gio.DBusProxyFlags.NONE, null,
            'org.freedesktop.UPower', path, iface, this._cancellable, (_source, result) => {
                let proxy;
                try {
                    proxy = Gio.DBusProxy.new_for_bus_finish(result);
                } catch {
                    return;
                }
                set(proxy);
                proxy.connectObject(
                    'g-properties-changed', () => this._syncBattery(), this._batteryTime);
                this._syncBattery();
            });
        watch('/org/freedesktop/UPower/devices/DisplayDevice', 'org.freedesktop.UPower.Device',
            proxy => (this._battery = proxy));
        // OnBattery: whether the machine runs on the battery.
        watch('/org/freedesktop/UPower', 'org.freedesktop.UPower',
            proxy => (this._upower = proxy));

        // The volume row has a speaker icon of its own, which mutes on a
        // click. The shell's speaker icon among the status icons is shown
        // only while that row is hidden.
        this._volume = new VolumeRow(sidebar);
        this._volume.actor.connect('notify::visible', () => this._syncStatus());
        // The system controls, in place of the shell's quick settings.
        this._center = new ControlCenter(sidebar, this._volume.output, this._volume);
        this._background = new TrayRow(sidebar, background);
        // After the battery group and the volume row exist: the count of
        // the places looks at both.
        this._fillTries = 0;
        this._bindFills();
        this._watchIndicators();

        this._search = iconButton('system-search-symbolic', '', () => sidebar.launcher?.toggle());
        this._collapse = iconButton('sidebar-show-symbolic', '', () => sidebar.toggleCollapsed());
        this._overview = iconButton('view-grid-symbolic', '', () => sidebar.overview?.toggle());
        this._buttons = new St.BoxLayout({style_class: 'kelp-control-buttons', x_expand: true});
        // The collapse button is at the bottom left of the card: first in
        // the row here, last in the column of the collapsed sidebar, see
        // setCollapsed(). The overview button is between it and search.
        this._buttons.add_child(this._collapse);
        this._buttons.add_child(this._overview);
        this._buttons.add_child(this._search);

        const surface = new St.BoxLayout({
            style_class: 'kelp-card kelp-controls',
            orientation: VERTICAL,
        });
        // The status row and the row of the background apps, which has
        // its spacing in itself, in a box with none.
        const head = new St.BoxLayout({orientation: VERTICAL, x_expand: true});
        // The apps and drives stand beside the status icons while they fit.
        this._top = new St.BoxLayout({x_expand: true});
        this._top.add_child(this._status);
        this._top.add_child(this._background.inline);
        this._background.inline.connect('notify::visible', () => this._syncTop());
        this._syncTop();
        head.add_child(this._top);
        head.add_child(this._background.actor);
        surface.add_child(head);
        surface.add_child(this._volume.actor);
        surface.add_child(this._buttons);
        this.actor = sidebar.backdrop.wrap(surface, '', {x_expand: true});
    }

    /**
     * Connect each fill icon to its toggle in quick settings. The shell
     * makes the toggles after its own startup, so this is tried again for a
     * while.
     */
    _bindFills() {
        this._fillId = 0;
        for (const fill of this._fills.values()) {
            if (fill.toggle)
                continue;
            const indicator = this._qs?.[fill.indicator] ?? null;
            const toggle = indicator?.quickSettingsItems?.[0] ?? null;
            if (!toggle)
                continue;
            fill.toggle = toggle;
            fill.own = indicator._indicator ?? null;
            toggle.connectObject(
                'notify::checked', () => this._syncStatus(),
                'notify::visible', () => this._syncStatus(),
                'notify::icon-name', () => this._syncStatus(), fill.icon);
        }
        this._syncStatus();
        if ([...this._fills.values()].some(f => !f.toggle) && ++this._fillTries <= 10) {
            this._fillId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
                this._bindFills();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    /**
     * Follow every status icon of the shell: each one that is shown or
     * hidden changes how many places of the row are taken.
     */
    _watchIndicators() {
        for (const box of this._indicators?.get_children() ?? []) {
            if (this._watched.has(box))
                continue;
            this._watched.add(box);
            box.connectObject('notify::visible', () => this._syncStatus(), this);
            // One box can hold several icons: the network one has a second
            // for a VPN.
            for (const icon of box.get_children())
                icon.connectObject('notify::visible', () => this._syncStatus(), this);
        }
        this._syncStatus();
    }

    /** The names in sidebar.statusFill that are known, in their order. */
    _fillOrder() {
        const list = this._sidebar.config.values.sidebar.statusFill;
        return Array.isArray(list) ? list.filter(name => this._fills.has(name)) : [];
    }

    /**
     * Which icons the row shows.
     *
     * The shell's own icons are always shown: each says that something is
     * the case now (the network, a connected Bluetooth device, a microphone
     * or camera in use, a power mode other than "balanced"). So is the
     * battery. Four of the shell's icons are not: the speaker while the
     * volume row is shown, night light unless sidebar.statusFill names it,
     * and the microphone and the camera, which the privacy card shows.
     *
     * While those take less than STATUS_PLACES places, the icons of
     * sidebar.statusFill are added in their order until the places are
     * taken. On battery the time takes a place, so fewer are added than on
     * mains power with a full battery, and the row keeps about its width.
     * The collapsed sidebar adds none: its icons stand in a column, where
     * each is a row of its own and the column has no width to keep.
     */
    _syncStatus() {
        this._iconsWillMove();
        if (this._syncing || !this._fills)
            return;
        this._syncing = true;
        const order = this._fillOrder();
        // The shell shows each of its icon boxes whenever one of the icons
        // in it is shown, so the result is set again each time the shell
        // changes it.
        const shown = {
            _volumeOutput: !this._volume?.actor.visible,
            _nightLight: order.includes('nightLight'),
            _volumeInput: false,
            _camera: false,
        };
        for (const [name, wanted] of Object.entries(shown)) {
            const box = this._qs?.[name] ?? null;
            if (!box)
                continue;
            const visible = wanted && box.get_children().some(c => c.visible);
            if (box.visible !== visible)
                box.visible = visible;
        }

        let places = 0;
        for (const box of this._indicators?.get_children() ?? []) {
            if (box.visible)
                places += Math.max(1, box.get_children().filter(c => c.visible).length);
        }
        if (this._batteryBox.visible)
            places += this._batteryTime.visible ? 2 : 1;

        for (const [name, fill] of this._fills) {
            const {toggle, own, icon} = fill;
            const able = !!toggle && order.includes(name) && toggle.visible && !own?.visible;
            if (able) {
                icon.icon_name = fill.iconName(toggle);
                icon.opacity = fill.dim(toggle) ? 110 : 255;
            }
            fill.able = able;
            icon.visible = false;
        }
        // In the order of the list, which is also their order in the row.
        let index = this._statusBox.get_children().indexOf(this._batteryBox) - this._fills.size;
        for (const name of order) {
            const fill = this._fills.get(name);
            this._statusBox.set_child_at_index(fill.icon, index++);
            if (fill.able && !this._collapsed && places < STATUS_PLACES) {
                fill.icon.visible = true;
                places++;
            }
        }
        this._syncing = false;
        // The battery's time takes the width of the rest.
        this._background?.setRoom(this._batteryBox.visible && this._batteryTime.visible ? 0 : ROW_PLACES - places);
    }

    /** Beside the apps and drives, the status icons are only as wide as they are. */
    _syncTop() {
        const beside = this._background.inline.visible;
        this._status.x_expand = !beside;
        if (beside)
            this._status.add_style_class_name('beside');
        else
            this._status.remove_style_class_name('beside');
        this._top.x_align = beside ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.FILL;
    }

    /** The config has changed. */
    sync() {
        this._syncStatus();
    }

    /** Each icon the status row shows, the shell's one by one. */
    _icons() {
        const icons = [];
        for (const child of this._statusBox.get_children()) {
            if (child === this._indicators)
                icons.push(...child.get_children().filter(box => box.visible));
            else if (child.visible)
                icons.push(child);
        }
        return icons;
    }

    /** The x of icon in the status button, from the allocations. */
    _iconX(icon) {
        let x = icon.get_allocation_box().x1;
        for (let parent = icon.get_parent(); parent && parent !== this._status; parent = parent.get_parent())
            x += parent.get_allocation_box().x1;
        return x;
    }

    /**
     * Icons of the status row are about to be shown or hidden. Their
     * allocations are still the old ones until the next layout, so the
     * places of the icons that were shown are read now; before the next
     * frame is painted, each one moves from there to its new place and the
     * new ones grow in, so the row changes width over STATUS_MOVE_MS.
     */
    _iconsWillMove() {
        if (this._statusPaintId)
            return;
        if (!this._status.mapped) {
            this._shownIcons = null;
            return;
        }
        // Only icons still in the row: one the shell has taken out may be destroyed.
        const children = new Set([...this._statusBox.get_children(), ...this._indicators?.get_children() ?? []]);
        this._statusFrom = this._shownIcons
            ? new Map([...this._shownIcons].filter(i => children.has(i)).map(i => [i, this._iconX(i) + i.translation_x]))
            : null;
        this._statusPaintId = global.stage.connect('before-paint', () => {
            global.stage.disconnect(this._statusPaintId);
            this._statusPaintId = 0;
            const from = this._statusFrom;
            this._statusFrom = null;
            const icons = this._icons();
            this._shownIcons = new Set(icons);
            if (!from)
                return;
            for (const icon of icons) {
                if (from.has(icon)) {
                    const dx = from.get(icon) - this._iconX(icon);
                    if (Math.abs(dx) < 0.5)
                        continue;
                    icon.remove_transition('translation-x');
                    icon.translation_x = dx;
                    icon.ease({translation_x: 0, duration: STATUS_MOVE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
                } else {
                    // The dim fills keep their own opacity: only the size grows.
                    icon.set_pivot_point(0.5, 0.5);
                    icon.remove_transition('scale-x');
                    icon.remove_transition('scale-y');
                    icon.set_scale(0.4, 0.4);
                    icon.ease({scale_x: 1, scale_y: 1, duration: STATUS_MOVE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
                }
            }
        });
    }

    get backgroundState() {
        return this._background.state;
    }

    rehearseOutputs() {
        return this._volume.rehearse();
    }

    /** Open or close Control Center, level with this card. */
    toggleControlCenter() {
        this._center.toggle(this.actor);
    }

    rehearseControlCenter() {
        return this._center.rehearse(this.actor);
    }

    rehearseBackground() {
        return this._background.rehearse();
    }

    /**
     * Move the shell's battery icon in front of the time. The shell makes
     * it after its own startup, so this runs again whenever a status icon
     * is added.
     */
    _bindBatteryIcon() {
        const icon = this._qs?._system ?? null;
        if (!icon || this._batteryIcon || icon.get_parent() !== this._indicators)
            return;
        this._batteryIcon = icon;
        this._indicators.remove_child(icon);
        // In the middle of the group, for the collapsed sidebar, where the
        // time is under the icon and wider than it.
        icon.x_align = Clutter.ActorAlign.CENTER;
        // The icon is the shell's own, and keeps an offset it was given
        // across reloads of kelpshell.
        icon.translation_x = 0;
        this._batteryBox.insert_child_at_index(icon, 0);
        this._batteryFallback.hide();
    }

    _syncBattery() {
        if (!this._battery)
            return;
        const get = name => this._battery.get_cached_property(name)?.deepUnpack() ?? 0;
        // UPower device states: 1 charging, 2 discharging, 4 fully charged.
        const state = get('State');
        const percent = get('Percentage');
        const onBattery =
            this._upower?.get_cached_property('OnBattery')?.deepUnpack() ?? state === 2;
        // Plugged in and full: the icon alone, there is no time to wait
        // for. Some machines report a full battery on mains power as
        // discharging, at a rate near zero, so the state alone does not
        // tell.
        const full = !onBattery &&
            (state === 4 || (state !== 1 && percent >= BATTERY_FULL_PERCENT));
        this._batteryBox.visible = !!get('IsPresent');

        const level = Math.round(percent / 10) * 10;
        this._batteryFallback.icon_name =
            `battery-level-${level}${state === 1 ? '-charging' : ''}-symbolic`;

        // On mains power and not charging there is no time to show. The
        // time to empty UPower gives then is months long.
        let seconds = 0;
        if (full)
            seconds = 0;
        else if (state === 1)
            seconds = Number(get('TimeToFull'));
        else if (state === 2 && onBattery)
            seconds = Number(get('TimeToEmpty'));
        this._batteryTime.visible = seconds > 0;
        if (seconds <= 0)
            return;
        const minutes = Math.round(seconds / 60);
        const h = Math.floor(minutes / 60);
        const m = minutes % 60;
        this._batteryTime.text = h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
    }

    /** The icons are read where they are, see Sidebar._applyCollapsed. */
    beforeCollapse() {
        this._iconsWillMove();
    }

    setCollapsed(collapsed) {
        const orientation = collapsed ? VERTICAL : HORIZONTAL;
        this._collapsed = collapsed;
        this._syncStatus();
        this._buttons.orientation = orientation;
        this._buttons.set_child_at_index(this._collapse, collapsed ? 2 : 0);
        this._buttons.set_child_at_index(this._search, collapsed ? 0 : 2);
        this._statusBox.orientation = orientation;
        this._batteryBox.orientation = orientation;
        // Collapsed, the column and the battery group are as wide as the
        // card, so each icon is centred in the same width. As wide as their
        // widest child, the time, each was centred on its own and rounded
        // to a whole px at a scale of 2, and the icons could stand 1 px
        // apart, by how wide the time was.
        // St.Bin, the button, gives its child the whole width only with
        // x_expand as well as FILL.
        const across = collapsed ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER;
        this._statusBox.x_align = across;
        this._statusBox.x_expand = collapsed;
        this._batteryBox.x_align = across;
        this._batteryBox.x_expand = collapsed;
        if (this._indicators)
            this._indicators.orientation = orientation;
        this._volume.setCollapsed(collapsed);
        this._background.setCollapsed(collapsed);
    }

    destroy() {
        if (this._statusPaintId)
            global.stage.disconnect(this._statusPaintId);
        this._statusPaintId = 0;
        if (this._fillId)
            GLib.source_remove(this._fillId);
        this._fillId = 0;
        this._cancellable.cancel();
        this._hotspots.destroy();
        this._indicators?.disconnectObject(this);
        for (const box of this._watched) {
            box.disconnectObject(this);
            for (const icon of box.get_children())
                icon.disconnectObject(this);
        }
        this._watched.clear();
        this._fills = null;
        // The ones the row hid are shown again as the shell shows them.
        for (const name of ['_volumeOutput', '_nightLight', '_volumeInput', '_camera']) {
            const box = this._qs?.[name] ?? null;
            if (box)
                box.visible = box.get_children().some(c => c.visible);
        }
        this._center.destroy();
        this._volume.destroy();
        this._background.destroy();
        // Give the status icons back before the card is destroyed.
        if (this._batteryIcon) {
            this._batteryBox.remove_child(this._batteryIcon);
            this._batteryIcon.x_align = Clutter.ActorAlign.FILL;
            this._indicators.add_child(this._batteryIcon);
            this._batteryIcon = null;
        }
        if (this._indicators) {
            this._statusBox.remove_child(this._indicators);
            this._indicators.orientation = HORIZONTAL;
            this._indicators.x_align = Clutter.ActorAlign.FILL;
            this._indicatorsParent?.add_child(this._indicators);
        }
    }
}

/**
 * The icon of an output device that is not the machine's own speakers:
 * headphones, a headset, a display, or speakers on Bluetooth, the network
 * or USB. null for the machine's own speakers and for a device of no known
 * kind, where the icon shows the volume instead.
 *
 * libgvc names a device's icon after the kind of its port: audio-headphones,
 * audio-headset, video-display, audio-speakers (with -bluetooth for a
 * Bluetooth one), audio-card for the rest. The laptop's speakers are
 * audio-speakers too. Their stream is the one of a sound card
 * (audio-card-analog), which tells them from speakers that are a device of
 * their own.
 */
// ms the icon of the output row waits for its device to settle, see
// VolumeRow._showIcon().
const ICON_SETTLE_MS = 300;

function outputKindIcon(device, stream, pods = null) {
    if (pods)
        return airpodsIcon(pods);
    const name = device?.icon_name ?? '';
    const factor = stream?.form_factor ?? '';
    const port = stream && stream.get_ports().length > 0
        ? stream.get_port()?.port.toLowerCase() ?? '' : '';
    if (name.startsWith('audio-headset') || factor === 'headset')
        return 'audio-headset-symbolic';
    if (name.startsWith('audio-headphones') || factor === 'headphone' || port.includes('headphone'))
        return 'audio-headphones-symbolic';
    if (name.startsWith('video-display') || port.includes('hdmi'))
        return 'video-display-symbolic';
    if (name.startsWith('tv') || factor === 'tv')
        return 'tv-symbolic';
    const own = stream?.icon_name ?? '';
    if (name.startsWith('audio-speakers') && (!own.startsWith('audio-card') || own.includes('usb')))
        return 'audio-speakers-symbolic';
    return null;
}

/**
 * The device of a stream, or null. A headset that changes between music and
 * calls has another port, and libgvc keeps the ports the stream had: its
 * lookup of a stream with a port that is not one of them crashes the shell.
 */
function deviceOf(control, stream) {
    if (stream.get_ports().length > 0 && !stream.get_port())
        return null;
    return control.lookup_device_from_stream(stream);
}

/**
 * The AirPods whose audio is connected that a device or its stream stands
 * for, or null. Their control channel opens a moment after the audio, so
 * the output is known as AirPods before it: their icon from the first
 * frame, no headphones icon until the channel is open.
 */
function airpodsOf(airpods, device, stream) {
    if (!airpods || !(device || stream))
        return null;
    const name = stream?.get_name();
    const description = device?.get_description();
    return airpods.all.filter(pods => pods.connected || pods.open).reverse()
        .find(pods => isOutputOf(pods.address, name) || description === pods.name) ?? null;
}

/**
 * Whether an output is the hands-free profile of a Bluetooth headset: the
 * sound of a call, in mono. Not a choice of its own here: a call takes it
 * by itself.
 */
function isHandsFree(device) {
    return /-hf-|headset-head-unit/.test(device.get_port() ?? '');
}

/** The icon of a device in the output menu: its kind, also for the machine's own speakers. */
function outputGicon(device) {
    const parts = (device.icon_name || 'audio-card').split('-');
    const names = [];
    for (let n = parts.length; n >= 2; n--)
        names.push(`${parts.slice(0, n).join('-')}-symbolic`);
    names.push('audio-card-symbolic');
    return Gio.ThemedIcon.new_from_names(names);
}

/**
 * The name of a device in the output menu, and what tells it from another
 * of the same name. libgvc gives the port ("Speakers") and where it is
 * ("Ryzen HD Audio Controller"). For a Bluetooth device the port says
 * little ("Speaker") and the second is the device's name, so that comes
 * first.
 */
function outputNames(device, stream) {
    const {description, origin} = device;
    if (origin && (device.icon_name ?? '').includes('bluetooth'))
        return [origin, 'Bluetooth'];
    if (!origin && (stream?.name ?? '').startsWith('raop_sink'))
        return [description, 'AirPlay'];
    return [description, origin ?? ''];
}

/**
 * The output devices, shown next to the sidebar on a secondary click on the
 * speaker icon. A click on one makes it the output.
 */
class OutputMenu extends SideMenu {
    constructor(sidebar, control) {
        super(sidebar, 'kelp-output-menu');
        this._control = control;
        // AirPods (lib/airpods.js) are not shown anywhere else, as on macOS:
        // their row here has their battery, and connected ones have their
        // listening modes and a row for their settings under it. When they
        // connect a popup shows their battery for a few seconds.
        this._airpods = sidebar.airpods;
        this._settings = new AirPodsMenu(sidebar);
        this._airpodsId = this._airpods?.connect('changed', () => {
            const pods = this._settings.pods;
            this._settings.sync(pods?.open ? pods : null);
            // After the click that changed a mode: its row is in the rows.
            if (!this._rebuildId) {
                this._rebuildId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this._rebuildId = 0;
                    // A slider that is dragged would be taken from under
                    // the pointer: the rows follow once it is let go.
                    // It is in the group of the AirPods, under the list.
                    const all = actor => actor.get_children().flatMap(c => [c, ...all(c)]);
                    const held = [...this._hosts].flatMap(m => all(m._list)).find(c => c.held);
                    if (held)
                        held.connectObject('drag-end', () => this._rebuildAll(), this);
                    else
                        this._rebuildAll();
                    return GLib.SOURCE_REMOVE;
                });
            }
        }) ?? 0;

        // The ids of the devices. libgvc has no list of them, only a signal
        // for each one that comes and goes. Those that were there before
        // this was made are read in open(), see _known().
        this._ids = new Set();
        // The menus that show the devices: this one, and the sound page of
        // Control Center (lib/control.js) while it is shown.
        this._hosts = new Set([this]);
        // The AirPods whose settings are shown under their row, by address.
        this._opened = new Set();
        // The Reveal each opened group is in, by the same key, and the key
        // of the group that is opening while the menu fills.
        this._reveals = new Map();
        this._opening = null;
        // The › of each AirPods row, by the same key.
        this._disclosures = new Map();

        this._control.connectObject(
            'output-added', (_c, id) => {
                this._ids.add(id);
                this._rebuildAll();
            },
            'output-removed', (_c, id) => {
                this._ids.delete(id);
                this._rebuildAll();
            },
            'active-output-update', () => this._rebuildAll(),
            this);
    }

    destroy() {
        this._control.disconnectObject(this);
        if (this._rebuildId)
            GLib.source_remove(this._rebuildId);
        this._rebuildId = 0;
        if (this._airpodsId)
            this._airpods.disconnect(this._airpodsId);
        this._settings.destroy();
        super.destroy();
    }

    _rebuildAll() {
        for (const menu of this._hosts)
            menu._rebuild();
    }

    /**
     * The devices as a page of another menu (lib/menu.js), for the sound
     * row of Control Center: its rows follow the devices while it is shown.
     */
    page(title) {
        let host = null;
        return {
            title,
            enter: () => this._known(),
            fill: menu => {
                host = menu;
                this._hosts.add(menu);
                this.fillInto(menu);
            },
            leave: () => this._hosts.delete(host),
        };
    }

    /** The AirPods whose audio is connected that are this device, or null. */
    _podsOf(device, stream) {
        return airpodsOf(this._airpods, device, stream);
    }

    /**
     * Under the AirPods, as in the sound menu of macOS: their listening
     * modes, each with its glyph and the one in use checked, Conversation
     * Awareness, and a row for the rest of their settings. A choice leaves
     * the menu open.
     */
    /**
     * The settings of AirPods in a group of their own under their row, as
     * the Sound menu of macOS has them once their row is opened: the
     * listening modes, each with its glyph in a circle that is filled for
     * the one in use, Conversation Awareness, and a row for the rest of their settings. A
     * choice leaves the menu open.
     */
    _addAirPods(pods, menu, key, open = true) {
        const group = menuGroup();
        const reveal = new Reveal(group);
        menu._list.add_child(reveal);
        this._reveals.set(key, reveal);
        if (!open) {
            // Closed: drawn once out of sight, then hidden, so that it
            // opens at once (toggleOpen) and its rows are not chosen
            // with the keys.
            reveal.share = 0;
            reveal.prime(() => {
                if (!this._opened.has(key))
                    reveal.hide();
            });
        } else if (key === this._opening) {
            reveal.share = 0;
            // Once the rows that were just made have been drawn, so that
            // work is not a step of the animation.
            reveal.prime(() => reveal.ease_property('share', 1, {
                duration: DISCLOSURE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            }));
        }
        if (pods.mode !== null && pods.modes.length > 0) {
            group.add_child(menuHeading('Listening Mode'));
            for (const mode of pods.modes) {
                menu._add(menuRow({
                    icon: airpodsModeIcon(mode), title: AIRPODS_MODES[mode].name,
                    checked: mode === pods.mode, round: true,
                }), () => pods.setMode(mode), group);
            }
        }
        if (pods.settings.has(CONTROL.awareness)) {
            const on = pods.settings.get(CONTROL.awareness) === ON;
            menu._add(menuRow({
                icon: airpodsSymbol('kelp-airpods-conversation-symbolic'),
                title: 'Conversation Awareness', checked: on, round: true,
            }), () => pods.setControl(CONTROL.awareness, on ? OFF : ON), group);
        }
        const anchor = menu._anchor;
        menu._add(menuRow({title: `${pods.name} Settings…`, styleClass: 'kelp-row-more'}), () => {
            menu.close();
            this._settings.toggle(anchor, pods);
        }, group);
    }

    /**
     * Opened from the speaker icon, the AirPods that are the output have
     * their settings open under their row.
     */
    open(anchor) {
        if (!this.isOpen) {
            this._known();
            const control = this._control;
            const sink = control.get_state() === Gvc.MixerControlState.READY
                ? control.get_default_sink() : null;
            const device = sink ? deviceOf(control, sink) : null;
            const pods = device ? this._podsOf(device, sink) : null;
            if (pods && pods.source !== 'other')
                this._opened.add(pods.address ?? outputNames(device, sink)[0]);
        }
        super.open(anchor);
    }

    rehearse(anchor) {
        if (!this.isOpen)
            this._known();
        return super.rehearse(anchor);
    }

    /**
     * Add the devices that were there before this was made: those in the
     * shell's own menu, which has followed the signals since the shell
     * started, and the device of every stream. The shell's menu alone is
     * not enough: it has been seen empty while five streams were there.
     */
    _known() {
        const items = Main.panel.statusArea.quickSettings?._volumeOutput?._output?._deviceItems;
        for (const id of items?.keys() ?? [])
            this._ids.add(id);
        if (this._control.get_state() !== Gvc.MixerControlState.READY)
            return;
        for (const sink of this._control.get_sinks()) {
            const device = deviceOf(this._control, sink);
            if (device)
                this._ids.add(device.get_id());
        }
    }

    _fill() {
        this._list.destroy_all_children();
        this._rows = [];
        this._selected = -1;
        this.fillInto(this);
    }

    /**
     * Add a row for each device to menu, with the listening modes of
     * AirPods under theirs. A choice closes this menu; a page of another
     * one stays, with the check mark on the device chosen.
     */
    fillInto(menu) {
        if (menu === this && this._sidebar.collapsed && this.levelRow) {
            menu._list.add_child(this.levelRow());
            menu._list.add_child(menuSeparator());
        }
        menu._list.add_child(menuHeading('Output'));
        const control = this._control;
        const sink = control.get_state() === Gvc.MixerControlState.READY
            ? control.get_default_sink() : null;
        const active = sink ? deviceOf(control, sink)?.get_id() ?? -1 : -1;
        const ids = [...this._ids].sort((a, b) => a - b);
        for (const id of ids) {
            const device = control.lookup_output_id(id);
            if (!device || isHandsFree(device))
                continue;
            const stream = control.get_stream_from_device(device);
            const pods = this._podsOf(device, stream);
            let [name, origin] = outputNames(device, stream);
            // For AirPods the battery: the lowest of the parts that are worn.
            const worn = pods ? [pods.battery.headset, pods.battery.left, pods.battery.right]
                .filter(b => b).sort((x, y) => x.level - y.level) : [];
            if (worn.length > 0)
                origin = `${worn[0].level}%`;
            // AirPods have a › that opens their settings under them.
            const open = pods ? this._opened.has(pods.address ?? name) : false;
            let more = null;
            // The group opens from its row down and closes up into it, over
            // CARD_MS (Reveal), and the menu's height follows it.
            const toggleOpen = () => {
                const key = pods.address ?? name;
                const reveal = this._reveals.get(key);
                if (!this._opened.has(key)) {
                    this._opened.add(key);
                    // Made and drawn with the menu, hidden: it opens at
                    // once, with no rows to make first.
                    if (reveal && reveal.get_stage() !== null) {
                        this._disclosures.get(key)?.set(true, true);
                        reveal.remove_transition('share');
                        reveal.show();
                        reveal.ease_property('share', 1, {
                            duration: DISCLOSURE_MS,
                            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                        });
                        return;
                    }
                    this._opening = key;
                    menu._rebuild();
                    this._opening = null;
                    return;
                }
                if (!reveal || reveal.get_stage() === null) {
                    this._opened.delete(key);
                    menu._rebuild();
                    return;
                }
                this._disclosures.get(key)?.set(false, true);
                reveal.remove_transition('share');
                reveal.ease_property('share', 0, {
                    duration: DISCLOSURE_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    onStopped: finished => {
                        if (!finished)
                            return;
                        this._opened.delete(key);
                        reveal.hide();
                    },
                });
            };
            if (pods) {
                // An opening group's arrow turns down with it.
                const opening = this._opening === (pods.address ?? name);
                more = disclosure(open && !opening);
                if (opening)
                    more.set(true, true);
                more.actor.connect('clicked', toggleOpen);
                this._disclosures.set(pods.address ?? name, more);
            }
            const row = menuRow({
                icon: pods ? airpodsIcon(pods) : outputGicon(device),
                title: name, detail: origin || null, checked: id === active, round: true,
                end: more?.actor ?? null,
            });
            const run = () => {
                // AirPods in use: the row opens or closes their settings,
                // as the › does, as on macOS.
                if (pods && id === active && pods.source !== 'other') {
                    toggleOpen();
                    return;
                }
                if (menu === this)
                    this.close();
                const now = control.lookup_output_id(id);
                if (now)
                    control.change_output(now);
                // AirPods that play from another device come here, as on a Mac.
                if (pods?.source === 'other')
                    pods.claim();
            };
            menu._add(row, run);
            if (pods)
                this._addAirPods(pods, menu, pods.address ?? name, open);
        }
        if (!menu._list.get_children().some(c => c.has_style_class_name?.('kelp-row') && !c.has_style_class_name('kelp-row-back')))
            menu._list.add_child(label('No output devices', 'kelp-row-empty'));
    }
}

/**
 * A list of things next to the sidebar, opened from their icons in the
 * controls card: the apps that run without a window (lib/bgapps.js) and
 * the drives that are plugged in (lib/drives.js). A click on a row opens
 * what it stands for, and the button at its end, or Delete on the chosen
 * row, ends it: quits the app, ejects the drive. A spinner stands in for
 * the button until that is done. A row comes and goes over CARD_MS, and
 * the menu closes with the last one.
 *
 * source: items ([{id, name, message, gicon}] by name), onChanged(fn),
 * activate(id), end(id, failed) (failed() is called when it did not work).
 * options: caption, endIcon, endName(name) for the button, timeout (ms
 * after which the spinner gives up, 0 for none).
 */
class ItemMenu extends SideMenu {
    constructor(sidebar, source, options) {
        super(sidebar, 'kelp-item-menu');
        this._source = source;
        this._options = options;
        // Every row of the list in its order, those that are closing too.
        this._entries = [];
        this._surface.insert_child_at_index(
            label(options.caption, 'kelp-heading kelp-item-caption'), 0);
        source.onChanged(() => this._rebuild());
    }

    destroy() {
        for (const entry of this._entries)
            this._waitEnd(entry);
        this._entries = [];
        super.destroy();
    }

    open(anchor) {
        if (this._source.items.length > 0)
            super.open(anchor);
    }

    _rebuild() {
        if (this.isOpen && this._source.items.length === 0)
            this.close();
        else
            super._rebuild();
    }

    /**
     * sample: with nothing in the list, one row that stands in for the rows
     * to come, so a row has been drawn once when the first menu opens
     * (lib/warm.js). open() shows no empty menu, and a menu with rows has
     * no such row.
     */
    _fill(sample) {
        let apps = this._source.items;
        if (apps.length === 0 && sample)
            apps = [{id: '', name: 'Name', message: 'Message', gicon: null}];
        // A menu that is not on the screen yet has its rows in one frame.
        const animate = this._overlay.mapped && St.Settings.get().enable_animations;
        const chosen = this._rows[this._selected] ?? null;
        const ids = new Set(apps.map(item => item.id));
        for (const entry of [...this._entries]) {
            if (!entry.gone && !ids.has(entry.id))
                this._leave(entry, animate);
        }
        for (const item of apps) {
            const entry = this._entries.find(e => e.id === item.id && !e.gone) ??
                this._enter(item, animate);
            entry.message.text = item.message;
            entry.message.visible = !!item.message;
        }
        this._rows = this._entries.filter(entry => !entry.gone);
        this._selected = chosen ? this._rows.indexOf(chosen) : -1;
    }

    /** A row for an item, at its place by name. */
    _enter(item, animate) {
        const name = new St.Label({text: item.name, style_class: 'kelp-item-name'});
        name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        // Under the name: what the app says it is doing, the free space
        // of the drive.
        const message = new St.Label({style_class: 'kelp-item-message', visible: false});
        message.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const text = new St.BoxLayout({
            orientation: VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER,
        });
        text.add_child(name);
        text.add_child(message);

        const quit = new St.Button({
            style_class: 'kelp-icon-button kelp-item-quit',
            child: new St.Icon({icon_name: this._options.endIcon, style_class: 'kelp-icon'}),
            can_focus: true,
        });
        quit.accessible_name = this._options.endName(item.name);
        // In the place of the button while the item is ended.
        // The button keeps its room there, so the row keeps its width.
        const spinner = new Spinner(16, {hideOnStop: true});
        spinner.x_align = spinner.y_align = Clutter.ActorAlign.CENTER;
        const end = new St.Widget({
            layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER,
        });
        end.add_child(quit);
        end.add_child(spinner);

        const {actor} = menuRow({
            icon: item.gicon ?? Gio.ThemedIcon.new('application-x-executable'),
            iconClass: 'kelp-item-app-icon', title: text, end, styleClass: 'kelp-item-row',
        });
        // The spacing between two rows is in the rows, so a row that has
        // closed takes no room at all.
        const slot = new Reveal(new St.Bin({
            style_class: 'kelp-item-row-slot', child: actor, x_expand: true,
        }));
        const entry = this._row({
            id: item.id, name: item.name, actor, slot, message, quit, spinner,
            gone: false, waitId: 0,
            run: () => {
                this.close();
                if (item.id)
                    this._source.activate(item.id);
            },
        });
        quit.connect('clicked', () => this._quit(entry));

        let index = this._entries.findIndex(e => e.name.localeCompare(item.name) > 0);
        if (index < 0)
            index = this._entries.length;
        this._entries.splice(index, 0, entry);
        this._list.insert_child_at_index(slot, index);
        if (animate) {
            slot.share = 0;
            slot.ease_property('share', 1, {
                duration: CARD_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }
        return entry;
    }

    /** The item of a row is gone: the row closes and is then removed. */
    _leave(entry, animate) {
        entry.gone = true;
        this._waitEnd(entry);
        entry.actor.reactive = false;
        entry.quit.reactive = false;
        entry.actor.remove_style_pseudo_class('selected');
        const remove = () => {
            const index = this._entries.indexOf(entry);
            if (index < 0)
                return;
            this._entries.splice(index, 1);
            entry.slot.destroy();
        };
        entry.slot.remove_transition('share');
        if (!animate) {
            remove();
            return;
        }
        entry.slot.ease_property('share', 0, {
            duration: CARD_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: remove,
        });
    }

    _quit(entry) {
        if (entry.gone || entry.waiting)
            return;
        entry.quit.opacity = 0;
        entry.quit.reactive = false;
        entry.spinner.play();
        entry.waiting = true;
        if (this._options.timeout) {
            entry.waitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._options.timeout, () => {
                entry.waitId = 0;
                this._waitEnd(entry);
                return GLib.SOURCE_REMOVE;
            });
        }
        this._source.end(entry.id, () => this._waitEnd(entry));
    }

    /** The row whose item did not end shows its button again. */
    _waitEnd(entry) {
        if (entry.waitId)
            GLib.source_remove(entry.waitId);
        entry.waitId = 0;
        entry.waiting = false;
        entry.spinner.stop();
        entry.quit.opacity = 255;
        entry.quit.reactive = true;
    }

    _onKey(event) {
        const key = event.get_key_symbol();
        if (key !== Clutter.KEY_Delete && key !== Clutter.KEY_KP_Delete)
            return super._onKey(event);
        const entry = this._rows[this._selected];
        if (entry)
            this._quit(entry);
        return Clutter.EVENT_STOP;
    }
}

/**
 * What can be done to one window, shown at the pointer on a secondary
 * click on its icon in the minimap: a new window of its app, minimize or
 * restore, close, and force quit, which ends the app's process at once.
 * Delete on the menu is Force Quit.
 *
 * Delete pressed while the pointer is on an icon opens the menu with Force
 * Quit chosen, and a second Delete or Return ends the app. One press does
 * not: the pointer can rest on the sidebar while Delete is typed into a
 * window, and a force quit loses what the app had not saved.
 */
class WindowMenu extends SideMenu {
    constructor(sidebar, minimap) {
        super(sidebar, 'kelp-win-menu');
        this._minimap = minimap;
        this._win = null;
        this._cell = null;
        this._point = null;
    }

    destroy() {
        this._win?.disconnectObject(this);
        this._win = null;
        super.destroy();
    }

    /**
     * cell: the icon of win. forceQuit: Force Quit is chosen. The menu
     * opens at the pointer, which is on the icon.
     */
    openFor(win, cell, forceQuit = false) {
        if (this.isOpen)
            this.close(false);
        this._win?.disconnectObject(this);
        this._win = win;
        this._cell = cell;
        const [x, y] = global.get_pointer();
        this._point = [x, y];
        // The window that goes takes the menu with it.
        win.connectObject('unmanaged', () => this.close(), this);
        this.open(cell);
        if (forceQuit)
            this._select(this._rows.length - 1);
    }

    close(animate = true) {
        super.close(animate);
        this._win?.disconnectObject(this);
        this._win = null;
    }

    /** A short drop from the pointer, as a context menu opens. */
    _entrance() {
        return ['translation_y', -4, 120];
    }

    /**
     * Its top left corner at the pointer. Where the monitor has no room on
     * the right or below, it opens to the left of or above the pointer.
     */
    _place() {
        const monitor = this._sidebar.monitor;
        if (!this._box || !this._point || !monitor)
            return;
        const s = scaleFactor();
        const margin = 4 * s;
        const [, , width, height] = this._box.get_preferred_size();
        const px = this._point[0] - monitor.x;
        const py = this._point[1] - monitor.y;
        let x = px + 2 * s;
        let y = py + 2 * s;
        if (x + width > monitor.width - margin)
            x = px - width - 2 * s;
        if (y + height > monitor.height - margin)
            y = py - height - 2 * s;
        x = Math.max(margin, Math.min(x, monitor.width - width - margin));
        y = Math.max(margin, Math.min(y, monitor.height - height - margin));
        this._box.set_position(Math.round(x), Math.round(y));
    }

    _fill() {
        this._list.destroy_all_children();
        this._rows = [];
        this._selected = -1;
        const win = this._win;
        if (!win)
            return;
        const app = Shell.WindowTracker.get_default().get_window_app(win);
        const add = (icon, title, run, styleClass = '') => {
            this._add(menuRow({icon, title, styleClass}), () => {
                this.close();
                run();
            });
        };
        if (app?.can_open_new_window())
            add('window-new-symbolic', 'New Window', () => app.open_new_window(-1));
        if (win.minimized)
            add('window-restore-symbolic', 'Restore', () => Main.activateWindow(win));
        else if (win.can_minimize())
            add('window-minimize-symbolic', 'Minimize', () => this._minimap.minimize(win, this._cell));
        if (win.can_close())
            add('window-close-symbolic', 'Close', () => win.delete(global.get_current_time()));
        this._list.add_child(menuSeparator());
        // Not an X: Close has that. A door with an arrow out, as a quit.
        add('application-exit-symbolic', 'Force Quit', () => win.kill(), 'kelp-win-menu-kill');
    }

    _onKey(event) {
        const key = event.get_key_symbol();
        if (key !== Clutter.KEY_Delete && key !== Clutter.KEY_KP_Delete)
            return super._onKey(event);
        this._rows.at(-1)?.run();
        return Clutter.EVENT_STOP;
    }
}

// The row of the controls card has this many places for icons, expanded
// and collapsed. With drives and apps both shown, the drives get at most
// DRIVE_PLACES of them. A group with more items than its places shows the
// number of the rest in its last place.
const TRAY_PLACES = 5;
const TRAY_PLACES_COLLAPSED = 3;
const DRIVE_PLACES = 2;
const DRIVE_PLACES_COLLAPSED = 1;
// Icons that fit in one row of the expanded sidebar: the status icons and,
// while there is room, those of the apps and drives.
const ROW_PLACES = 6;

/**
 * Icons of one kind in the row of the controls card, in a button that
 * opens their list (ItemMenu). Hidden while there is none.
 */
class IconGroup {
    constructor(sidebar, source, styleClass, accessibleName, menuOptions) {
        this.source = source;
        // The icon of each item that is shown, by its id.
        this._icons = new Map();
        this._box = new St.BoxLayout({
            style_class: 'kelp-tray-icons',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._more = new St.Label({
            style_class: 'kelp-tray-more',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._box.add_child(this._more);
        // As wide as its icons: the groups sit together in the middle.
        this.button = new St.Button({
            style_class: `kelp-row-button kelp-tray-group ${styleClass}`,
            child: this._box,
            x_align: Clutter.ActorAlign.CENTER,
            can_focus: true,
            visible: false,
        });
        this.button.accessible_name = accessibleName;
        this.menu = new ItemMenu(sidebar, source, menuOptions);
        this.button.connect('clicked', () => this.menu.toggle(this.button));
    }

    /** The icons and the number now shown: they keep their place on screen in a change. */
    drawn() {
        return [...this._icons.values(), this._more].filter(a => a.visible && this.button.visible);
    }

    set orientation(orientation) {
        this._box.orientation = orientation;
    }

    /**
     * Show the first items in places places. animate: an icon that comes
     * fades in.
     */
    build(places, animate) {
        const items = this.source.items;
        this.button.visible = items.length > 0;
        // One place shows the first icon: a number alone does not say of what.
        const count = items.length > places && places > 1 ? places - 1 : Math.min(items.length, places);
        const shown = items.slice(0, count);
        const ids = new Set(shown.map(item => item.id));
        const fadeIn = actor => {
            actor.opacity = 0;
            actor.ease({
                opacity: 255,
                duration: CARD_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        };
        for (const [id, icon] of this._icons) {
            if (ids.has(id))
                continue;
            this._icons.delete(id);
            icon.destroy();
        }
        shown.forEach((item, index) => {
            let icon = this._icons.get(item.id);
            if (!icon) {
                icon = new St.Icon({gicon: item.gicon, style_class: 'kelp-tray-icon'});
                this._icons.set(item.id, icon);
                this._box.add_child(icon);
                if (animate)
                    fadeIn(icon);
            }
            this._box.set_child_at_index(icon, index);
        });
        const more = items.length > count && places > 1;
        this._more.text = `+${items.length - count}`;
        if (more && !this._more.visible && animate)
            fadeIn(this._more);
        this._more.visible = more;
    }

    destroy() {
        this.menu.destroy();
        this.source.destroy();
    }
}

/**
 * A row of the controls card with the icons of the apps that run without a
 * window (lib/bgapps.js) and of the drives that are plugged in
 * (lib/drives.js), each kind in a button of its own that lists them next
 * to the sidebar. The row is there only while one of them is. Collapsed,
 * the icons are a column.
 */
class TrayRow {
    /** state: what the row showed before a lock of the screen, see the state getter. */
    constructor(sidebar, state) {
        this._collapsed = false;
        this._shown = false;
        this._apps = new IconGroup(sidebar, new BackgroundApps(state?.apps ?? null),
            'kelp-tray-apps', 'Background apps', {
                caption: 'Background apps',
                endIcon: 'window-close-symbolic',
                endName: name => `Quit ${name}`,
                // A quit that has not ended the app by then has failed.
                timeout: 5000,
            });
        this._drives = new IconGroup(sidebar, new Drives(), 'kelp-tray-drives', 'Drives', {
            caption: 'Drives',
            endIcon: 'media-eject-symbolic',
            endName: name => `Eject ${name}`,
            timeout: 0,
        });
        this._groups = [this._apps, this._drives];
        this._box = new St.BoxLayout({
            style_class: 'kelp-tray', x_expand: true, x_align: Clutter.ActorAlign.CENTER,
        });
        for (const group of this._groups)
            this._box.add_child(group.button);
        this.rehearse = () => this._apps.menu.rehearse(this._apps.button);

        // The spacing to the row over this one is part of what closes, so
        // a closed row takes no room. The volume row under it stays where
        // it is, and so do the icons: the card gets higher at its top.
        this._slot = new St.Bin({
            style_class: 'kelp-tray-slot', child: this._box, x_expand: true,
        });
        this._full = new FullHeight(this._slot);
        // The place beside the status icons, see _syncPlace().
        this.inline = new St.Bin({
            style_class: 'kelp-tray-inline', y_align: Clutter.ActorAlign.CENTER, visible: false,
        });
        this._room = 0;
        this.actor = new Reveal(this._full, true);
        this.actor.share = 0;
        this.actor.hide();

        for (const group of this._groups)
            group.source.onChanged(seen => this._sync(seen));
        this._sync(false);
    }

    /** What the constructor takes to show the same row after a lock. */
    get state() {
        return {apps: this._apps.source?.apps ?? null};
    }

    /** room: how many icons fit beside the status icons. */
    setRoom(room) {
        if (room === this._room)
            return;
        this._room = room;
        this._sync(false);
    }

    /**
     * Beside the status icons while every icon fits there, and else in the
     * row under them. Returns whether they are beside.
     */
    _syncPlace() {
        const count = this._groups.reduce((n, group) => n + group.source.items.length, 0);
        const beside = !this._collapsed && count > 0 && count <= this._room;
        const [from, to] = beside ? [this._slot, this.inline] : [this.inline, this._slot];
        if (this._box.get_parent() !== to) {
            from.set_child(null);
            to.set_child(this._box);
        }
        this.inline.visible = beside;
        return beside;
    }

    _sync(animate) {
        const any = this._groups.some(group => group.source.items.length > 0);
        if (any && this._syncPlace()) {
            this._setShown(false, false);
            this._build(false);
            return;
        }
        // The last one went: a row closes with its icons, the place beside
        // the status icons goes at once.
        if (!any && this.inline.visible) {
            this._build(false);
            this._syncPlace();
        }
        const show = any;
        // The row itself is hidden while it is closed, so the card tells
        // whether it is on the screen.
        animate &&= !!this.actor.get_parent()?.mapped && St.Settings.get().enable_animations;
        // The icons stay as they are while the row closes. A row that
        // opens has them in its first frame.
        if (show && this._shown && animate)
            this._full.easeOver(() => this._build(true));
        else if (show)
            this._build(false);
        this._setShown(show, animate);
    }

    /**
     * Both groups, in their places. With animate, the icons that stay go
     * from where they are drawn to their new places over CARD_MS.
     */
    _build(animate) {
        const places = this._collapsed ? TRAY_PLACES_COLLAPSED : TRAY_PLACES;
        const drives = this._drives.source.items.length;
        const apps = this._apps.source.items.length;
        let drivePlaces = places;
        if (apps > 0) {
            drivePlaces = Math.min(drives,
                this._collapsed ? DRIVE_PLACES_COLLAPSED : DRIVE_PLACES);
        }
        const drawn = new Map(animate
            ? this._groups.flatMap(g => g.drawn()).map(a => [a, a.get_transformed_position()])
            : []);
        this._drives.build(drivePlaces, animate);
        this._apps.build(places - Math.min(drives, drivePlaces), animate);
        if (drawn.size === 0)
            return;
        // The new places are known once the row is laid out, which
        // reading an allocation does at once.
        this._box.get_allocation_box();
        // The icons of items that went are destroyed by now.
        const live = new Set(this._groups.flatMap(g => g.drawn()));
        for (const [actor, [x, y]] of drawn) {
            if (!live.has(actor))
                continue;
            actor.remove_transition('translation-x');
            actor.remove_transition('translation-y');
            actor.set_translation(0, 0, 0);
            const [toX, toY] = actor.get_transformed_position();
            if (x === toX && y === toY)
                continue;
            actor.set_translation(x - toX, y - toY, 0);
            actor.ease({
                translation_x: 0,
                translation_y: 0,
                duration: CARD_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }
    }

    _setShown(show, animate) {
        if (show === this._shown)
            return;
        this._shown = show;
        const reveal = this.actor;
        reveal.remove_transition('share');
        if (!animate) {
            reveal.share = show ? 1 : 0;
            reveal.visible = show;
            return;
        }
        // Clutter starts no transition on an actor that is not mapped.
        if (show)
            reveal.show();
        reveal.ease_property('share', show ? 1 : 0, {
            duration: CARD_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (!show)
                    reveal.hide();
            },
        });
    }

    setCollapsed(collapsed) {
        if (collapsed === this._collapsed)
            return;
        this._collapsed = collapsed;
        const orientation = collapsed ? VERTICAL : HORIZONTAL;
        this._box.orientation = orientation;
        for (const group of this._groups)
            group.orientation = orientation;
        this._sync(false);
    }

    destroy() {
        for (const group of this._groups)
            group.destroy();
        this._groups = [];
    }
}

/**
 * Output volume: the speaker icon and a slider. A click on the icon mutes, a
 * secondary click shows the output devices. The icon shows the kind of the
 * device where that is not the machine's own speakers, and the volume where
 * it is. Muted, it is the muted speaker for every device. Hidden while there
 * is no output device. Collapsed, the icon alone is shown.
 */
/**
 * The level of the output next to the volume icon of the collapsed sidebar,
 * while it changes: a bar on a small card that comes out of the sidebar
 * and goes back VOLUME_FLYOUT_MS after the last change. Not while a panel
 * is open, which has a volume slider of its own.
 */
class VolumeFlyout {
    /** write(level): set the volume, 0 to 1, from a drag on the card. */
    constructor(sidebar, write) {
        this._sidebar = sidebar;
        this._write = write;
        this._bar = new FillBar('kelp-volume-flyout-fill', {
            style_class: 'kelp-volume-flyout-bar',
            y_align: Clutter.ActorAlign.CENTER,
        }, 'kelp-volume-flyout-knob');
        // A press anywhere on the card sets the level under the pointer,
        // and a drag from there moves it: the bar alone is 6 px high.
        const surface = new St.BoxLayout({
            style_class: 'kelp-card kelp-volume-flyout', reactive: true, track_hover: true,
        });
        surface.add_child(this._bar);
        this._surface = surface;
        surface.connect('notify::hover', () => this._leaveSoon());
        surface.connect('button-press-event', (_a, event) => this._press(event));
        surface.connect('touch-event', (_a, event) => this._touch(event));
        surface.connect('motion-event', (_a, event) => this._drag(event));
        surface.connect('button-release-event', () => this._release());
        surface.connect('scroll-event', (_a, event) => this._scroll(event));
        this.actor = sidebar.backdrop.wrap(surface, 'kelp-shadow-small', {
            reactive: false, visible: false, opacity: 0,
        });
        Main.layoutManager.addTopChrome(this.actor);
        this._hideId = 0;
        this._iconHover = false;
        this._grab = null;
        this._writeId = 0;
        this._pending = null;
        this._unwatchMenus = watchMenus(() => {
            if (anyMenuOpen())
                this.hide();
        });
    }

    /**
     * Show level (0 to 1) next to anchor, and go after a while, unless the
     * pointer is on the speaker icon or on the card, or drags its level.
     */
    show(level, anchor) {
        if (anyMenuOpen())
            return;
        if (!this._grab)
            this._bar.fraction = level;
        this._fading = false;
        if (!this.actor.visible || isLeaving(this.actor)) {
            placeBeside(this._sidebar, this.actor, anchor);
            showBeside(this.actor);
        }
        this._follow(anchor);
        this._hideIn(VOLUME_FLYOUT_MS);
    }

    /** The pointer came onto the speaker icon (on) or left it. */
    iconHover(on, level = 0, anchor = null) {
        this._iconHover = on;
        if (on)
            this.show(level, anchor);
        else
            this._leaveSoon();
    }

    get _held() {
        return this._iconHover || this._surface.hover || !!this._grab;
    }

    /** Hidden in ms, if it is not held by then. */
    _hideIn(ms) {
        if (this._hideId)
            GLib.source_remove(this._hideId);
        this._hideId = 0;
        if (this._held)
            return;
        this._hideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._hideId = 0;
            if (!this._held)
                hideBeside(this.actor, null, this._sidebar);
            return GLib.SOURCE_REMOVE;
        });
    }

    /** The pointer left the icon or the card: on its way to the other it crosses the gap. */
    _leaveSoon() {
        if (this.actor.visible && !isLeaving(this.actor))
            this._hideIn(VOLUME_FLYOUT_LEAVE_MS);
    }

    _levelAt(event) {
        const [x, y] = event.get_coords();
        const [ok, bx] = this._bar.transform_stage_point(x, y);
        const width = this._bar.width;
        if (!ok || width <= 0)
            return null;
        return Math.max(0, Math.min(1, bx / width));
    }

    _set(level) {
        if (level === null)
            return;
        this._bar.fraction = level;
        // At most every VOLUME_WRITE_MS, as the sidebar's slider, and the
        // last level always.
        this._pending = level;
        if (this._writeId)
            return;
        this._flush();
        this._writeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, VOLUME_WRITE_MS, () => {
            this._writeId = 0;
            this._flush();
            return GLib.SOURCE_REMOVE;
        });
    }

    _flush() {
        if (this._pending === null)
            return;
        this._write(this._pending);
        this._pending = null;
    }

    _press(event) {
        if (event.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_PROPAGATE;
        this._grab?.dismiss();
        this._grab = global.stage.grab(this._surface);
        this._set(this._levelAt(event));
        return Clutter.EVENT_STOP;
    }

    _touch(event) {
        const type = event.type();
        if (type === Clutter.EventType.TOUCH_BEGIN) {
            this._grab?.dismiss();
            this._grab = global.stage.grab(this._surface);
            this._set(this._levelAt(event));
        } else if (type === Clutter.EventType.TOUCH_UPDATE && this._grab) {
            this._set(this._levelAt(event));
        } else if (type === Clutter.EventType.TOUCH_END || type === Clutter.EventType.TOUCH_CANCEL) {
            this._release();
        }
        return Clutter.EVENT_STOP;
    }

    _drag(event) {
        if (!this._grab)
            return Clutter.EVENT_PROPAGATE;
        this._set(this._levelAt(event));
        return Clutter.EVENT_STOP;
    }

    _release() {
        if (!this._grab)
            return Clutter.EVENT_PROPAGATE;
        this._grab.dismiss();
        this._grab = null;
        if (this._writeId)
            GLib.source_remove(this._writeId);
        this._writeId = 0;
        this._flush();
        this._leaveSoon();
        return Clutter.EVENT_STOP;
    }

    /** The wheel moves the level by VOLUME_SCROLL_STEP, as the volume keys do. */
    _scroll(event) {
        const direction = event.get_scroll_direction();
        let step = 0;
        if (direction === Clutter.ScrollDirection.UP || direction === Clutter.ScrollDirection.RIGHT)
            step = 1;
        else if (direction === Clutter.ScrollDirection.DOWN || direction === Clutter.ScrollDirection.LEFT)
            step = -1;
        else if (direction === Clutter.ScrollDirection.SMOOTH)
            step = -event.get_scroll_delta()[1];
        if (step)
            this._set(Math.max(0, Math.min(1, this._bar.fraction + step * VOLUME_SCROLL_STEP)));
        return Clutter.EVENT_STOP;
    }

    /**
     * The card stays level with anchor while it is shown, at the x it
     * came out at: a key pressed as the sidebar collapses showed it beside
     * the icon where it was in that animation, and it stayed there.
     */
    _follow(anchor) {
        this._anchor = anchor;
        if (this._followLater)
            return;
        this._followLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            const actor = this.actor;
            if (this._fading || !actor.visible || isLeaving(actor) || !this._anchor.mapped) {
                this._followLater = 0;
                return GLib.SOURCE_REMOVE;
            }
            const [, natW] = actor.get_preferred_width(-1);
            const [, natH] = actor.get_preferred_height(natW);
            // Up and down only: the right edge of the cards is the one of
            // the expanded sidebar from the start of its animation, and the
            // card went there at once.
            const {y} = besidePlace(this._sidebar, natW, natH, anchorRect(this._anchor));
            if (actor.y !== y)
                actor.y = y;
            return GLib.SOURCE_CONTINUE;
        });
    }

    /** The bar and its fill, which VolumeRow._miss colours and shakes. */
    get bar() {
        return this._bar;
    }

    get fill() {
        return this._bar.fill;
    }

    /** inPlace: fade where it is. */
    hide(inPlace = false) {
        if (this._hideId)
            GLib.source_remove(this._hideId);
        this._hideId = 0;
        this._iconHover = false;
        if (this._grab)
            this._release();
        if (inPlace && this.actor.visible) {
            const actor = this.actor;
            this._fading = true;
            actor.remove_all_transitions();
            actor.ease({
                opacity: 0,
                duration: MOTION_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onStopped: finished => {
                    if (!finished)
                        return;
                    actor.hide();
                    actor.translation_x = 0;
                },
            });
            return;
        }
        hideBeside(this.actor, null, this._sidebar);
    }

    destroy() {
        this._unwatchMenus();
        if (this._hideId)
            GLib.source_remove(this._hideId);
        this._hideId = 0;
        if (this._writeId)
            GLib.source_remove(this._writeId);
        this._writeId = 0;
        this._grab?.dismiss();
        this._grab = null;
        if (this._followLater)
            global.compositor.get_laters().remove(this._followLater);
        this._followLater = 0;
        Main.layoutManager.removeChrome(this.actor);
        this.actor.destroy();
    }
}

/** The speaker icon for level, 0 to 1: muted, low, medium or high. */
function levelIcon(level) {
    const names = ['muted', 'low', 'medium', 'high'];
    return Gio.ThemedIcon.new(`audio-volume-${names[level <= 0 ? 0 : Math.min(3, Math.ceil(level * 3))]}-symbolic`);
}

class VolumeRow {
    constructor(sidebar) {
        this._sidebar = sidebar;
        this._control = Volume.getMixerControl();
        this._flyout = new VolumeFlyout(sidebar, value => this._write(value));
        this._stream = null;
        this._collapsed = false;
        // GNOME's volume OSD, the large card with the device name, is not
        // shown while the sidebar shows the level, see _levelPlace().
        const osd = Main.osdWindowManager;
        // Over a fullscreen window, where the cards are out of sight, it is
        // GNOME's. Its show() takes (icon, label, levels); showOne() goes
        // through it.
        const isVolume = icon => (icon?.names ?? []).some(n => n.startsWith('audio-')) ||
            String(icon?.to_string?.() ?? '').includes('audio-');
        const ownLevel = () => this._levelPlace() !== null;
        // GNOME's brightness popup is not shown either while a brightness
        // slider of the Control Center is on screen.
        const ownBrightness = icon => brightnessShown() &&
            String(icon?.to_string?.() ?? (icon?.names ?? []).join(' ')).includes('display-brightness');
        this._osdShow = osd.show;
        this._osdShowAll = osd.showAll;
        const show = this._osdShow, showAll = this._osdShowAll;
        const row = this;
        // With the cards on another monitor, a fullscreen window covers
        // the primary one (Sidebar.away): the cards show the level, and
        // GNOME's popup shows it over that window.
        const overPrimary = (osdManager, icon, level) => {
            if (!level)
                return;
            if (!String(icon?.to_string?.() ?? '').includes('muted'))
                icon = row._kindIcon() ?? icon;
            show.call(osdManager, icon, null, {[Main.layoutManager.primaryIndex]: level});
        };
        // Its popup has the sidebar's speaker icon, as the AirPods, and no
        // device name.
        osd.show = function (icon, text, ...rest) {
            if (ownBrightness(icon))
                return;
            if (isVolume(icon)) {
                if (ownLevel()) {
                    row._keyAtEnd();
                    if (sidebar.away)
                        overPrimary(this, icon, Object.values(rest[0] ?? {})[0]);
                    return;
                }
                // The level of the popup, muted from the key that got to 0:
                // the sidebar's icon changes after it.
                if (!String(icon?.to_string?.() ?? '').includes('muted'))
                    icon = row._kindIcon() ?? icon;
                text = null;
            }
            show.call(this, icon, text, ...rest);
        };
        osd.showAll = function (icon, text, ...rest) {
            if (ownBrightness(icon))
                return;
            if (isVolume(icon)) {
                if (ownLevel()) {
                    row._keyAtEnd();
                    if (sidebar.away)
                        overPrimary(this, icon, {level: rest[0], maxLevel: rest[1]});
                    return;
                }
                // The level of the popup, muted from the key that got to 0:
                // the sidebar's icon changes after it.
                if (!String(icon?.to_string?.() ?? '').includes('muted'))
                    icon = row._kindIcon() ?? icon;
                text = null;
            }
            showAll.call(this, icon, text, ...rest);
        };
        // GNOME's output slider shows its popup when the output changes
        // between headphones and speakers, as when AirPods connect or go.
        // The row is hidden for a moment then, so the popup came through.
        // It does the rest of what it did, the icon. GNOME makes the slider
        // after kelpshell starts at a login: looked for each second until
        // it is there.
        this._gnomeOutput = null;
        const quiet = () => {
            const gnome = Main.panel.statusArea.quickSettings?._volumeOutput?._output;
            if (!gnome?._portChanged)
                return false;
            this._gnomeOutput = gnome;
            gnome._portChanged = function () {
                const hasHeadphones = this._findHeadphones(this._stream);
                if (hasHeadphones === this._hasHeadphones)
                    return;
                this._hasHeadphones = hasHeadphones;
                this._updateIcon();
            };
            return true;
        };
        this._quietId = quiet() ? 0 : GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            if (!quiet())
                return GLib.SOURCE_CONTINUE;
            this._quietId = 0;
            return GLib.SOURCE_REMOVE;
        });
        // Told each level the slider shows, also the ones AirPods send
        // before PipeWire has them: fn(level, fromUser).
        this._levelWatchers = new Set();

        this._icon = new St.Icon({style_class: 'kelp-icon'});
        this._mute = new St.Button({
            style_class: 'kelp-icon-button kelp-volume-mute',
            child: this._icon,
            can_focus: true,
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.SECONDARY,
        });
        this._menu = new OutputMenu(sidebar, this._control);
        // Opened from the collapsed sidebar, the menu has the level at its
        // top: the sidebar shows no slider then.
        this._menu.levelRow = () => this._levelRow();
        // Collapsed, the pointer on the speaker icon brings out the flyout
        // with the level, which can be dragged.
        this._mute.track_hover = true;
        this._mute.connect('notify::hover', () => {
            const place = this._levelPlace();
            if (this._mute.hover && this._collapsed && place && place !== true && !anyMenuOpen())
                this._flyout.iconHover(true, this._level(), place);
            else
                this._flyout.iconHover(false);
        });
        this._airpods = sidebar.airpods;
        // The AirPods are known as such once their channel opens, after
        // their output came: the icon changes then.
        this._airpodsId = this._airpods?.connect('changed', () => this._sync()) ?? 0;
        this._airpodsVolumeId = this._airpods?.connect('volume',
            (pods, level) => this._airpodsVolume(pods, level)) ?? 0;
        this.rehearse = () => this._menu.rehearse(this._mute);
        this.output = this._menu;
        this._mute.connect('clicked', (_b, button) => {
            if (button !== 1)
                this._menu.toggle(this._mute);
            else if (this._stream)
                this._stream.change_is_muted(!this._stream.is_muted);
        });
        this._slider = new Slider(0);
        this._slider.add_style_class_name('kelp-volume-slider');
        this._slider.x_expand = true;
        this._slider.y_align = Clutter.ActorAlign.CENTER;
        steadySlider(this._slider, {
            write: value => this._write(value),
            resync: () => this._sync(),
            every: VOLUME_WRITE_MS,
            settle: VOLUME_SETTLE_MS,
        });

        this.actor = new St.BoxLayout({
            style_class: 'kelp-volume',
            x_expand: true,
            visible: false,
        });
        this.actor.add_child(this._mute);
        this.actor.add_child(this._slider);

        this._control.connectObject(
            'state-changed', () => this._pick(),
            'default-sink-changed', () => this._pick(),
            'active-output-update', () => this._sync(),
            this);
        this._pick();
    }

    _pick() {
        const stream = this._control.get_state() === Gvc.MixerControlState.READY
            ? this._control.get_default_sink() : null;
        if (stream !== this._stream) {
            this._stream?.disconnectObject(this);
            this._stream = stream;
            stream?.connectObject(
                'notify::volume', () => this._sync(),
                'notify::is-muted', () => this._sync(),
                // Headphones plugged into the machine are another port of
                // the same stream.
                'notify::port', () => this._sync(),
                this);
        }
        this._sync();
    }

    /** The level of the output, 0 to 1, muted as 0. */
    _level() {
        const stream = this._stream;
        if (!stream)
            return 0;
        return stream.is_muted ? 0 : Math.min(1, stream.volume / this._control.get_vol_max_norm());
    }

    /** A slider of the output's level, for the top of the output menu. */
    _levelRow() {
        const row = sliderRow();
        row.button.connect('clicked', () => this._stream?.change_is_muted(!this._stream.is_muted));
        const sync = () => {
            const level = this._level();
            if (!row.slider.held)
                row.slider.value = level;
            row.icon.gicon = level <= 0 ? levelIcon(0) : this._kindIcon() ?? levelIcon(level);
        };
        sync();
        const unwatch = this.watchLevel(sync);
        row.actor.connect('destroy', unwatch);
        steadySlider(row.slider, {
            write: value => this._write(value),
            resync: sync,
            every: VOLUME_WRITE_MS,
            settle: VOLUME_SETTLE_MS,
        });
        return row.actor;
    }

    /** The icon of the kind of the output, as the AirPods, or null for the machine's own. */
    _kindIcon() {
        const stream = this._stream;
        if (!stream)
            return null;
        const device = deviceOf(this._control, stream);
        const kind = outputKindIcon(device, stream, airpodsOf(this._airpods, device, stream));
        return typeof kind === 'string' ? Gio.ThemedIcon.new(kind) : kind;
    }

    _sync() {
        const stream = this._stream;
        this.actor.visible = !!stream;
        this._slider.visible = !this._collapsed;
        this._mute.x_expand = this._collapsed;
        if (!stream)
            return;
        const max = this._control.get_vol_max_norm();
        const level = stream.is_muted ? 0 : Math.min(1, stream.volume / max);
        // The slider is set here from the stream, so that is not written
        // back to the stream.
        if (!this._slider.held)
            this._slider.value = level;
        this._tell(level);
        const names = ['muted', 'low', 'medium', 'high'];
        const device = deviceOf(this._control, stream);
        const kind = level > 0
            ? outputKindIcon(device, stream, airpodsOf(this._airpods, device, stream)) : null;
        const icon = kind ?? `audio-volume-${names[level <= 0 ? 0 : Math.ceil(level * 3)]}-symbolic`;
        // To muted at once, and back from it on the same output: that is a
        // key or the slider, not AirPods that connect.
        const muted = level <= 0;
        const now = muted || (this._iconMuted && this._iconStream === stream);
        this._iconMuted = muted;
        this._iconStream = stream;
        this._showIcon(typeof icon === 'string' ? Gio.ThemedIcon.new(icon) : icon, kind !== null, now);
    }

    /**
     * The icon of the row. A change between the level and the kind of a
     * device, or between two kinds, waits until nothing has changed for
     * ICON_SETTLE_MS: as AirPods connect, the output, its volume and the
     * AirPods' state change a few times within a second, and the icon went
     * from one to the other with each. A change of the level alone is
     * shown at once, and so is any change when now is true.
     */
    _showIcon(gicon, isKind, now = false) {
        const shown = this._icon.gicon;
        if (shown?.equal(gicon)) {
            this._cancelIcon();
            return;
        }
        const sameKind = !isKind && !this._iconIsKind;
        if (!shown || sameKind || now) {
            this._cancelIcon();
            this._icon.gicon = gicon;
            this._iconIsKind = isKind;
            return;
        }
        this._cancelIcon();
        this._iconId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ICON_SETTLE_MS, () => {
            this._iconId = 0;
            this._icon.gicon = gicon;
            this._iconIsKind = isKind;
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelIcon() {
        if (this._iconId)
            GLib.source_remove(this._iconId);
        this._iconId = 0;
    }

    /** The level the AirPods sent, before PipeWire applies it to their output. */
    _airpodsVolume(pods, level) {
        const stream = this._stream;
        if (!stream || stream.is_muted)
            return;
        const device = deviceOf(this._control, stream);
        if (airpodsOf(this._airpods, device, stream) !== pods || this._slider.held)
            return;
        this._slider.value = Math.min(1, level);
        this._tell(Math.min(1, level));
    }

    /**
     * fn(level) for each level of the output the row shows, at once for
     * the one it shows now. Returns the function that stops it.
     */
    watchLevel(fn) {
        this._levelWatchers.add(fn);
        if (this._stream)
            fn(this._slider.value);
        return () => this._levelWatchers.delete(fn);
    }

    _tell(level) {
        if (level === this._told && this._stream === this._toldStream)
            return;
        // A change of the same output's level, not another output.
        const changed = this._stream === this._toldStream && this._told !== undefined;
        this._told = level;
        this._toldStream = this._stream;
        if (changed)
            this._changedAt = GLib.get_monotonic_time();
        for (const fn of this._levelWatchers)
            fn(level);
        if (changed)
            this._endMiss();
        if (!changed)
            return;
        const place = this._levelPlace();
        if (place && place !== true)
            this._flyout.show(level, place);
        if ((place === null && this._sidebar.overFullscreen) || (place !== null && this._sidebar.away)) {
            // A level set by the AirPods or an app: GNOME's popup, as for
            // a key.
            const icon = level <= 0 ? levelIcon(0) : this._kindIcon() ?? levelIcon(level);
            this._osdShow.call(Main.osdWindowManager, icon, null,
                {[Main.layoutManager.primaryIndex]: {level, maxLevel: 1}});
        }
    }

    /**
     * A volume key pressed while the output is muted or at full volume
     * leaves the level as it is, so _tell shows nothing. The flyout of the
     * collapsed sidebar comes out with the level, empty or full, and the
     * speaker icon grows by MUTED_BUMP and back. From the AT_END_PRESSES
     * press on, each within VOLUME_FLYOUT_MS of the one before, each press
     * is shown as a finger that does not match on the lock screen (_miss).
     */
    _keyAtEnd() {
        // The popup of a key can come a moment before the level it set,
        // as the press that unmutes: looked at KEY_SETTLE_MS later, and
        // nothing for a press that moved the level.
        const pressed = GLib.get_monotonic_time();
        if (this._keyId)
            GLib.source_remove(this._keyId);
        this._keyId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, KEY_SETTLE_MS, () => {
            this._keyId = 0;
            if (Math.abs((this._changedAt ?? 0) - pressed) >= KEY_MOVED_MS * 1000)
                this._atEnd();
            return GLib.SOURCE_REMOVE;
        });
    }

    _atEnd() {
        const stream = this._stream;
        if (!stream)
            return;
        const max = this._control.get_vol_max_norm();
        const level = stream.is_muted ? 0 : stream.volume / max;
        if (level > 0 && level < 1)
            return;
        this._atEndPresses = (this._atEndPresses ?? 0) + 1;
        if (this._atEndId)
            GLib.source_remove(this._atEndId);
        this._atEndId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, VOLUME_FLYOUT_MS, () => {
            this._atEndId = 0;
            this._atEndPresses = 0;
            return GLib.SOURCE_REMOVE;
        });
        const place = this._levelPlace();
        if (place && place !== true)
            this._flyout.show(Math.min(1, level), place);
        if (this._atEndPresses >= AT_END_PRESSES) {
            this._miss();
            return;
        }
        const icon = this._icon;
        if (!icon.mapped)
            return;
        icon.set_pivot_point(0.5, 0.5);
        icon.remove_all_transitions();
        icon.ease({
            scale_x: MUTED_BUMP, scale_y: MUTED_BUMP,
            duration: MUTED_BUMP_MS / 2,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => icon.ease({
                scale_x: 1, scale_y: 1,
                duration: MUTED_BUMP_MS / 2,
                mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
            }),
        });
    }

    /**
     * As lib/fingerprint.js shows a finger that does not match: the
     * speaker icon and the flyout bar turn red at once and fade back over
     * MISS_FADE_MS, and both shake MISS_SHAKES turns of MISS_SHAKE_PX,
     * dying away, over MISS_SHAKE_MS. Each press starts it again.
     */
    _miss() {
        this._endMiss(false);
        // The speaker icon gives the red and drives the timeline, which an
        // actor out of sight would not.
        if (!this._icon.mapped)
            return;
        const icons = [this._icon];
        const bar = this._flyout.bar;
        const fill = this._flyout.fill;
        const rgba = c => `rgba(${c.red}, ${c.green}, ${c.blue}, ${c.alpha / 255})`;
        const mix = (from, to, k) => ({
            red: Math.round(from.red + (to.red - from.red) * k),
            green: Math.round(from.green + (to.green - from.green) * k),
            blue: Math.round(from.blue + (to.blue - from.blue) * k),
            alpha: Math.round(from.alpha + (to.alpha - from.alpha) * k),
        });
        const [found, fail] = icons[0].get_theme_node().lookup_color('-kelp-fail-color', true);
        if (!found)
            return;
        const iconColors = icons.map(a => a.get_theme_node().get_foreground_color());
        const barColor = bar.mapped ? bar.get_theme_node().get_background_color() : null;
        const fillColor = fill.mapped ? fill.get_theme_node().get_background_color() : null;
        const failTrack = {red: fail.red, green: fail.green, blue: fail.blue, alpha: Math.round(fail.alpha * MISS_TRACK_ALPHA)};
        const shaken = [...icons, bar];
        const timeline = new Clutter.Timeline({actor: icons[0], duration: MISS_FADE_MS});
        timeline.connect('new-frame', () => {
            const ms = timeline.get_elapsed_time();
            const k = 1 - Math.min(1, ms / MISS_FADE_MS);
            icons.forEach((a, i) => {
                a.style = `color: ${rgba(mix(iconColors[i], fail, k))};`;
            });
            if (barColor)
                bar.style = `background-color: ${rgba(mix(barColor, failTrack, k))};`;
            if (fillColor)
                fill.style = `background-color: ${rgba(mix(fillColor, fail, k))};`;
            const t = ms / MISS_SHAKE_MS;
            const x = t >= 1 ? 0
                : Math.round(MISS_SHAKE_PX * Math.sin(t * MISS_SHAKES * 2 * Math.PI) * (1 - t) * 2) / 2;
            for (const a of shaken)
                a.translation_x = x;
        });
        timeline.connect('completed', () => this._endMiss(false));
        this._missTimeline = timeline;
        this._missShaken = shaken;
        for (const a of icons)
            a.style = `color: ${rgba(fail)};`;
        timeline.start();
    }

    /**
     * Stop _miss at once, with the colours and places as they were. A
     * level that changes, as a press the other way, stops it and starts
     * the count of presses again (reset).
     */
    _endMiss(reset = true) {
        const timeline = this._missTimeline;
        this._missTimeline = null;
        timeline?.stop();
        this._icon.style = null;
        this._flyout.bar.style = null;
        this._flyout.fill.style = null;
        for (const a of this._missShaken ?? [])
            a.translation_x = 0;
        this._missShaken = null;
        if (reset) {
            this._atEndPresses = 0;
            if (this._atEndId)
                GLib.source_remove(this._atEndId);
            this._atEndId = 0;
            if (this._keyId)
                GLib.source_remove(this._keyId);
            this._keyId = 0;
        }
    }

    /**
     * Where the sidebar shows a change of the level: the speaker icon of
     * the collapsed sidebar, which the flyout comes out beside; true while
     * the slider of the expanded sidebar is in sight and shows it; null
     * while neither is, as over a fullscreen window unless the sidebar
     * peeks.
     */
    _levelPlace() {
        if (this._sidebar.overFullscreen && !this._sidebar.peeked)
            return null;
        if (this._collapsed)
            return this._mute?.mapped ? this._mute : null;
        return this._slider?.mapped ? true : null;
    }

    _write(value) {
        const stream = this._stream;
        if (!stream)
            return;
        const volume = Math.round(value * this._control.get_vol_max_norm());
        if (stream.volume === volume && !stream.is_muted)
            return;
        stream.volume = volume;
        stream.push_volume();
        if (stream.is_muted && volume > 0)
            stream.change_is_muted(false);
    }

    setCollapsed(collapsed) {
        this._collapsed = collapsed;
        // The cards widen over it: it fades where it is, as a slide into
        // them went the other way.
        if (!collapsed)
            this._flyout.hide(true);
        this._sync();
    }

    destroy() {
        Main.osdWindowManager.show = this._osdShow;
        Main.osdWindowManager.showAll = this._osdShowAll;
        // Its own method again, from its prototype.
        if (this._quietId)
            GLib.source_remove(this._quietId);
        this._quietId = 0;
        if (this._gnomeOutput)
            delete this._gnomeOutput._portChanged;
        this._endMiss();
        this._flyout.destroy();
        if (this._airpodsId)
            this._airpods.disconnect(this._airpodsId);
        if (this._airpodsVolumeId)
            this._airpods.disconnect(this._airpodsVolumeId);
        this._menu.destroy();
        this._cancelIcon();
        this._stream?.disconnectObject(this);
        this._control.disconnectObject(this);
        this._stream = null;
    }
}

// ---------------------------------------------------------------- sidebar

// ---------------------------------------------------------------- AirPods

// The listening modes of AirPods with the names macOS gives them, and their
// icons, see airpodsSymbol.
const AIRPODS_MODES = {
    [MODE.OFF]: {name: 'Off', icon: 'off'},
    [MODE.ANC]: {name: 'Noise Cancellation', icon: 'anc'},
    [MODE.TRANSPARENCY]: {name: 'Transparency', icon: 'transparency'},
    [MODE.ADAPTIVE]: {name: 'Adaptive', icon: 'adaptive'},
};
// A battery at or under this, percent, is drawn red.
const AIRPODS_LOW = 20;
// Logical px: the picture in the popup.
const AIRPODS_PICTURE_POPUP = 64;   // also in .kelp-airpods-popup-picture
// The popup is shown this long after AirPods connect, ms.
const AIRPODS_POPUP_MS = 4000;
// And this long after their case opened, when they do not connect.
const AIRPODS_NEARBY_MS = 12000;
// ms: the volume bar beside the collapsed sidebar stays this long after the last change.
// The fills move this many times as far past an end as the workspaces or
// the windows do, in rows and icons, at most MARK_STRETCH_MAX of them
// (MarkedList.vfunc_allocate).
const MARK_STRETCH = 3;
const MARK_STRETCH_MAX = 1;
const VOLUME_FLYOUT_MS = 1500;
// ms the flyout stays after the pointer left the speaker icon or the card:
// time to cross from one to the other.
const VOLUME_FLYOUT_LEAVE_MS = 300;
// The share of the range one notch of the wheel moves the flyout's level.
const VOLUME_SCROLL_STEP = 0.05;
// A volume key pressed while muted or at full volume makes the speaker
// icon this much larger and back, over MUTED_BUMP_MS (VolumeRow._keyAtEnd).
const MUTED_BUMP = 1.25;
const MUTED_BUMP_MS = 240;
// From this press on at an end, each within VOLUME_FLYOUT_MS of the one
// before, a press is shown as a miss (VolumeRow._miss), as in
// lib/fingerprint.js: the red fades over MISS_FADE_MS, and the shake is
// MISS_SHAKES turns of MISS_SHAKE_PX over MISS_SHAKE_MS, fewer turns
// and half the distance of the fingerprint's, which was too strong here.
const AT_END_PRESSES = 3;
// ms: a volume key's popup this close to a change of the level, before
// or after, comes from the press that made the change. The press is
// looked at KEY_SETTLE_MS after its popup.
const KEY_MOVED_MS = 250;
const KEY_SETTLE_MS = 80;
const MISS_FADE_MS = 900;
const MISS_SHAKE_MS = 420;
const MISS_SHAKES = 2;
const MISS_SHAKE_PX = 3;
// The empty part of the bar is red at this opacity of the fail colour.
const MISS_TRACK_ALPHA = 0.4;
// Logical px between the popup and a panel it moves out of the way of.
const AIRPODS_MENU_GAP = 12;
// ms: the Connect button of the popup fades out.
const AIRPODS_FADE_MS = 180;
// ms: AirPods connected this recently are taken for connecting.
const AIRPODS_CONNECTING_MS = 2000;
// ms: AirPods that connect this soon after their opened case was shown get
// no card of their own: the case's card, with the case battery, is the one.
const AIRPODS_OPENED_MS = 60000;

/**
 * A slider of the level of Adaptive, from less noise to more, as in the
 * sound menu of macOS. A value is sent once the slider has rested for a
 * moment.
 */
function airpodsModeIcon(mode) {
    return airpodsSymbol(`kelp-airpods-${AIRPODS_MODES[mode].icon}-symbolic`);
}

/**
 * The picture of the AirPods, size logical px square, or a headphones icon
 * when the user has no file for it.
 */
function airpodsPicture(pods, size) {
    const s = scaleFactor();
    const fallback = actor => {
        const icon = new St.Icon({
            gicon: airpodsIcon(pods),
            icon_size: Math.round(size * 0.6),
            x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
        });
        actor.layout_manager = new Clutter.BinLayout();
        actor.add_child(icon);
    };
    const file = pods.picture;
    if (!file?.query_exists(null)) {
        const actor = new Clutter.Actor({width: size * s, height: size * s});
        fallback(actor);
        return actor;
    }
    return picture({key: `airpods:${file.get_path()}`, file, width: size * s, height: size * s, fallback});
}

// The arrival of the AirPods, when the user has a file for it, as the iOS
// card plays it: a sheet of this many pictures, this many a row, played
// once at 60 a second.
const AIRPODS_TURN_FRAMES = 100;
const AIRPODS_TURN_COLUMNS = 10;
const AIRPODS_TURN_FPS = 60;

/**
 * The arrival of the AirPods, size logical px square, from the sheet
 * NAME-turn.png next to their picture NAME.png, or null when there is
 * none. play() starts it from the first picture; it then holds the
 * last. Returns {actor, play, destroy}.
 */
function airpodsTurn(pods, size) {
    const still = pods.picture;
    const file = still && Gio.File.new_for_path(still.get_path().replace(/\.png$/, '-turn.png'));
    if (!file?.query_exists(null))
        return null;
    const s = scaleFactor();
    const px = size * s;
    const rows = Math.ceil(AIRPODS_TURN_FRAMES / AIRPODS_TURN_COLUMNS);
    const actor = new Clutter.Actor({width: px, height: px, clip_to_allocation: true});
    const sheet = picture({
        key: `airpods-turn:${file.get_path()}:${px}`, file,
        width: AIRPODS_TURN_COLUMNS * px, height: rows * px,
    });
    actor.add_child(sheet);
    const last = AIRPODS_TURN_FRAMES - 1;
    const show = i => sheet.set_translation(
        -(i % AIRPODS_TURN_COLUMNS) * px, -Math.floor(i / AIRPODS_TURN_COLUMNS) * px, 0);
    show(last);
    const timeline = new Clutter.Timeline({
        actor, duration: Math.round(AIRPODS_TURN_FRAMES * 1000 / AIRPODS_TURN_FPS),
    });
    timeline.connect('new-frame', tl => show(Math.min(last, Math.floor(tl.get_progress() * AIRPODS_TURN_FRAMES))));
    timeline.connect('completed', () => show(last));
    // A timeline whose actor is off the stage has no frame clock, and the
    // shell hung once right after warning about one: it plays only while
    // the actor is shown, and one taken off holds its last picture.
    actor.connect('notify::mapped', () => {
        if (!actor.mapped && timeline.is_playing()) {
            timeline.stop();
            show(last);
        }
    });
    return {
        actor,
        play: () => {
            timeline.stop();
            if (!St.Settings.get().enable_animations) {
                show(last);
                return;
            }
            show(0);
            // Once the card it is in has been drawn, see settle.js.
            afterSettle(actor, () => {
                if (!actor.mapped) {
                    show(last);
                    return;
                }
                if (!timeline.is_playing())
                    timeline.start();
            });
        },
        destroy: () => {
            timeline.stop();
            actor.destroy();
        },
    };
}

// How long a battery takes to fill to its level, ms.
const AIRPODS_FILL_MS = 600;
// Buds whose levels are this close show as one battery, as on macOS.
const AIRPODS_PAIR_SPREAD = 10;
// Battery colours: green while it charges, red when low.
const AIRPODS_CHARGING = [0x2e / 255, 0xc2 / 255, 0x7e / 255];
const AIRPODS_LOW_COLOR = [0xe0 / 255, 0x1b / 255, 0x24 / 255];


// The battery of one part of the AirPods as macOS shows it: the sign of
// the part, a small battery filled as far as the level, and the percent.
// Green while it charges, red when low.
class AirPodsBattery {
    constructor() {
        this._sign = new St.Icon({style_class: 'kelp-airpods-battery-sign', y_align: Clutter.ActorAlign.CENTER});
        this._letter = label('', 'kelp-airpods-battery-letter', {y_align: Clutter.ActorAlign.CENTER});
        this._area = new St.DrawingArea({style_class: 'kelp-airpods-battery', y_align: Clutter.ActorAlign.CENTER});
        this._area.connect('repaint', area => this._paint(area));
        this._text = label('', 'kelp-airpods-battery-text', {y_align: Clutter.ActorAlign.CENTER});
        this.actor = new St.BoxLayout({style_class: 'kelp-airpods-battery-box'});
        for (const child of [this._sign, this._letter, this._area, this._text])
            this.actor.add_child(child);
        this.fraction = this.from = this.to = 0;
        this._color = null;
    }

    /**
     * part: 'pair', 'left', 'right', 'case' or 'headset'; battery:
     * {level, charging}, or null where it is not known. From the fraction
     * it shows, or from empty with fromZero.
     */
    set(part, battery, fromZero) {
        const icon = airpodsSymbol({
            pair: 'kelp-airpods-symbolic', case: 'kelp-airpods-case-symbolic',
            left: 'kelp-airpods-left-symbolic', right: 'kelp-airpods-right-symbolic',
            headset: 'kelp-airpods-max-symbolic',
        }[part]);
        this._sign.visible = !!icon;
        if (icon)
            this._sign.gicon = icon;
        this._letter.visible = !icon;
        this._letter.text = part === 'left' ? 'L' : 'R';
        this._text.text = battery ? `${battery.level}%` : '–';
        this.from = fromZero ? 0 : this.fraction;
        this.to = battery ? Math.max(0, Math.min(1, battery.level / 100)) : 0;
        this._color = null;
        if (battery?.charging)
            this._color = AIRPODS_CHARGING;
        else if (battery && battery.level <= AIRPODS_LOW)
            this._color = AIRPODS_LOW_COLOR;
    }

    /** t: 0 to 1 of the way from the level it showed to the new one. */
    step(t) {
        this.fraction = this.from + (this.to - this.from) * t;
        this._area.queue_repaint();
    }

    _paint(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const s = scaleFactor();
        const fg = area.get_theme_node().get_foreground_color();
        const [red, green, blue] = [fg.red / 255, fg.green / 255, fg.blue / 255];
        // The body, its outline 1 px inside the area, and the tip right of it.
        const tip = 2 * s;
        const line = s;
        const bodyW = w - tip - line;
        const radius = 3 * s;
        const rounded = (x, y, rw, rh, r) => {
            cr.newSubPath();
            cr.arc(x + rw - r, y + r, r, -Math.PI / 2, 0);
            cr.arc(x + rw - r, y + rh - r, r, 0, Math.PI / 2);
            cr.arc(x + r, y + rh - r, r, Math.PI / 2, Math.PI);
            cr.arc(x + r, y + r, r, Math.PI, 3 * Math.PI / 2);
            cr.closePath();
        };
        cr.setLineWidth(line);
        cr.setSourceRGBA(red, green, blue, 0.4);
        rounded(line / 2, line / 2, bodyW, h - line, radius);
        cr.stroke();
        cr.rectangle(bodyW + line, h * 0.32, tip, h * 0.36);
        cr.fill();
        if (this.fraction > 0.005) {
            const inset = 2 * s;
            const innerW = bodyW - 2 * inset + line;
            const [r2, g2, b2] = this._color ?? [red, green, blue];
            cr.setSourceRGBA(r2, g2, b2, 1);
            rounded(inset, inset, Math.max(2 * s, innerW * this.fraction), h - 2 * inset,
                Math.max(1, radius - inset / 2));
            cr.fill();
        }
        cr.$dispose();
    }
}

/**
 * The batteries of the AirPods: one for both buds when their levels are
 * close, else one each, and one for the case; one for AirPods Max.
 */
class AirPodsLevels {
    constructor(styleClass = '') {
        this._rings = [new AirPodsBattery(), new AirPodsBattery(), new AirPodsBattery()];
        this.actor = new St.BoxLayout({style_class: `kelp-airpods-levels ${styleClass}`});
        for (const ring of this._rings)
            this.actor.add_child(ring.actor);
        this._timeline = null;
    }

    /** The parts to show, as [part, battery]. */
    static parts(battery, kind) {
        if (kind === 'max')
            return [['headset', battery.headset]];
        const {left, right} = battery;
        const pair = left && right && left.charging === right.charging &&
            Math.abs(left.level - right.level) <= AIRPODS_PAIR_SPREAD;
        if (pair)
            return [['pair', left.level < right.level ? left : right], ['case', battery.case]];
        // Unknown both: two empty batteries, which fill once known.
        const buds = [['left', left], ['right', right]].filter(([, b]) => b || (!left && !right));
        return [...buds, ['case', battery.case]];
    }

    /**
     * battery: {left, right, case, headset}, each {level, charging} or
     * null; kind: 'buds' or 'max'. The batteries fill to their levels over
     * AIRPODS_FILL_MS, from empty with fromZero.
     */
    set(battery, kind, fromZero = false) {
        const parts = AirPodsLevels.parts(battery, kind);
        this._rings.forEach((ring, i) => {
            ring.actor.visible = i < parts.length;
            if (i < parts.length)
                ring.set(...parts[i], fromZero);
        });
        this._timeline?.stop();
        const rings = this._rings.filter(r => r.actor.visible);
        if (!St.Settings.get().enable_animations) {
            rings.forEach(r => r.step(1));
            return;
        }
        rings.forEach(r => r.step(0));
        const timeline = new Clutter.Timeline({actor: this.actor, duration: AIRPODS_FILL_MS});
        timeline.set_progress_mode(Clutter.AnimationMode.EASE_OUT_CUBIC);
        timeline.connect('new-frame', tl => rings.forEach(r => r.step(tl.get_progress())));
        timeline.connect('completed', () => rings.forEach(r => r.step(1)));
        this._timeline = timeline;
        // Once the rings have been drawn, see settle.js: a card that has
        // just come would lose the start of the fill to its first frame.
        afterSettle(this.actor, () => {
            if (this._timeline === timeline)
                timeline.start();
        });
    }
}

// The card of the AirPods next to the sidebar, laid out as the one macOS
// shows: their picture at the left, their name and the battery of each part
// beside it. It comes when the case of the AirPods opens nearby (from their
// advertisement), and when they connect. AirPods that connect by themselves
// once a bud is out of the case get no button; AirPods that stay with the
// device they were last used with (lib/airpods.js, Pods.connectsHere) get a
// Connect button, and the card stays while a bud comes out. It goes after a
// few seconds, when a bud comes out of the case, or when the lid closes.
// ms between looks at the sidebar while the AirPods card waits for it to
// come in, see AirPodsPopup._show().
const AIRPODS_WAIT_POLL_MS = 50;

class AirPodsPopup {
    constructor(sidebar) {
        this._sidebar = sidebar;
        this._pods = null;
        // As large as the picture before it is read: the card does not grow
        // when it comes.
        this._picture = new St.Bin({
            style_class: 'kelp-airpods-popup-picture', y_align: Clutter.ActorAlign.CENTER,
        });
        this._picture.set_pivot_point(0.5, 0.5);
        this._name = label('', 'kelp-airpods-popup-name');
        this._levels = new AirPodsLevels('kelp-airpods-popup-levels');
        const text = new St.BoxLayout({
            style_class: 'kelp-airpods-popup-text', orientation: VERTICAL,
            x_expand: true, y_align: Clutter.ActorAlign.CENTER,
        });
        text.add_child(this._name);
        text.add_child(this._levels.actor);
        const surface = new St.BoxLayout({style_class: 'kelp-card kelp-airpods-popup'});
        // Whether it is there is set as the card comes, so the card keeps
        // its width: clicked, it fades and keeps its place.
        this._button = new St.Button({
            style_class: 'kelp-airpods-popup-button',
            label: 'Connect',
            y_align: Clutter.ActorAlign.CENTER,
            can_focus: true,
            visible: false,
            reactive: false,
        });
        this._button.connect('clicked', () => {
            this._pods?.claim();
            this._fadeButton();
        });
        surface.add_child(this._picture);
        surface.add_child(text);
        surface.add_child(this._button);
        this.actor = sidebar.backdrop.wrap(surface, 'kelp-shadow-float', {
            reactive: true, visible: false, opacity: 0,
        });
        Main.layoutManager.addTopChrome(this.actor);
        this._hideId = 0;
        // A card that waits for the sidebar to come in, see _show().
        this._waiting = null;
        this._waitId = 0;
        // The arrivals, by AirPods, made as AirPods are known so that their
        // sheet is read before the card first comes.
        this._turns = new Map();
        // When the card last came for an opened case, µs of the monotonic
        // clock, by AirPods.
        this._openedAt = new Map();
        this._airpods = sidebar.airpods;
        this._airpodsId = this._airpods?.connect('changed', () => this._makeTurns()) ?? 0;
        this._makeTurns();
        // Placed again when its height changes: one measured before its
        // first layout can be short, and the card hung below the screen.
        // Not from the signal itself, which comes during a layout: a move
        // there asked for another layout, which changed the height again,
        // and the shell hung in that loop. Before the next frame instead.
        this._placeLater = 0;
        this._placeAnimate = false;
        this.actor.connect('notify::height', () => {
            if (this.actor.visible)
                this._placeSoon(false);
        });
        // A panel that opens where the card is would cover it: the card
        // moves over the panel, or under it when there is no room over it.
        this._unwatchMenus = watchMenus(() => {
            if (this.actor.visible && !isLeaving(this.actor))
                this._placeSoon(true);
        });
        // Over a fullscreen window the compositor can give the display that
        // window alone and skip the card; while the card is there it is
        // told not to, as for GNOME's popups.
        this._held = false;
        this.actor.connect('notify::visible', () => this._hold(this.actor.visible));
    }

    _hold(on) {
        if (on === this._held)
            return;
        this._held = on;
        if (on)
            global.compositor.disable_unredirect();
        else
            global.compositor.enable_unredirect();
    }

    /** The cards went out of view or came back: to the corner or beside them. */
    relocate() {
        if (this.actor.visible && !isLeaving(this.actor))
            this._placeSoon(true);
    }

    /** _place() once, before the next frame. animate: if any of the calls asked for it. */
    _placeSoon(animate) {
        this._placeAnimate ||= animate;
        if (this._placeLater)
            return;
        this._placeLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._placeLater = 0;
            const ease = this._placeAnimate;
            this._placeAnimate = false;
            if (this.actor.visible)
                this._place(ease);
            return GLib.SOURCE_REMOVE;
        });
    }

    /** animate: move to the place over CARD_MS, for a card that is shown. */
    _place(animate = false) {
        const from = this.actor.y;
        // Where placeBeside() puts it, worked out without moving it: a move
        // would end a move that is on its way.
        const [, width] = this.actor.get_preferred_width(-1);
        const [, height] = this.actor.get_preferred_height(width);
        const fromX = this.actor.x;
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const monitor = this._sidebar.monitor;
        const margin = this._sidebar.config.values.sidebar.margin * s;
        // With the cards out of view (a fullscreen window, the overview),
        // in the lower left corner of the monitor, where they would be.
        const anchor = anchorRect(this._sidebar.quickSettingsSource ?? this.actor);
        const at = this._sidebar.cardsAway
            ? {x: monitor.x + margin, y: monitor.y + monitor.height - margin - height}
            // Its lower edge level with the controls card's, moved up or
            // down only where that edge would run along the edge of a
            // window (besidePlace).
            : besidePlace(this._sidebar, width, height, anchor, {alignBottom: true});
        const x = at.x;
        setLayer(this.actor, 'beside-sidebar');
        let y = at.y;
        const gap = AIRPODS_MENU_GAP * s;
        const top = monitor.y + margin;
        for (const r of openMenuRects()) {
            if (y + height <= r.y - gap || y >= r.y + r.height + gap)
                continue;
            y = r.y - gap - height >= top ? r.y - gap - height : r.y + r.height + gap;
        }
        // Already on its way there: left to go on.
        const headed = (prop, now, value) => {
            const going = this.actor.get_transition(prop);
            return going ? going.get_interval().peek_final_value() === value : now === value;
        };
        if (headed('x', this.actor.x, x) && headed('y', this.actor.y, y) &&
            (this.actor.get_transition('x') || this.actor.get_transition('y')))
            return;
        this.actor.remove_transition('x');
        this.actor.remove_transition('y');
        if (!animate || (fromX === x && from === y)) {
            if (this.actor.x !== x)
                this.actor.x = x;
            if (this.actor.y !== y)
                this.actor.y = y;
            return;
        }
        this.actor.set_position(fromX, from);
        this.actor.ease({x, y, duration: CARD_MS, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
    }

    _makeTurns() {
        for (const pods of this._airpods?.all ?? [])
            this._turnOf(pods);
    }

    /** The arrival of pods, made once its sheet is there; or null. */
    _turnOf(pods) {
        let turn = this._turns.get(pods);
        if (turn === undefined) {
            turn = airpodsTurn(pods, AIRPODS_PICTURE_POPUP);
            if (turn)
                this._turns.set(pods, turn);
        }
        return turn ?? null;
    }

    /** Put the picture of pods in the card: its arrival, played, where it can, else still. */
    _setPicture(pods) {
        const turn = this._turnOf(pods);
        if (!turn) {
            this._picture.child = airpodsPicture(pods, AIRPODS_PICTURE_POPUP);
            return;
        }
        turn.actor.get_parent()?.remove_child(turn.actor);
        this._picture.child = turn.actor;
        // On the stage first: a timeline of an actor that is not does not start.
        turn.play();
    }

    get _enabled() {
        return this._sidebar.config.values.airpods.popup;
    }

    /** ms: hide after this long, 0 for not. */
    _hideAfter(ms) {
        // A card that waits for the sidebar counts from when it comes.
        if (this._waiting && ms) {
            this._waiting.hideMs = ms;
            return;
        }
        if (this._hideId)
            GLib.source_remove(this._hideId);
        this._hideId = 0;
        if (!ms)
            return;
        this._hideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._hideId = 0;
            this.hide();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Whether the sidebar is where it stays. At a login it is drawn under
     * the cover of the opening session and then slides in, see
     * lib/tweaks.js; the card beside it comes after it.
     */
    _sidebarIn() {
        // Over a fullscreen window or the overview the cards are away and
        // the card is in the corner: it does not wait for them.
        return !Main.layoutManager._startingUp &&
            (this._sidebar.cardsAway || sidebarSettled(this._sidebar));
    }

    _fadeButton() {
        this._button.reactive = false;
        this._button.remove_transition('opacity');
        if (St.Settings.get().enable_animations)
            this._button.ease({opacity: 0, duration: AIRPODS_FADE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        else
            this._button.opacity = 0;
    }

    /** button: a card that comes now has the Connect button. */
    _show(pods, battery, button = false) {
        if (!this._sidebarIn()) {
            this._waiting = {pods, battery, button, hideMs: this._waiting?.hideMs ?? 0};
            this._waitId ||= GLib.timeout_add(GLib.PRIORITY_DEFAULT, AIRPODS_WAIT_POLL_MS, () => {
                if (!this._sidebarIn())
                    return GLib.SOURCE_CONTINUE;
                this._waitId = 0;
                const waiting = this._waiting;
                this._waiting = null;
                this._show(waiting.pods, waiting.battery, waiting.button);
                this._hideAfter(waiting.hideMs);
                return GLib.SOURCE_REMOVE;
            });
            return;
        }
        const fresh = !this.actor.visible || this.actor.opacity === 0 || isLeaving(this.actor) || pods !== this._pods;
        this._pods = pods;
        if (fresh) {
            this._setPicture(pods);
            this._name.text = pods.name;
            this._button.remove_transition('opacity');
            this._button.visible = this._button.reactive = button;
            this._button.opacity = 255;
        } else if (!button && this._button.reactive) {
            this._fadeButton();
        }
        this._levels.set(battery, pods.kind, fresh);
        this._place();
        if (!fresh)
            return;
        showBeside(this.actor);
        // The picture comes in a little after the card, growing a little.
        if (St.Settings.get().enable_animations) {
            this._picture.remove_all_transitions();
            this._picture.set_scale(0.92, 0.92);
            this._picture.opacity = 0;
            easeSettled(this._picture, {
                scale_x: 1,
                scale_y: 1,
                opacity: 255,
                delay: 60,
                duration: 280,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }
    }

    /** The case of the AirPods opened nearby. */
    opened(pods) {
        const advert = pods.freshAdvert;
        // Connected AirPods only when both buds are in the case: put back,
        // they stay connected a moment before they disconnect.
        if (!this._enabled || !advert || (pods.open && !advert.bothInCase))
            return;
        const battery = advert.battery ?? {left: null, right: null, case: null, headset: null};
        // They connect by themselves once a bud is out of the case
        // (lib/airpods.js), unless another device had them last: then a
        // click takes them.
        const connecting = pods.connected || pods.sinceConnect < AIRPODS_CONNECTING_MS;
        this._show(pods, battery, !pods.connectsHere);
        this._openedAt.set(pods, GLib.get_monotonic_time());
        this._hideAfter(connecting ? AIRPODS_POPUP_MS : AIRPODS_NEARBY_MS);
    }

    /** The lid closed, also on AirPods that connected as it opened. */
    closed(pods) {
        if (pods === this._pods)
            this.hide();
    }

    /**
     * A bud came out of the case: the card of the opened case goes, unless
     * it offers to connect them.
     */
    out(pods) {
        if (pods === this._pods && !this._button.reactive)
            this.hide();
    }

    /** Connected, with their battery reported. */
    arrived(pods) {
        if (!this._enabled)
            return;
        const opened = GLib.get_monotonic_time() - (this._openedAt.get(pods) ?? 0) < AIRPODS_OPENED_MS * 1000;
        this._openedAt.delete(pods);
        if (opened) {
            // The case's card is still up: it loses its Connect button and
            // goes as a connection's card does.
            if (this._pods === pods && this.actor.visible && this.actor.opacity > 0 && !isLeaving(this.actor)) {
                if (this._button.reactive)
                    this._fadeButton();
                this._hideAfter(AIRPODS_POPUP_MS);
            }
            return;
        }
        this._show(pods, pods.battery);
        this._hideAfter(AIRPODS_POPUP_MS);
    }

    hide() {
        this._stopWaiting();
        this._hideAfter(0);
        hideBeside(this.actor, null, this._sidebar);
    }

    _stopWaiting() {
        if (this._waitId)
            GLib.source_remove(this._waitId);
        this._waitId = 0;
        this._waiting = null;
    }

    destroy() {
        this._stopWaiting();
        this._hideAfter(0);
        this._unwatchMenus();
        if (this._placeLater)
            global.compositor.get_laters().remove(this._placeLater);
        this._placeLater = 0;
        if (this._airpodsId)
            this._airpods.disconnect(this._airpodsId);
        this._hold(false);
        this._picture.child = null;
        for (const turn of this._turns.values())
            turn.destroy();
        this._turns.clear();
        Main.layoutManager.removeChrome(this.actor);
        this.actor.destroy();
    }
}

// The settings of the AirPods next to the sidebar, those of the AirPods
// page of macOS's System Settings: the name, the modes pressing and
// holding the stem goes through, Conversation Awareness, Personalized
// Volume and the others. A setting is listed once the AirPods have
// reported it, so each model gets the ones it has. A click on a switch
// sends it at once.
class AirPodsMenu extends SideMenu {
    constructor(sidebar) {
        super(sidebar, 'kelp-airpods-menu');
        this._pods = null;
        this._updaters = [];
        this._rowsKey = null;
    }

    toggle(anchor, pods) {
        this._pods = pods;
        super.toggle(anchor);
    }

    get pods() {
        return this.isOpen ? this._pods : null;
    }

    /** The AirPods changed, or went (null). */
    sync(pods) {
        if (!this.isOpen)
            return;
        if (!pods || pods !== this._pods) {
            this.close();
            return;
        }
        if (this._key() === this._rowsKey) {
            for (const update of this._updaters)
                update();
        } else {
            this._rebuild();
        }
    }

    /** The settings that are listed: a row more or less builds the list again. */
    _key() {
        const pods = this._pods;
        return pods ? `${pods.kind} ${[...pods.settings.keys()].sort().join()}` : '';
    }

    _caption(text) {
        this._list.add_child(menuHeading(text));
    }

    /** A setting that is on or off. on() says which, flip() changes it. */
    _switch(text, on, flip) {
        const row = menuRow({title: text, checked: on()});
        const update = () => (row.mark.opacity = on() ? 255 : 0);
        this._updaters.push(update);
        this._add(row, () => {
            flip();
            update();
        });
    }

    /** A setting of the AirPods that is a switch. */
    _control(text, id) {
        const pods = this._pods;
        if (!pods.settings.has(id))
            return;
        this._switch(text, () => pods.settings.get(id) === ON,
            () => pods.setControl(id, pods.settings.get(id) === ON ? OFF : ON));
    }

    /** A setting with a few values: a click goes to the next. names: by value. */
    _choice(text, id, names) {
        const pods = this._pods;
        if (!pods.settings.has(id))
            return;
        const values = Object.keys(names).map(Number);
        // The value at the end of the row, where a check mark would be.
        const value = new St.Label({style_class: 'kelp-row-detail', y_align: Clutter.ActorAlign.CENTER});
        const update = () => (value.text = names[pods.settings.get(id)] ?? '');
        update();
        this._updaters.push(update);
        this._add(menuRow({title: text, end: value}), () => {
            const at = values.indexOf(pods.settings.get(id));
            pods.setControl(id, values[(at + 1) % values.length]);
            update();
        });
    }

    _fill() {
        this._list.destroy_all_children();
        this._rows = [];
        this._updaters = [];
        this._selected = -1;
        const pods = this._pods;
        if (!pods)
            return;
        this._rowsKey = this._key();

        // The name: Return renames the AirPods.
        const entry = new St.Entry({
            style_class: 'kelp-airpods-entry', text: pods.name, can_focus: true, x_expand: true,
        });
        entry.clutter_text.connect('activate', () => {
            const name = entry.text.trim();
            if (name && name !== pods.name)
                pods.rename(name);
            this.close();
        });
        this._list.add_child(entry);

        if (pods.kind === 'buds' && pods.settings.has(CONTROL.holdModes)) {
            this._caption('Press and hold switches between');
            for (const mode of pods.modes) {
                const bit = HOLD_BIT[mode];
                const has = () => (pods.settings.get(CONTROL.holdModes) & bit) !== 0;
                this._switch(AIRPODS_MODES[mode].name, has, () => {
                    const now = pods.settings.get(CONTROL.holdModes) ^ bit;
                    // Two modes at least, as on macOS.
                    let count = 0;
                    for (let b = now; b; b >>= 1)
                        count += b & 1;
                    if (count >= 2)
                        pods.setControl(CONTROL.holdModes, now);
                });
            }
        }

        this._caption(pods.displayModel);
        this._control('Conversation Awareness', CONTROL.awareness);
        this._control('Personalized Volume', CONTROL.personalizedVolume);
        this._control('Noise Cancellation with One AirPod', CONTROL.oneBudAnc);
        this._control('Volume Control on the Stem', CONTROL.volumeSwipe);
        this._control('Automatic Ear Detection', CONTROL.earDetection);
        const speeds = {0: 'Default', 1: 'Slower', 2: 'Slowest'};
        this._choice('Press Speed', CONTROL.pressSpeed, speeds);
        this._choice('Press and Hold Duration', CONTROL.holdDuration,
            {0: 'Default', 1: 'Shorter', 2: 'Shortest'});
        this._choice('Digital Crown', CONTROL.crownDirection, {1: 'Back to Front', 2: 'Front to Back'});
    }
}

export class Sidebar {
    constructor({config, backdrop, tiling, tweaks, cheatsheet, privacy, airpods, displays}) {
        this.config = config;
        this.privacy = privacy;
        this.airpods = airpods ?? null;
        this.displays = displays ?? null;
        this.backdrop = backdrop;
        this.tiling = tiling;
        this.tweaks = tweaks;
        this.cheatsheet = cheatsheet;
        this.launcher = null;
        this.overview = null;
    }

    /**
     * state: what the sidebar was like before a lock of the screen, see
     * the state getter. The key and the button collapse it without
     * writing the configuration, so without the state the sidebar would
     * come back from every lock as the configuration has it, and the
     * windows would change their width for it.
     */
    enable(state = null) {
        this.collapsed = state?.collapsed ?? this.config.values.sidebar.collapsed;

        // An empty actor that reserves the screen edge. It is resized in one
        // step, when the cards start to change their width, so the windows
        // are asked for a new size once per toggle and not on every frame
        // of the card animation. They are drawn at their new places as far
        // as the cards have gone, see Tiling.glideBegin.
        this._strut = new St.Widget({reactive: false});
        this._strutWidth = 0;    // the width it has with no fullscreen window
        this._lifted = false;    // it has no width now, see _placeStrut
        Main.layoutManager.addChrome(this._strut, {affectsStruts: true, trackFullscreen: true});

        // Not reactive: a click between or beside the cards goes to the
        // window under it. The cards take the clicks on them, see below.
        this.actor = new SidebarBox({
            name: 'kelpSidebar',
            style_class: 'kelp-sidebar',
            orientation: VERTICAL,
            reactive: false,
        });
        // The shell would hide the cards in one frame when a window goes
        // fullscreen. They slide out and in here, see _syncFullscreen.
        Main.layoutManager.addChrome(this.actor, {affectsStruts: false, trackFullscreen: false});
        setLayer(this.actor, 'sidebar');
        this._covered = false;
        // Indices of the monitor the cards are drawn on and of the one they
        // belong on, see _homeMonitor. They differ while the cards slide
        // out of the first to come in on the second.
        this._at = -1;
        this._home = -1;
        this._peek = false;      // shown over a fullscreen window, see peekUpdate
        this._held = false;      // the compositor is kept from unredirecting
        // px of the cards' width shown over a fullscreen window. It follows
        // the fingers, and goes to its target on the spring of the windows.
        this._peekPos = new Spring();
        // The monitor is no longer in fullscreen and the cards are at their
        // place: _peekPos goes on to 0 for the windows alone, see _syncFullscreen.
        this._peekFree = false;
        // The width of the cards while they collapse or expand:
        // {from, to, elapsed, most, step, done}, see reposition().
        //
        // The animation plays COLLAPSE_MS of frames, however long each
        // frame took. Its time starts once the cards have been laid out
        // and drawn in their other style (settle.js). No later frame moves
        // it on by more than COLLAPSE_STEP_FRAMES frames of the monitor.
        //
        // It is not a Clutter transition, which runs on the clock. The
        // first collapse after a login is slower than the later ones
        // (styles and icon sizes that were never used before): with eight
        // windows on two monitors its first frame takes 17 ms and the third
        // comes 31 ms after the second (measured). A transition is then
        // 56% of the way by the third frame, against 36% on a later
        // collapse, which is seen as a collapse that is too fast.
        this._widening = null;
        this._widthItem = {
            tick: dt => {
                const a = this._widening;
                if (!a || !this.actor)
                    return false;
                // The windows wait for their clients, and the cards go on
                // meanwhile if they have not arrived.
                if (a.waiting && a.elapsed >= a.cardsAt + COLLAPSE_MS)
                    return false;
                const step = Math.min(dt * 1000, a.most);
                a.elapsed += step;
                // The cards take their other layout in the frame in which
                // they start to move (_layoutNow). That work, 3 to 4 ms of
                // a frame that took 11 to 12 ms at 2880x1920 and 120 Hz, is
                // done once the frame before has been drawn, in the time
                // the main loop has between two frames, and the cards
                // start in the next frame however long it took.
                if (a.early) {
                    a.elapsed = Math.max(a.elapsed, a.cardsAt);
                } else if (this._layoutLate && a.elapsed < a.cardsAt && a.elapsed + step >= a.cardsAt) {
                    a.early = true;
                    this._layoutAfterPaint(a);
                }
                // The curve of Clutter.AnimationMode.EASE_OUT_CUBIC, from
                // start ms on.
                const eased = (start, ms) => {
                    const t = Math.min(1, Math.max(0, (a.elapsed - start) / ms));
                    return [t, 1 - (1 - t) ** 3];
                };
                const [ct, cs] = eased(a.cardsAt, COLLAPSE_MS);
                if (a.elapsed >= a.cardsAt) {
                    if (!a.cardsOn) {
                        a.cardsOn = true;
                        this._layoutNow();
                    }
                    a.cards(cs);
                }
                if (a.waiting)
                    return true;
                if (!a.windowsDone) {
                    const [wt, ws] = eased(a.windowsAt, WINDOWS_MS);
                    this.tiling.glideStep(ws);
                    if (wt >= 1) {
                        a.windowsDone = true;
                        this.tiling.glideEnd();
                    }
                }
                if (ct < 1 || !a.windowsDone)
                    return true;
                this._widening = null;
                a.done();
                return false;
            },
        };
        // The way of the cards out of view and into view for a fullscreen
        // window, in px: 0 at their place on a monitor they leave, their
        // width when they are out of view at its left edge, which is also
        // out of view at the left edge of the monitor they belong on, and
        // twice their width at their place there. Cards that stay on their
        // monitor go between the last two.
        //
        // It is one motion on the spring of the windows, as the cards
        // shown over a fullscreen window by a swipe have (_peekItem): from
        // one monitor to another the cards leave fast and come to rest as
        // the windows do. As two slides of 250 ms, each from rest to rest,
        // they stood still out of view in the middle, and came to rest at
        // another pace than the windows that made room for them.
        this._way = new Spring();
        this._wayOn = false;
        this._waySince = 0;    // when the way began, monotonic µs
        this._wayFree = false; // the cards have stopped waiting for windows, see _wayDraw
        this._wayGoal = 0;     // where the way ends. Its spring aims short of it at first, see EXIT_AIM
        // Where the way was when the windows of the monitor the cards come
        // to started to go with them (Tiling.roomGlide), null otherwise.
        this._wayGlide = null;
        this._wayItem = {
            tick: (dt, omega, zeta) => {
                if (!this.actor || !this._wayOn)
                    return false;
                this._way.step(Math.min(dt, WAY_STEP_MAX), omega, zeta);
                // At rest the cards still follow a window that keeps them
                // back.
                if (this._wayDraw() || !this._way.atRest)
                    return true;
                this._wayOn = false;
                this._glideStop();
                return false;
            },
        };
        this._peekItem = {
            tick: (dt, omega, zeta) => {
                if (this._peekFree) {
                    this._peekPos.step(dt, omega, zeta);
                    this._peekFree = !this._peekPos.atRest;
                    this.tiling.peekMoved();
                    return this._peekFree;
                }
                if (!this.actor || !this._covered || !this._peek)
                    return false;
                this._peekPos.step(dt, omega, zeta);
                this._peekDraw();
                if (!this._peekPos.atRest)
                    return true;
                this._peekRest();
                return false;
            },
        };
        global.display.connectObject(
            'in-fullscreen-changed', () => this._syncFullscreen(true), this);

        // Do Not Disturb with an end, for both panels.
        this.focus = new Focus();
        this._clock = new ClockCard(this);
        this._minimap = new Minimap(this);
        this._media = new MediaCard(this);
        this._notifications = new NotificationsCard(this);
        this._downloads = new DownloadsCard(this, state?.downloads);
        this._system = new SystemCard(this);
        this._privacy = new PrivacyCard(this);
        this._controls = new ControlsCard(this, state?.background);
        // The calendar, the clocks and the notifications, in place of the
        // shell's calendar popup.
        this._today = new Today(this);
        // AirPods have no card: their case opening nearby, and their
        // connecting, show one next to the sidebar for a moment.
        this._airpodsPopup = new AirPodsPopup(this);
        this._airpodsIds = ['opened', 'closed', 'out', 'arrived'].map(event =>
            this.airpods?.connect(event, pods => this._airpodsPopup[event](pods))).filter(id => id);
        this._cards = [this._clock, this._minimap, this._media, this._notifications,
            this._downloads, this._system, this._privacy, this._controls];
        // The whole of a card stops a click, its padding too.
        for (const card of this._cards)
            card.actor.reactive = true;

        this.actor.add_child(this._clock.actor);
        // The minimap and the cards under it that come and go, each in a
        // slot with the spacing over it, in a box with no spacing of its
        // own: see CardSlot. The cards of the other monitors open and close
        // in theirs as a monitor comes and goes (Minimap._rebuildMonitors).
        const monitors = new CardSlot(this._minimap.monitors, true);
        this._minimap.monitorSlot = monitors;
        this._gapSlots = [monitors, this._media.slot, this._notifications.slot];
        // Never more than its cards: the room left is the spacer's. The
        // card behind the media card expands to fill its stack, and without
        // this that asked the sidebar for room too: the cards at the top
        // took half of the room over the downloads pile, and the
        // notification card stood in the middle of the sidebar.
        const upper = new CardColumn({y_expand: false});
        upper.add_child(this._minimap.actor);
        for (const slot of this._gapSlots)
            upper.add_child(slot);
        this.actor.add_child(upper);
        // The room that is left between the cards at the top and those at
        // the bottom.
        this._spacer = new St.Widget({y_expand: true});
        this._crowded = false;   // the system card is hidden to make room for the pile
        this._systemHeight = 0;
        this._systemShown = null;   // null until the first _syncSystem()
        this._roomId = 0;
        this._spacer.connect('notify::height', () => this.syncRoom());
        this.actor.add_child(this._spacer);
        this.actor.add_child(this._downloads.actor);
        // The system card and the privacy card, each with the spacing
        // under it, and the controls card, in a box with no spacing of its
        // own: see CardSlot.
        this._systemSlot = new CardSlot(this._system.actor);
        this._gapSlots.push(this._privacy.slot);
        const bottom = new CardColumn();
        bottom.add_child(this._systemSlot);
        bottom.add_child(this._privacy.slot);
        bottom.add_child(this._controls.actor);
        this.actor.add_child(bottom);

        Main.layoutManager.connectObject('monitors-changed', () => this.reposition(false), this);
        St.ThemeContext.get_for_stage(global.stage).connectObject(
            'notify::scale-factor', () => this.reposition(false), this);
        // A window dragged over the sidebar becomes a drag of its icon.
        let inside = false;
        this.tiling.dragSink = {
            over: (win, x, y) => {
                const was = inside;
                inside = this._contains(x, y);
                if (inside)
                    this._minimap.windowDragOver(win, x, y);
                else if (was)
                    this._minimap.windowDragLeave();
                return inside;
            },
            drop: (win, x, y) => {
                inside = false;
                return this._minimap.windowDrop(win, x, y);
            },
        };
        // A swipe or a focus key towards the left, past the first column of
        // a fullscreen window, shows the cards. They stay until a swipe or
        // a focus key the other way.
        this.tiling.peekSink = {
            available: monitor => this._covered === true && monitor === this._home,
            // px the windows of a monitor leave for the cards.
            // The strut has no width while a fullscreen window hides the
            // cards (_placeStrut): this is the width it has without one.
            // The primary monitor keeps the room while the cards are on
            // another one, which has it for as long as they are there.
            room: monitor => this._strut && monitor >= 0 &&
                (monitor === Main.layoutManager.primaryIndex || monitor === this._awayIndex())
                ? this._strutWidth : 0,
            // Index of the monitor the cards are on.
            at: () => this.monitor?.index ?? -1,
            amount: () => this._peek || this._peekFree
                ? Math.max(0, Math.min(this._peekPos.value, this._margin() + this._cardWidth())) : 0,
            // px of the cards that can be shown: a pull stops there.
            width: () => this._margin() + this._cardWidth(),
            update: px => this.peekUpdate(px),
            end: velocity => this.peekEnd(velocity),
            hold: () => this.peekHold(),
            stay: velocity => this.peekStay(velocity),
            // Whether the cards are over the fullscreen window to stay.
            held: () => this._covered === true && this._peek && this._peekPos.target > 0,
        };
        this._applyCollapsed();
        // Cards that were shown over a fullscreen window are shown again:
        // reposition() keeps them when it finds the monitor covered.
        this._peek = !!state?.peek;
        this.reposition(false);
    }

    /**
     * The tiling has given the open windows their tiles, which it does
     * after this is enabled (lib/kelpshell.js). The minimap shows them in its
     * first frame.
     */
    windowsAdopted() {
        this._minimap.rebuildNow();
    }

    /** What enable() takes to bring the sidebar back after a lock. */
    get state() {
        return {
            collapsed: this.collapsed,
            // Shown over a fullscreen window, to stay.
            peek: this._covered === true && this._peek && this._peekPos.target > 0,
            // The files of the pile, see DownloadsCard.state.
            downloads: this._downloads.state,
            // The apps without a window, see TrayRow.state.
            background: this._controls.backgroundState,
        };
    }

    disable() {
        this.tiling.dragSink = null;
        this.tiling.peekSink = null;
        this._peekStop();
        this._wayOn = false;
        this.tiling.animator?.remove(this._wayItem);
        this._glideStop();
        this._hold(false);
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
        for (const id of this._airpodsIds)
            this.airpods.disconnect(id);
        this._airpodsIds = [];
        this._airpodsPopup.destroy();
        this._today.destroy();
        this._cancelPrepare();
        this._cancelLayoutAfterPaint();
        if (this._releaseId)
            GLib.source_remove(this._releaseId);
        this._releaseId = 0;
        for (const card of this._cards)
            card.destroy();
        this.focus.destroy();
        Main.layoutManager.removeChrome(this.actor);
        this.tiling.animator?.remove(this._widthItem);
        if (this._widening)
            this.tiling.glideEnd?.();
        this._widening = null;
        this.tiling.fade?.follow(null);
        Main.layoutManager.removeChrome(this._strut);
        if (this._roomId)
            global.compositor.get_laters().remove(this._roomId);
        this._roomId = 0;
        this.actor.destroy();
        this._strut.destroy();
        this._cards = [];
        this.actor = this._strut = this._spacer = null;
    }

    /** The place and size of the strut now, for lib/lockhold.js. */
    get strutRect() {
        if (!this._strut)
            return null;
        const [x, y] = this._strut.get_position();
        const [width, height] = this._strut.get_size();
        return {x, y, width, height};
    }

    /**
     * What of the sidebar is at a stage point, for the window picker of
     * lib/shot.js: null where no card is, {win, cell} on the icon of a
     * window in the minimap, and {} on the rest of a card.
     */
    pick(x, y) {
        const on = actor => {
            if (!actor.mapped)
                return false;
            const [ax, ay] = actor.get_transformed_position();
            const [aw, ah] = actor.get_transformed_size();
            return x >= ax && x < ax + aw && y >= ay && y < ay + ah;
        };
        // No cards: the sidebar is disabled.
        if (this._cards.length === 0)
            return null;
        const cards = [...this._cards.map(card => card.actor), ...this._minimap.monitors.get_children()];
        if (!cards.some(on))
            return null;
        return this._minimap.windowAt(x, y) ?? {};
    }

    /**
     * Where a notification banner goes: {x, y}, its left edge and its top
     * in stage px, next to the notification card. {pending: true} while the
     * card is not laid out yet. null when the sidebar is not shown: the
     * banner is where the config says then.
     */
    bannerAnchor() {
        const card = this._notifications?.actor;
        if (!this.actor?.visible || (this._covered && !this._peek))
            return null;
        // The card comes with the first notification and is laid out in
        // the frame after.
        if (!card?.mapped || !card.has_allocation())
            return {pending: true};
        // The top of the card as it is drawn, inside the bin of its shadow.
        const [, y] = (card._child ?? card).get_transformed_position();
        return {x: this.rightEdge + 8 * scaleFactor(), y};
    }

    /**
     * Call fn when the notification card moves on the screen, as the cards
     * over it change their heights. The card keeps its place in the bin
     * that holds it, so where it is drawn is read after each frame. Returns
     * what stops that.
     */
    onBannerAnchorMoved(fn) {
        const card = this._notifications?.actor;
        if (!card)
            return () => {};
        const top = () => (card._child ?? card).get_transformed_position()[1];
        let last = top();
        const id = global.stage.connect('after-paint', () => {
            const y = top();
            if (y === last)
                return;
            last = y;
            fn();
        });
        return () => global.stage.disconnect(id);
    }

    /** The cards with the icons of the windows, which the picker leaves clear. */
    get windowCards() {
        if (this._cards.length === 0)
            return [];
        return [this._minimap.actor, ...this._minimap.monitors.get_children()];
    }

    /** The other cards, which the picker darkens with what is around the window. */
    get otherCards() {
        const windows = this.windowCards;
        return this._cards.map(card => card.actor).filter(actor => !windows.includes(actor));
    }

    /** Whether a stage point is over the sidebar's column of cards. */
    _contains(x, y) {
        const monitor = this.monitor;
        if (!monitor || (this._covered && !this._peek) || !this.actor.visible)
            return false;
        return x >= monitor.x && x < this.rightEdge &&
            y >= monitor.y && y < monitor.y + monitor.height;
    }

    /** Stage x of the cards' right edge. */
    get rightEdge() {
        return this.actor.x + this._cardWidth() + this._margin();
    }

    /** x of the left edge of the cards. */
    get leftEdge() {
        return this.actor.x + this._margin();
    }

    _margin() {
        return this.config.values.sidebar.margin * scaleFactor();
    }

    /** px the cards still have to widen by in the collapse animation. */
    widthAhead() {
        if (!this.actor)
            return 0;
        return Math.max(0, this._margin() + this._cardWidth() - this.actor.width);
    }

    _cardWidth() {
        const c = this.config.values.sidebar;
        return (this.collapsed ? c.collapsedWidth : c.width) * scaleFactor();
    }

    /**
     * The room over the downloads pile has changed, or what the pile needs
     * of it. The system card is looked at before the next frame: this is
     * called while the cards are laid out.
     */
    syncRoom() {
        if (!this._spacer || this._roomId)
            return;
        this._roomId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._roomId = 0;
            this._syncSystem();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * The system card is hidden while the downloads pile has no room to
     * spread: the pile then lies lower by the height of that card, and
     * spreads into the room that gives. Without this the spread pile lies
     * on the card above it, for example with a notification showing.
     *
     * The room is always the one there would be with the system card
     * shown, so the card does not come back into room that only its own
     * absence made.
     */
    _syncSystem() {
        if (!this.actor)
            return;
        const c = this.config.values.sidebar;
        const system = this._system.actor;
        const slot = this._systemSlot;
        this._system.setPolling(!!c.system);
        const gap = c.gap * scaleFactor();
        slot.gap = gap;
        if (system.visible && slot.share >= 1 && system.has_allocation())
            this._systemHeight = system.get_allocation_box().get_height();
        let crowded = false;
        if (this._downloads.spreadRoom() > 0 && this._spacer.has_allocation()) {
            // From the card over the pile to the pile: the spacer and the
            // spacing on both sides of it, less what the slot has closed
            // by, while it opens or closes. One spacing stays clear over
            // the folder.
            const spacer = this._spacer.get_allocation_box().get_height() + 2 * gap;
            const closed = (1 - slot.share) * ((this._systemHeight ?? 0) + gap);
            const room = c.system ? spacer - closed : spacer;
            // The system card makes way when the five files do not fit
            // with it.
            crowded = c.system && !this._downloads.fitSpread(room - gap);
        }
        this._crowded = crowded;
        const show = c.system && !crowded;
        if (show === this._systemShown)
            return;
        const first = this._systemShown === null;
        this._systemShown = show;
        slot.remove_transition('share');
        if (first || !this.actor.mapped || !St.Settings.get().enable_animations) {
            slot.share = show ? 1 : 0;
            system.visible = show;
            return;
        }
        if (show)
            system.show();
        slot.ease_property('share', show ? 1 : 0, {
            duration: CARD_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (!show)
                    system.hide();
            },
        });
    }

    /**
     * The monitor the cards belong on: the primary one, or, while a
     * fullscreen window covers that, another monitor with no fullscreen
     * window. With every monitor covered it is the primary one, where a
     * swipe shows the cards over the window.
     */
    _homeMonitor() {
        const lm = Main.layoutManager;
        const primary = lm.primaryMonitor;
        if (!primary || !global.display.get_monitor_in_fullscreen(primary.index))
            return primary ?? null;
        return lm.monitors.find(m => m !== primary &&
            !global.display.get_monitor_in_fullscreen(m.index)) ?? primary;
    }

    /** The monitor the cards are drawn on. */
    get monitor() {
        const lm = Main.layoutManager;
        return lm.monitors[this._at] ?? lm.primaryMonitor;
    }

    /**
     * Index of the monitor other than the primary one whose windows leave
     * room for the cards, -1 for none: the one the cards belong on, or
     * the one they have not left yet. Its windows make room before the
     * cards come and take it back once they have gone.
     */
    _awayIndex() {
        const primary = Main.layoutManager.primaryIndex;
        if (this._home >= 0 && this._home !== primary)
            return this._home;
        return this._at !== primary ? this._at : -1;
    }

    /**
     * The cards are out of view on the monitor they leave: they are put on
     * the one they belong on, out of view at its left edge.
     */
    _arrive() {
        const lm = Main.layoutManager;
        const monitor = lm.monitors[this._home] ?? lm.primaryMonitor;
        if (!monitor || !this.actor)
            return;
        const away = this._awayIndex();
        this._at = monitor.index;
        this.actor.set_position(monitor.x, monitor.y);
        this.actor.height = monitor.height;
        this.actor.translation_x = -(this._margin() + this._cardWidth());
        this._airpodsPopup?.relocate();
        if (this._awayIndex() !== away)
            this.tiling.roomChanged();
        else
            this.tiling.fade?.sync();
    }

    reposition(animate) {
        const monitor = this._homeMonitor();
        if (!monitor || !this.actor)
            return;
        // At rest on the monitor they belong on, with no slide.
        const away = this._awayIndex();
        this._at = this._home = monitor.index;
        const c = this.config.values.sidebar;
        this._syncSystem();
        this._downloads.sync();
        this._controls.sync();
        const width = this._margin() + this._cardWidth();
        this.actor.style =
            `padding: ${c.margin}px 0 ${c.margin}px ${c.margin}px; spacing: ${c.gap}px;`;
        this._minimap.monitors.style = `spacing: ${c.gap}px;`;
        for (const slot of this._gapSlots)
            slot.gap = c.gap * scaleFactor();
        this.actor.set_position(monitor.x, monitor.y);
        this.actor.height = monitor.height;
        // The slide in after an unlock (lib/peel.js) is left running: a
        // monitor change at resume stopped it at opacity 0.
        // The strut is the room the windows leave for the cards. It takes
        // its new width in one step: at the start of an animation when it
        // gets narrower, at the end when it gets wider.
        // The cards' shadows end EDGE px before the windows start, where
        // the room between the two leaves the shadows faint by then. The
        // cut goes with the cards, as the windows do.
        const scale = scaleFactor();
        const room = (this.config.values.layout.gap - EDGE) * scale;
        const edgeFor = w => room >= 6 * scale ? w + room : null;
        const fade = this.tiling.fade;
        const animator = this.tiling.animator;
        animator.remove(this._widthItem);
        // The change of width has the windows go with the cards itself.
        this._glideStop();
        // Stopped on the way, by a second press of the key: the windows
        // stay where they are drawn, as the cards do, until the next
        // animation takes both from there. On their springs they would go
        // on to the places they were given while the cards stand still
        // (47 px under the cards in the 80 ms before the cards turn back).
        const stopped = this._widening !== null;
        this._widening = null;
        if (animate && animator.enabled && this.actor.width !== width) {
            const rate = this.actor.peek_stage_views()[0]?.get_refresh_rate() || 60;
            this.actor.setEdge(edgeFor(this.actor.width));
            // What gets smaller moves first, so no window reaches under the
            // cards or past the monitor's edge: windows that get narrower
            // go to their places before the cards widen into the room they
            // left, and windows that get wider wait for the cards to have
            // narrowed. The second starts halfway through the time of the
            // first, which has gone 7/8 of its way then.
            // Each window is asked for its new frame once, see
            // Tiling.glideBegin.
            const grow = width > this.actor.width;
            this._holdBuffers(Math.max(width, this.actor.width));
            const a = this._widening = {
                from: this.actor.width, to: width, elapsed: 0,
                most: COLLAPSE_STEP_FRAMES * 1000 / rate,
                cardsAt: grow ? WINDOWS_MS / 2 : 0,
                windowsAt: grow ? 0 : COLLAPSE_MS / 2,
                cardsOn: false, windowsDone: false,
                waiting: false,
                cards: share => {
                    this.actor.width = a.from + (a.to - a.from) * share;
                    this.actor.setEdge(edgeFor(this.actor.width));
                    fade?.follow(this.actor.width);
                },
                windows: () => {
                    a.waiting = true;
                    // A strut that grows has its width when the cards have
                    // arrived, and the strips take the room before that
                    // (Strip.area). Grown at once, it moved every window
                    // in the work area out of the new strut before its
                    // client had drawn it narrower: its right edge reached
                    // 112 px onto the next monitor, where Firefox drew its
                    // page at that monitor's scale, twice as large.
                    this.tiling.glideBegin(() => {
                        if (grow)
                            this.tiling.roomAhead = {monitor: monitor.index, px: width};
                        else
                            this._strutAt(width);
                    }, () => {
                        if (this._widening !== a)
                            return;
                        a.waiting = false;
                        // Not before windowsAt: windows that get wider
                        // wait for the cards to have narrowed.
                        a.windowsAt = Math.max(a.elapsed, a.windowsAt);
                        animator.add(this._widthItem);
                    });
                },
                done: () => {
                    this._layoutNow();
                    this._holdBuffers(0);
                    this.actor.setEdge(edgeFor(width));
                    this._strutAt(width);
                    this.tiling.glideEnd();
                    fade?.follow(null);
                },
            };
            if (stopped)
                this.tiling.glideEnd();
            afterSettle(this.actor, () => {
                if (this._widening !== a)
                    return;
                // The darkening and the blur under the cards go with them,
                // between the width the sidebar had and the one it gets.
                fade?.follow(this.actor.width, [
                    Math.min(this._strutWidth, width), Math.max(this._strutWidth, width),
                ]);
                // The windows are asked for their new frames now in both
                // directions. Asked at windowsAt when they get wider, the
                // time their clients took to draw the new size came in the
                // middle of a collapse, a pause with the cards at their
                // place and the windows not yet moving, and a collapse
                // took that much longer than an expansion. The cards move
                // meanwhile when they go first.
                a.windows();
                if (!grow)
                    animator.add(this._widthItem);
                if (this._layoutLate)
                    this._prepareLayout();
            });
        } else {
            this._layoutNow();
            this._holdBuffers(0);
            this.actor.width = width;
            this.tiling.roomAhead = null;
            this._strutWidth = width;
            this._placeStrut();
            this.actor.setEdge(edgeFor(width));
            fade?.follow(null);
            if (stopped)
                this.tiling.glideEnd();
        }
        // The transitions were removed above, and the width may have changed.
        this._covered = null;
        this._syncFullscreen(false);
        if (this._awayIndex() !== away)
            this.tiling.roomChanged();
    }

    /**
     * Give the strut its place: the room the windows leave for the cards.
     * It has no width while a window is fullscreen on the sidebar's
     * monitor. The cards are out of view then, and Mutter does not make a
     * window wider than the work area, so a window over the fullscreen one
     * could not be as wide as the monitor (maximize-column there asked for
     * 1900 px on a 1920 px monitor and got 1746). The strips keep the area
     * they have with the strut, see Strip.area in lib/tiling.js.
     *
     * The shell reads the size of its struts when an actor's allocation
     * changes, before the next frame. This strut is hidden under a
     * fullscreen window and gets none, so the shell is asked to read them
     * here. now: it is asked in any case, so the work areas have the new
     * width when this returns.
     */
    /** The strut takes width now, and the strips the room it leaves. */
    _strutAt(width) {
        const ahead = !!this.tiling.roomAhead;
        this.tiling.roomAhead = null;
        if (this._strutWidth === width && !ahead)
            return;
        this._strutWidth = width;
        this._placeStrut(true);
    }

    _placeStrut(now = false) {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || !this._strut)
            return;
        const lifted = global.display.get_monitor_in_fullscreen(monitor.index);
        this._strut.set_position(monitor.x, monitor.y);
        this._strut.set_size(lifted ? 0 : this._strutWidth, monitor.height);
        if (lifted !== this._lifted || now) {
            this._lifted = lifted;
            Main.layoutManager._updateRegions?.();
        }
    }

    /**
     * Slide the cards off the left edge while a window is fullscreen on the
     * sidebar's monitor, and back when it is not, on the spring of the
     * windows (_wayItem).
     *
     * A fullscreen window on the primary monitor sends the cards to
     * another monitor that has none (_homeMonitor), and they return when
     * it is gone. They slide off the left edge of the monitor they leave
     * and in from the left edge of the other one, in the same motion. The
     * windows of a monitor they go to make room at once, on the same
     * spring, and stay ahead of them.
     */
    _syncFullscreen(animate) {
        const actor = this.actor;
        const home = this._homeMonitor();
        if (!actor || !home)
            return;
        const covered = global.display.get_monitor_in_fullscreen(home.index);
        if (covered === this._covered && home.index === this._home)
            return;
        // reposition() asks again for the same state after a change of
        // width. Cards that a swipe had shown over the fullscreen window
        // then stay shown: the collapse button on them would hide them.
        const peek = this._covered === null && covered && this._peek;
        // px the cards had moved the windows over the fullscreen one by.
        const pushed = this._covered === true ? this.tiling.peekSink?.amount() ?? 0 : 0;
        const away = this._awayIndex();
        this._covered = covered;
        this._home = home.index;
        this._placeStrut();
        this._peek = peek;
        this._airpodsPopup?.relocate();
        this._hold(peek);
        const shown = !covered || peek;
        const shift = -(this._margin() + this._cardWidth());
        if (peek)
            this._peekPos.set(-shift);
        else
            this._peekStop();
        // A change to a workspace with no fullscreen window: the cards
        // are at their place there, and the windows of the workspace that
        // is left return on the spring to where they were before the cards
        // came. With the shown width at 0 from this frame they would be
        // there in one frame, while their workspace is still in view.
        if (!covered && pushed > 0 && animate && this.tiling.animator?.enabled) {
            this._peekFree = true;
            this._peekPos.set(pushed);
            this._peekPos.target = 0;
            this.tiling.animator.add(this._peekItem);
        }
        this.tiling.peekMoved();
        actor.remove_transition('translation-x');
        const animator = this.tiling.animator;
        // On the way between two monitors, see _wayItem.
        const under = this._wayOn;
        this._wayOn = false;
        animator?.remove(this._wayItem);
        this._glideStop();
        // The monitor other than the primary one whose windows leave room
        // for the cards from now on.
        const room = this._awayIndex();
        const move = home.index !== this._at;
        const width = -shift;
        if (!animate || !St.Settings.get().enable_animations || !animator?.enabled) {
            if (room !== away)
                this.tiling.roomChanged();
            if (move)
                this._arrive();
            actor.translation_x = shown ? 0 : shift;
            actor.visible = shown;
            this._shadeWith(width);
            return;
        }
        // px of the cards in view now.
        const now = actor.visible ? Math.max(0, Math.min(width + actor.translation_x, width)) : 0;
        // A way that was cut short goes on at the speed the cards have.
        // It counts the other way round on the monitor they leave.
        const leaving = this._way.value < width;
        const speed = under ? this._way.velocity : 0;
        this._way.set(move ? width - now : width + now);
        this._wayGoal = shown ? 2 * width : width;
        this._way.target = move ? Math.min(this._wayGoal, EXIT_AIM * width) : this._wayGoal;
        this._way.velocity = leaving === move ? speed : -speed;
        this._wayOn = true;
        this._waySince = GLib.get_monotonic_time();
        this._wayFree = false;
        if (room !== away && room >= 0 && shown) {
            // The windows of the monitor the cards come to make room in
            // step with them, from here to the end of the way.
            this.tiling.roomGlide(room);
            this._wayGlide = this._way.value;
        } else if (room !== away) {
            this.tiling.roomChanged();
        }
        this._wayDraw();
        animator.add(this._wayItem);
    }

    /** The windows that went with the cards (_wayGlide) go on by themselves. */
    _glideStop() {
        if (this._wayGlide === null)
            return;
        this._wayGlide = null;
        this.tiling.glideEnd();
    }

    /**
     * The cards where _way has them: on the monitor they leave up to their
     * width, on the one they belong on from there. No further into view
     * than the windows leave room for (_fits), unless free. Returns whether
     * a window keeps them back.
     */
    _wayDraw(free = false) {
        const actor = this.actor;
        const width = this._margin() + this._cardWidth();
        // A spring with animation.damping under 1 passes its target. The
        // cards do not pass their place.
        const at = Math.max(0, Math.min(this._way.value, 2 * width));
        if (at >= width && this._at !== this._home) {
            this._arrive();
            // On from the edge of this monitor, at the speed they have.
            this._way.target = this._wayGoal;
        }
        if (this._wayGlide !== null) {
            const all = this._wayGoal - this._wayGlide;
            this.tiling.glideStep(all > 0 ? Math.max(0, Math.min((at - this._wayGlide) / all, 1)) : 1);
        }
        const home = this._at === this._home;
        const asked = home ? Math.max(0, at - width) : width - at;
        let shown = asked;
        if (!free && !this._wayFree) {
            const fits = this._fits();
            if (fits < asked) {
                shown = fits;
                if (GLib.get_monotonic_time() - this._waySince > ROOM_WAIT_MS * 1000) {
                    // The cards go on from where they are drawn.
                    this._wayFree = true;
                    const target = this._way.target;
                    this._way.set(home ? width + shown : width - shown);
                    this._way.target = target;
                }
            }
        }
        actor.translation_x = shown - width;
        // Less than 1 px in view at the end of a way out is out of view.
        actor.visible = shown >= 1 || this._way.target > width;
        this._shadeWith(shown);
        return shown < asked && !this._wayFree;
    }

    /**
     * px of the cards that fit in view on their monitor in this frame,
     * with the gap of the layout between them and the windows that keep
     * clear of them.
     *
     * A window that enters or leaves fullscreen is drawn by the shell on
     * its way for 250 ms, from when its client has drawn its new size, and
     * stays as it was until then. The windows that make room for the cards
     * are on their springs, and one of them waits for its client first
     * (Tiling.freeLeft). Cards that came in on their spring alone were
     * drawn over the edge of such a window for some frames.
     */
    _fits() {
        const width = this._margin() + this._cardWidth();
        const monitor = this.monitor;
        if (!monitor)
            return width;
        const gap = this.config.values.layout.gap * scaleFactor();
        let fits = this.tiling.freeLeft(monitor.index, width + gap - 1) - gap;
        for (const actor of global.get_window_actors()) {
            // The picture of the window as it was, which the shell moves
            // to its new place and fades out.
            const clone = actor.__animationInfo?.clone;
            const win = actor.meta_window;
            if (!clone || win.get_monitor() !== monitor.index)
                continue;
            const done = Main.wm._resizePending?.has(actor) ? 0 : 1 - clone.opacity / 255;
            // The share of the cards' room that a window with its place
            // under them has left by now: the cards go with that window.
            const share = win.fullscreen ? 1 - done : done;
            fits = Math.min(fits, Math.max(clone.x - monitor.x - gap, width * share));
        }
        return Math.max(0, Math.min(fits, width));
    }

    /**
     * The darkening and the blur of the windows under the cards, with px
     * of the cards in view: their edge goes and comes with the cards, as
     * for the overview, which has them away while it is open.
     */
    _shadeWith(px) {
        const fade = this.tiling.fade;
        if (!fade || this._overviewAway)
            return;
        const width = this._margin() + this._cardWidth();
        const out = width > 0 ? 1 - Math.max(0, Math.min(px / width, 1)) : 0;
        fade.slideTo(-out * Math.max(width, fade.reach()));
    }

    /**
     * Over a fullscreen window the compositor can give the display that
     * window alone and skip everything else drawn on it. While the cards
     * are shown there, it is told not to.
     */
    _hold(on) {
        if (on === this._held)
            return;
        this._held = on;
        if (on)
            global.compositor.disable_unredirect();
        else
            global.compositor.enable_unredirect();
    }

    /**
     * The cards over a fullscreen window, pulled px from the left edge.
     * Called for every motion of a swipe, so the cards follow the fingers
     * up to the place they have with no fullscreen window, and stop there.
     * peekStay() leaves them there, peekEnd() sends them back out.
     *
     * A pull further than their width does not move them on: the margin
     * left of the cards would be wider than the one above them.
     */
    peekUpdate(px) {
        const actor = this.actor;
        if (!actor || !this._covered)
            return;
        this._wayEnd();
        const width = this._margin() + this._cardWidth();
        this._peekStop();
        this._peek = true;
        this._airpodsPopup?.relocate();
        this._hold(true);
        actor.remove_transition('translation-x');
        actor.show();
        this._peekPos.set(Math.max(0, Math.min(px, width)));
        this._peekDraw();
    }

    /**
     * The cards spring back out: a swipe or a focus key the other way, a
     * click on a window, a change of workspace, or a swipe that brought
     * them in and did not go far enough. velocity is
     * the speed they had, in px/s, positive when more of them was coming
     * into view.
     */
    peekEnd(velocity = 0) {
        if (!this.actor || !this._covered || !this._peek)
            return;
        this._peekStop();
        this._peekTo(0, velocity);
    }

    /**
     * The fingers lifted after a swipe that brought the cards in: they go
     * on to their place and stay there, until peekEnd(). They do not go
     * back out by themselves when the fingers lift.
     */
    peekStay(velocity = 0) {
        if (!this.actor || !this._covered || !this._peek)
            return;
        this._peekStop();
        this._peekTo(this._margin() + this._cardWidth(), velocity);
    }

    /** A focus key asked for the cards: they come in and stay. */
    peekHold() {
        const actor = this.actor;
        if (!actor || !this._covered)
            return;
        // Cards that still slide out go on from where they are drawn.
        const was = this._wayEnd();
        if (!this._peek)
            this._peekPos.set(was);
        this._peek = true;
        this._airpodsPopup?.relocate();
        this._hold(true);
        actor.remove_transition('translation-x');
        this._peekDraw();
        actor.show();
        this._peekTo(this._margin() + this._cardWidth());
    }

    /**
     * End a way that is not done (_wayItem), with the cards where it
     * leads. Returns the px of them that were in view on the monitor they
     * belong on.
     */
    _wayEnd() {
        if (!this._wayOn)
            return 0;
        const width = this._margin() + this._cardWidth();
        const actor = this.actor;
        const was = this._at === this._home && actor.visible
            ? Math.max(0, Math.min(width + actor.translation_x, width)) : 0;
        this._wayOn = false;
        this.tiling.animator?.remove(this._wayItem);
        this._way.set(this._wayGoal);
        this._wayDraw(true);
        this._glideStop();
        return was;
    }

    /** Send the shown width to target on the spring. */
    _peekTo(target, velocity = this._peekPos.velocity) {
        const pos = this._peekPos;
        const animator = this.tiling.animator;
        if (!animator.enabled) {
            pos.set(target);
            this._peekDraw();
            this._peekRest();
            return;
        }
        pos.target = target;
        pos.velocity = velocity;
        animator.add(this._peekItem);
    }

    _peekDraw() {
        // A spring with animation.damping under 1 passes its target. The
        // cards do not pass their place.
        const width = this._margin() + this._cardWidth();
        this.actor.translation_x = Math.min(this._peekPos.value, width) - width;
        // The windows over the fullscreen one move over by what is shown.
        this.tiling.peekMoved();
    }

    /** The spring came to rest. Out of view, the cards are hidden again. */
    _peekRest() {
        if (this._peekPos.value > 0)
            return;
        this._peek = false;
        this._airpodsPopup?.relocate();
        this.actor.hide();
        this._hold(false);
    }

    /** Stop the spring. */
    _peekStop() {
        this._peekFree = false;
        this.tiling.animator?.remove(this._peekItem);
    }

    /** How far overviewAway() moves the sidebar to the left, px. */
    awayShift() {
        return this._covered !== true ? this._margin() + this._cardWidth() : 0;
    }

    /** Whether a fullscreen window covers the monitor of the cards. */
    get overFullscreen() {
        return this._covered === true;
    }

    /**
     * Whether the cards belong on another monitor than the primary one,
     * which a fullscreen window covers, see _homeMonitor.
     */
    get away() {
        return this._home >= 0 && this._home !== Main.layoutManager.primaryIndex;
    }

    /** Whether the cards are in sight over a fullscreen window. */
    get peeked() {
        return this._covered === true && !!this._peek;
    }

    /**
     * Whether the cards are out of view: over a fullscreen window, not
     * peeked, or sent away for the overview.
     */
    get cardsAway() {
        return this._overviewAway === true || (this._covered === true && !this._peek);
    }

    /**
     * The workspace overview (lib/overview.js) opens: away, the cards
     * slide off the left edge as they do for a fullscreen window and fade
     * out, over ms. Not away, they slide back and fade in. With no ms they
     * are there at once.
     *
     * Over a fullscreen window the place of the cards is the fullscreen
     * slide's and the peek's, so there they only fade. The strut keeps its
     * width: the windows do not move for the overview.
     */
    overviewAway(away, ms = 0) {
        const actor = this.actor;
        if (!actor)
            return;
        // The overview moves the cards from where they rest.
        this._wayEnd();
        this._overviewAway = away;
        this._airpodsPopup?.relocate();
        const slide = this._covered !== true;
        const shift = -(this._margin() + this._cardWidth());
        const opacity = away ? 0 : 255;
        actor.remove_transition('opacity');
        if (slide)
            actor.remove_transition('translation-x');
        if (ms <= 0 || !St.Settings.get().enable_animations) {
            actor.opacity = opacity;
            if (slide)
                actor.translation_x = away ? shift : 0;
            return;
        }
        const props = {opacity, duration: ms, mode: Clutter.AnimationMode.EASE_OUT_CUBIC};
        if (slide)
            props.translation_x = away ? shift : 0;
        actor.ease(props);
    }

    _applyCollapsed() {
        // What a card reads from the layout is read before the style
        // changes: read after it, each read lays out and styles the whole
        // stage again (clutter_actor_get_allocation_box), 2 to 4 ms.
        for (const card of this._cards)
            card.beforeCollapse?.();
        if (this.collapsed)
            this.actor.add_style_class_name('collapsed');
        else
            this.actor.remove_style_class_name('collapsed');
        for (const card of this._cards)
            card.setCollapsed(this.collapsed);
    }

    setCollapsed(collapsed) {
        if (this.collapsed === collapsed)
            return;
        this.collapsed = collapsed;
        // Cards that widen take their wide layout when they start to
        // widen, after the windows have made room (reposition). At their
        // narrow width the icons of that layout ran past their edges.
        this._layoutLate = !collapsed;
        if (collapsed)
            this._applyCollapsed();
        this.reposition(true);
    }

    /**
     * Keep the buffers of the cards' glass at least width wide while the
     * cards change their width, 0 to let them go. They are made at that
     * width when the key is pressed, while nothing moves yet, and not at
     * each step of 64 px on the way, 6 of them in one frame of the motion.
     * They are let go between two frames after the motion, when nothing
     * moves.
     */
    _holdBuffers(width) {
        const glass = this.tiling.glass;
        if (this._releaseId)
            GLib.source_remove(this._releaseId);
        this._releaseId = 0;
        if (!glass || !this.actor)
            return;
        if (width > 0) {
            glass.holdBuffers(this.actor, width);
            return;
        }
        this._releaseId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this._releaseId = 0;
            if (this.actor && !this._widening)
                glass.holdBuffers(this.actor, 0);
            return GLib.SOURCE_REMOVE;
        });
    }

    /** _layoutNow() once the frame being drawn now has been drawn, for widening a. */
    _layoutAfterPaint(a) {
        this._cancelLayoutAfterPaint();
        this._layoutPaintId = global.stage.connect('after-paint', () => {
            this._cancelLayoutAfterPaint();
            if (this._widening !== a)
                return;
            this._layoutNow();
            // The first layout of the cards in their new style, there too.
            this.actor?.get_allocation_box();
        });
    }

    _cancelLayoutAfterPaint() {
        if (this._layoutPaintId)
            global.stage.disconnect(this._layoutPaintId);
        this._layoutPaintId = 0;
    }

    /** The cards take the layout of collapsed, if they wait for it. */
    _layoutNow() {
        this._cancelLayoutAfterPaint();
        this._cancelPrepare();
        if (!this._layoutLate)
            return;
        this._layoutLate = false;
        this._applyCollapsed();
    }

    /**
     * The minimap builds the rows of the layout the cards wait for after
     * the next frame, between two frames of the windows making room: that
     * frame has the time, and the one in which the cards take the layout
     * (_layoutNow) does not (Minimap.prepareCollapsed).
     */
    _prepareLayout() {
        this._cancelPrepare();
        this._preparePaintId = global.stage.connect('after-paint', () => {
            global.stage.disconnect(this._preparePaintId);
            this._preparePaintId = 0;
            this._prepareIdleId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
                this._prepareIdleId = 0;
                if (this._layoutLate)
                    this._minimap?.prepareCollapsed(this.collapsed);
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    _cancelPrepare() {
        if (this._preparePaintId)
            global.stage.disconnect(this._preparePaintId);
        if (this._prepareIdleId)
            GLib.source_remove(this._prepareIdleId);
        this._preparePaintId = this._prepareIdleId = 0;
    }

    /** The controls card, which the AirPods popup is level with. */
    get quickSettingsSource() {
        return this._controls?.actor ?? null;
    }

    /** For lib/warm.js: the two menus of the controls card, see SideMenu.rehearse. */
    rehearseOutputs() {
        return this._controls?.rehearseOutputs() ?? null;
    }

    rehearseBackground() {
        return this._controls?.rehearseBackground() ?? null;
    }

    toggleControlCenter() {
        this._controls?.toggleControlCenter();
    }

    /** Open or close Today, level with anchor, or the clock card. */
    toggleToday(anchor = null) {
        this._today?.toggle(anchor ?? this._clock?.actor);
    }

    /**
     * For lib/warm.js: St computes the styles of the cards in the other
     * state of 'collapsed', which it keeps until the stylesheet changes,
     * and puts them back. Not drawn: no frame comes between. A collapse
     * without them takes 19 ms, with them 3.
     */
    warmCollapsed() {
        const actor = this.actor;
        if (!actor?.get_stage())
            return;
        const styles = widget => {
            if (widget instanceof St.Widget)
                widget.get_theme_node();
            for (const child of widget.get_children())
                styles(child);
        };
        const collapsed = actor.has_style_class_name('collapsed');
        if (collapsed)
            actor.remove_style_class_name('collapsed');
        else
            actor.add_style_class_name('collapsed');
        styles(actor);
        if (collapsed)
            actor.add_style_class_name('collapsed');
        else
            actor.remove_style_class_name('collapsed');
    }

    rehearseToday() {
        return this._today?.rehearse(this._clock?.actor) ?? null;
    }

    /** The rows of the minimap a switch of workspace builds, see Minimap.warmSwitch(). */
    warmSwitch() {
        this._minimap?.warmSwitch();
    }

    rehearseControlCenter() {
        return this._controls?.rehearseControlCenter() ?? null;
    }

    toggleCollapsed() {
        this.setCollapsed(!this.collapsed);
    }
}
