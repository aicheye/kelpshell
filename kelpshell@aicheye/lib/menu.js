// SPDX-License-Identifier: GPL-3.0-or-later

// The one kind of popup beside the sidebar: the menus of the cards and the
// panels (lib/control.js). It is a list level with what it was opened
// from, comes out of the sidebar as the floating cards do (lib/motion.js),
// and can show pages: a row that leads further shows its page in place,
// with a row at the top that leads back, as Control Center on macOS and
// quick settings on Windows 11 do.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {anchorRect, besidePlace} from './apart.js';
import {comeOut, goIn, SLIDE} from './motion.js';
import {easeSettled} from './settle.js';
import {menuRow} from './ui.js';
import {endRehearsal, rehearseAgain} from './warm.js';

const VERTICAL = Clutter.Orientation.VERTICAL;

// The back button on the side of a mouse, as X11 and libinput number it.
const BACK_BUTTON = 8;
// ms: a page that comes in, and the height that follows it.
const PAGE_MS = 200;

// The menus that are open, and what is told when one opens, closes or moves.
const openMenus = new Set();
const watchers = new Set();

function menusChanged() {
    for (const fn of watchers)
        fn();
}

/**
 * Where the open menus are on the stage: [{x, y, width, height}], each at
 * the place it is moving to. A card beside the sidebar keeps clear of them.
 */
export function openMenuRects() {
    const rects = [];
    for (const menu of openMenus) {
        const box = menu._box;
        if (!box?.mapped)
            continue;
        const width = box.width;
        const easing = box.get_transition('height');
        const height = easing ? easing.get_interval().peek_final_value() : box.height;
        const {x, y} = menu._placeFor(width, height);
        rects.push({x, y, width, height});
    }
    return rects;
}

/** Whether a menu is open. */
export function anyMenuOpen() {
    return openMenus.size > 0;
}

/** fn() whenever a menu opens, closes or moves. Returns the function that stops it. */
export function watchMenus(fn) {
    watchers.add(fn);
    return () => watchers.delete(fn);
}

function scaleFactor() {
    return St.ThemeContext.get_for_stage(global.stage).scale_factor;
}

/**
 * A list shown next to the sidebar, level with the actor it was opened
 * from. A press outside it or Escape closes it. A subclass fills this._list
 * in _fill(), and keeps the rows that can be chosen in this._rows, each
 * made with _row() or _add().
 *
 * push(page) shows a page in place of the list: page.title is the text of
 * the row that leads back, page.fill(menu) adds its rows with menu._add()
 * and menu._list as _fill() does, and page.enter() and page.leave(), when
 * there, are called as it is shown and as it is left. Escape, Left and the
 * row at the top lead back.
 */
/**
 * The layout of a menu's surface: its children one under the other from
 * the top, each at its own natural height. A box layout gives them less
 * than that while the menu's height eases to a taller page, and more
 * while it eases to a shorter one, and its rows were drawn squeezed
 * together or moved down; here the rows keep their places and the
 * surface cuts them off.
 */
export const NaturalColumn = GObject.registerClass(
class NaturalColumn extends Clutter.BoxLayout {
    vfunc_allocate(container, box) {
        const width = box.get_width();
        let y = box.y1;
        for (const child of container.get_children()) {
            if (!child.visible)
                continue;
            const [, height] = child.get_preferred_height(width);
            child.allocate(new Clutter.ActorBox({x1: box.x1, y1: y, x2: box.x2, y2: y + height}));
            y += height;
        }
    }
});

export class SideMenu {
    constructor(sidebar, styleClass) {
        this._sidebar = sidebar;
        this._rows = [];
        this._selected = -1;
        this._anchor = null;
        this._pages = [];
        // A panel holds banners back while it is open: they would come
        // in under it (set by lib/control.js and lib/today.js).
        this._blocksBanners = false;
        // A subclass that sets _keepsRows keeps the rows of _fill() from
        // one opening to the next, and calls markStale() when they no
        // longer show what is: new rows are drawn for the first time in
        // the first frame of the opening, 5 to 8 ms for Control Center.
        // _rehearsalName: its name in lib/warm.js, which builds and draws
        // rows that went out of date while the menu was closed.
        this._keepsRows = false;
        this._rowsFresh = false;
        this._rehearsalName = null;
        this.isOpen = false;

        // A Clutter.Actor and not an St.Widget: an St.Widget takes
        // :insensitive when it stops being reactive and :focus with the key
        // focus, and either change computes the styles of every actor in
        // it again (9 and 8 ms for Control Center).
        this._overlay = new Clutter.Actor({reactive: true, visible: false});
        // As in lib/downloads.js: a press outside closes the menu, the
        // focus goes to what was pressed, and the event is not stopped.
        this._overlay.connect('button-press-event', (_a, event) => {
            // The mouse's back button leads back a page, as Escape does.
            if (event.get_button() === BACK_BUTTON) {
                if (this._pages.length > 0)
                    this.pop();
                return Clutter.EVENT_STOP;
            }
            if (!this._box.contains(global.stage.get_event_actor(event))) {
                const [x, y] = event.get_coords();
                this.close();
                this._sidebar.tiling.focusAt(x, y);
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._overlay.connect('key-press-event', (_a, event) => this._onKey(event));

        this._list = new St.BoxLayout({style_class: 'kelp-side-list', orientation: VERTICAL});
        this._surface = new St.Widget({
            style_class: `kelp-card kelp-side-menu ${styleClass}`,
            layout_manager: new NaturalColumn({orientation: VERTICAL}),
            reactive: true,
            // While the height eases after a page turn, the rows of the
            // taller page stay inside the material and its shadow, at
            // their places (NaturalColumn).
            clip_to_allocation: true,
        });
        this._surface.add_child(this._list);
        this._box = sidebar.backdrop.wrap(this._surface, 'kelp-shadow-float', {});
        this._overlay.add_child(this._box);
        // The height is only right once the list has been laid out, and a
        // row that comes or goes changes it.
        this._box.connect('notify::height', () => this._place());
        Main.layoutManager.addTopChrome(this._overlay);
        // Under the dialogs of the shell, so a dialog opened from the menu
        // (Restart… on the power page) dims it with the rest of the screen,
        // and the menu is there as it was once the dialog closes.
        Main.uiGroup.set_child_below_sibling(this._overlay, Main.layoutManager.modalDialogGroup);
    }

    destroy() {
        this.close(false);
        Main.layoutManager.removeChrome(this._overlay);
        this._overlay.destroy();
        this._overlay = this._box = this._surface = this._list = null;
    }

    /** anchor: the actor the menu is level with. */
    toggle(anchor) {
        if (this.isOpen)
            this.close();
        else
            this.open(anchor);
    }

    /**
     * For lib/warm.js: the menu with its rows, at the place it opens at
     * from anchor, not shown. null while it is open.
     */
    rehearse(anchor) {
        const monitor = Main.layoutManager.primaryMonitor;
        // Visible after a close for as long as it fades.
        if (this.isOpen || !monitor || !this._overlay || this._overlay.visible)
            return null;
        this._anchor = anchor;
        this._ensureRows(true);
        this._markEnds();
        this._overlay.set_position(monitor.x, monitor.y);
        this._overlay.set_size(monitor.width, monitor.height);
        this._place();
        // Drawn at all only when it is not see-through, see lib/warm.js.
        this._box.opacity = 255;
        this._box.translation_x = 0;
        return {actor: this._overlay, isOpen: () => this.isOpen};
    }

    /** The list has changed: the rows of an open menu follow it. */
    /**
     * Fill the page again. A change of height (a group that opens under
     * a row, as the controls of AirPods) eases over PAGE_MS, as a page
     * turn does.
     */
    _rebuild() {
        if (!this.isOpen)
            return;
        const from = this._box.height;
        this._fillPage();
        if (!this._turning)
            this._easeHeight(from);
    }

    /** The list of _fill(), built again unless it is kept and up to date. */
    _ensureRows(arg) {
        if (this._keepsRows && this._rowsFresh) {
            // Texts that follow the clock, as "5m".
            this._refreshRows?.();
            return;
        }
        this._fill(arg);
        this._rowsFresh = this._keepsRows;
    }

    /** The kept rows no longer show what is (_keepsRows). */
    markStale() {
        this._rowsFresh = false;
        if (!this.isOpen && this._rehearsalName)
            rehearseAgain(this._rehearsalName);
    }

    _clearSelection() {
        this._selected = -1;
        for (const row of this._rows)
            row.actor.remove_style_pseudo_class('selected');
    }

    /** The page on top, or the list of _fill() when there is none. */
    _fillPage() {
        const page = this._pages.at(-1);
        if (!page) {
            this._fill(false);
            this._rowsFresh = this._keepsRows;
            this._markEnds();
            return;
        }
        this._rowsFresh = false;
        this._list.destroy_all_children();
        this._rows = [];
        this._selected = -1;
        this._add(menuRow({icon: 'go-previous-symbolic', title: page.title, styleClass: 'kelp-row-back'}),
            () => this.pop());
        page.fill(this);
        this._markEnds();
    }

    /**
     * Give the first and the last group of the list their :first-child and
     * :last-child now. St sets them only at the next layout, and the height
     * the menu eases to is read before that: with the last group's room
     * under it, 12 px too tall, so the menu grew and then jumped back.
     */
    _markEnds() {
        const children = this._list.get_children();
        children.forEach((child, i) => {
            for (const [name, on] of [['first-child', i === 0], ['last-child', i === children.length - 1]]) {
                if (on)
                    child.add_style_pseudo_class(name);
                else
                    child.remove_style_pseudo_class(name);
            }
        });
    }

    /** Show page in place of what is shown, see the class comment. */
    push(page) {
        if (!this.isOpen)
            return;
        // A page has its own height, with no room kept empty: the menu
        // takes it and moves to its place for it (_easeHeight()).
        this._pages.push(page);
        page.enter?.();
        this._turn(1);
    }

    /** Back to what was shown before the page on top. */
    pop() {
        const page = this._pages.pop();
        if (!page)
            return;
        page.leave?.();
        this._turn(-1);
    }

    /** Leave every page, the one on top first. */
    _leaveAll() {
        for (const page of this._pages.reverse())
            page.leave?.();
        this._pages = [];
    }

    /**
     * Fill the menu for the page that is now on top. The rows come in
     * SLIDE px from the side the page lies on (1: further, -1: back) as
     * they fade in, and the menu takes its new height over the same time.
     */
    _turn(direction) {
        const from = this._box.height;
        this._fillPage();
        this._list.remove_all_transitions();
        this._list.opacity = 0;
        this._list.translation_x = direction * SLIDE * scaleFactor();
        this._list.ease({
            opacity: 255,
            translation_x: 0,
            duration: PAGE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
        this._easeHeight(from);
    }

    /** From height from to the height of what is shown, moving to its place over the same time. */
    _easeHeight(from) {
        const [, to] = this._box.get_preferred_height(this._box.width);
        if (Math.abs(to - from) < 1 && !this._turning) {
            this._box.height = -1;
            return;
        }
        // The menu moves to its place for the page over the same time.
        const monitor = Main.layoutManager.primaryMonitor;
        const target = monitor ? this._placeFor(this._box.width, to) : null;
        this._turning = true;
        this._box.remove_transition('y');
        if (target) {
            this._box.x = target.x - monitor.x;
            this._box.ease({
                y: target.y - monitor.y,
                duration: PAGE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }
        this._box.remove_transition('height');
        this._box.height = from;
        this._box.ease({
            height: to,
            duration: PAGE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onStopped: finished => {
                this._turning = false;
                if (finished && this._box) {
                    this._box.height = -1;
                    this._place();
                }
            },
        });
        // The place it moves to, see openMenuRects().
        menusChanged();
    }

    open(anchor) {
        const monitor = Main.layoutManager.primaryMonitor;
        if (this.isOpen || !monitor)
            return;
        endRehearsal(this._overlay);
        const grab = Main.pushModal(this._overlay, {actionMode: Shell.ActionMode.POPUP});
        if (!grab)
            return;
        this._grab = grab;
        this.isOpen = true;
        openMenus.add(this);
        this._anchor = anchor;
        // A menu is placed beside the card it opened from: when that card
        // goes (Clear All takes the notifications card), the menu goes
        // with it, and is not left at the bottom of the screen.
        const gone = () => {
            if (!anchor.mapped)
                this.close();
        };
        anchor?.connectObject('notify::mapped', gone, 'destroy', () => this.close(), this);
        this._watchedAnchor = anchor ?? null;
        // A page turn that was cut short by a close left a height.
        this._box.remove_transition('height');
        this._box.remove_transition('y');
        this._turning = false;
        this._box.height = -1;
        if (this._blocksBanners)
            Main.messageTray.bannerBlocked = true;
        this._ensureRows(false);
        this._clearSelection();
        this._markEnds();

        this._overlay.set_position(monitor.x, monitor.y);
        this._overlay.set_size(monitor.width, monitor.height);
        this._overlay.reactive = true;
        // Shown before it is placed: hidden, the list reports a wrong
        // height until it has been shown once.
        this._overlay.show();
        this._place();
        this._overlay.grab_key_focus();

        const entrance = this._entrance();
        if (!entrance) {
            // Out of the sidebar as the floating cards come (lib/motion.js).
            comeOut(this._box, 0, {fresh: true});
            return;
        }
        this._box.remove_all_transitions();
        this._box.opacity = 0;
        const [property, offset, duration] = entrance;
        this._box[property] = offset * scaleFactor();
        // Once the first frame is drawn, see settle.js.
        easeSettled(this._box, {
            opacity: 255,
            [property]: 0,
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    /**
     * How the menu comes in: [the translation it moves along, where it
     * starts in logical px, ms], or null to come out of the sidebar and go
     * back into it as the floating cards do (lib/motion.js).
     */
    _entrance() {
        return null;
    }

    close(animate = true) {
        if (!this.isOpen)
            return;
        this.isOpen = false;
        openMenus.delete(this);
        menusChanged();
        this._watchedAnchor?.disconnectObject(this);
        this._watchedAnchor = null;
        this._leaveAll();
        // Closed on a page: the list is built and drawn again before the
        // next opening.
        if (this._keepsRows && !this._rowsFresh)
            this.markStale();
        if (this._blocksBanners)
            Main.messageTray.bannerBlocked = false;
        Main.popModal(this._grab);
        this._grab = null;
        // The pointer is over what is under the menu again at once, and
        // not only when the menu has faded.
        this._overlay.reactive = false;
        if (!this._entrance()) {
            goIn(this._box, {
                animate,
                onStopped: finished => {
                    if (finished)
                        this._overlay.hide();
                },
            });
            return;
        }
        this._box.remove_all_transitions();
        if (!animate) {
            this._overlay.hide();
            return;
        }
        this._box.ease({
            opacity: 0,
            duration: 100,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => this._overlay.hide(),
        });
    }

    /** Next to the cards as the floating cards are, see besidePlace() in lib/apart.js. */
    _place() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!this._box || !this._anchor || !monitor || this._turning)
            return;
        const [, , width, height] = this._box.get_preferred_size();
        const {x, y} = this._placeFor(width, height);
        this._box.set_position(x - monitor.x, y - monitor.y);
        if (this.isOpen)
            menusChanged();
    }

    /** The place on the stage of the menu at width x height: level with the actor it opened from. */
    _placeFor(width, height) {
        return besidePlace(this._sidebar, width, height, anchorRect(this._anchor));
    }

    /**
     * A row that can be chosen: row.actor is the button, row.run() is what
     * a click on it or Return does. The row under the pointer is the
     * chosen one, and a row the pointer leaves is chosen no longer.
     */
    _row(row) {
        row.actor.connect('clicked', () => row.run());
        row.actor.connect('motion-event', () => {
            const index = this._rows.indexOf(row);
            if (index >= 0 && index !== this._selected)
                this._select(index);
            return Clutter.EVENT_PROPAGATE;
        });
        // Only this row is touched: a menu that fills again destroys its
        // rows one by one, and the row under the pointer gets this as it
        // goes, while the rows before it in this._rows are destroyed.
        row.actor.connect('leave-event', (_a, event) => {
            const to = event.get_related();
            if (this._rows[this._selected] === row && !(to && row.actor.contains(to))) {
                this._selected = -1;
                row.actor.remove_style_pseudo_class('selected');
            }
            return Clutter.EVENT_PROPAGATE;
        });
        return row;
    }

    /**
     * Add a row made with menuRow() (lib/ui.js); run(): what a click or
     * Return does. parent: where it goes, the list or a group in it.
     */
    _add(row, run, parent = this._list) {
        parent.add_child(row.actor);
        this._rows.push(this._row({actor: row.actor, run}));
    }

    _select(index) {
        const n = this._rows.length;
        if (n === 0)
            return;
        // Past rows that are not shown, as of a closed group, the way the
        // keys go.
        const step = index < this._selected ? -1 : 1;
        let at = (index + n) % n;
        for (let i = 0; i < n && !this._rows[at].actor.is_mapped(); i++)
            at = (at + step + n) % n;
        this._selected = at;
        this._rows.forEach((row, i) => {
            if (i === this._selected)
                row.actor.add_style_pseudo_class('selected');
            else
                row.actor.remove_style_pseudo_class('selected');
        });
    }

    _onKey(event) {
        const at = this._selected;
        switch (event.get_key_symbol()) {
        case Clutter.KEY_Escape:
            if (this._pages.length > 0)
                this.pop();
            else
                this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Left:
        case Clutter.KEY_BackSpace:
            if (this._pages.length === 0)
                return Clutter.EVENT_PROPAGATE;
            this.pop();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down:
        case Clutter.KEY_Tab:
            this._select(at + 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Up:
        case Clutter.KEY_ISO_Left_Tab:
            this._select(at < 0 ? -1 : at - 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
            this._rows[at]?.run();
            return Clutter.EVENT_STOP;
        default:
            return Clutter.EVENT_PROPAGATE;
        }
    }
}
