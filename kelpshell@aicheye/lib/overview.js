// SPDX-License-Identifier: GPL-3.0-or-later

// The workspace overview (Super+O): every workspace of the primary monitor
// as one row, each row its strip of columns drawn smaller, in their order
// and at their widths, with the windows of a column stacked as they are.
// Each other monitor has an overview of its own on it, at the same time:
// one row without a number, as it has the one strip. A window is dragged
// from one monitor's rows to another's.
// The row of the active workspace is lit, and an empty workspace is an
// empty row.
//
// It opens out of the screen as it is: the sidebar slides off the left
// edge and fades, the windows of the active workspace fly from where they
// are drawn to their places in its row, one shortly after another and a
// little past their places before they settle, and the other rows come in
// from above and below, row after row, growing to their size. The
// wallpaper stays, a little darker; each row is a light tint over it with
// a hairline round it, with no blur, so nothing under the overview shows. It closes the same way back: the windows of the
// workspace that was picked fly to their real places and sizes, the other
// rows go back out, and the sidebar slides back in.
//
// A window under the pointer grows a little and has a close and a minimize
// button in its top right corner. Minimized windows are at the end of the
// row of their workspace, faded; a click brings one back.
//
// A click on a window focuses it, on its workspace, with its column in
// view. A click on a row elsewhere goes to that workspace, a click outside
// the rows, Escape or the key again goes back. A window dragged to a place
// between two columns, on its row or another, goes there when it is
// dropped: the other windows move over to where they will be while it is
// held. Rows that do not fit on the monitor scroll with the wheel.
//
// The windows are live clones of their surfaces. The real windows of the
// monitor are covered by a picture of the wallpaper while it is open (the
// shell's own workspace slide is drawn in the same place, under it), so
// what is left of them on the screen is what the clones show.
//
// Every motion is a translation, a scale or an opacity: the rows rest at
// their places, where they are laid out, and are moved from there.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {isLight} from './config.js';
import {CornerEffect, CornerOverlay, HAVE_SNIPPETS, OUTLINE, OUTLINE_LIGHT, Thumbnail} from './corners.js';
import {visibleRect} from './crop.js';
import {afterSettle} from './settle.js';
import {endRehearsal} from './warm.js';
import {HOVER_MS} from './motion.js';
import {namedWorkspaces, workspaceName} from './wsnames.js';

// Sizes, px before the scale factor.
const OUTER = 24;              // from the edges of the monitor to the rows
const ROW_GAP = 12;            // between two rows
const ROW_PAD = 12;            // between the edge of a row and its windows
const GUTTER = 40;             // at both sides of a row: the workspace number is in the left one
const UNSEEN_ICON = 192;       // on the card of a window that has no picture yet, scaled with the window
const NAMED_GUTTER = 108;      // the same while a workspace has a name, which is under its number
const MIN_ROW = 140;           // the lowest a row gets; more rows than fit scroll
const MAX_SCALE = 0.42;        // the largest a strip is drawn, of its real size
const SLIDE = 48;              // a row comes in from this far above or below its place
const ROW_FROM = 0.96;         // the scale a row comes in from and goes out to
const DRAG_THRESHOLD = 8;      // the pointer moves this far with the button down for a drag

// ms, before the slow-down of the animation settings.
const FLY_MS = 420;            // the opening: a window of the active workspace to its place
const BACK_MS = 360;           // the closing: a window to its real place and size
const DIM_MS = 300;            // the darkening of the wallpaper, in and out
const FLOAT_MS = 200;          // a window on no strip fades where it is
const SIDEBAR_MS = 320;        // the sidebar out and back
const FROST_MS = 150;          // the blur under the sidebar out as it opens
const MOVE_MS = 200;           // windows to new places after a change
const SHIFT_MS = 150;          // windows making room for one that is dragged
const HOVER_GROW = 8;          // px a window under the pointer grows by at its widest side, each way
const WINDOW_GAP = 24;         // px between two windows of a row: a grown one keeps 8 px from the next
const CONTROLS_OUT = 0.35;     // share of the buttons' height they stand out of the window's corner
const CONTROLS_FROM = 0.85;    // the scale the buttons come in from
// After Close, how long a window may stay before it is taken to be asking.
const ASK_MS = 700;
const MINIMIZED_OPACITY = 140; // a minimized window, at the end of its row
const SCROLL_MS = 120;
// A workspace that goes away, as a row of the sidebar's list does: its row
// slides REMOVE_SHIFT of its width to the left and fades over
// REMOVE_SLIDE_MS, then the rows under it move up over REMOVE_CLOSE_MS.
const REMOVE_SHIFT = 0.25;
const REMOVE_SLIDE_MS = 250;
const REMOVE_CLOSE_MS = 300;
const SCROLL_STEP = 0.5;       // of a row: one step of the wheel

// How far a window flies past its place: the c1 of an ease-out-back
// curve. 0.7 goes 1.8 % past.
const OVERSHOOT = 0.7;

// The curves, from progress 0..1 to the share of the way.
const EASE = {
    cubic: t => 1 - (1 - t) ** 3,
    quint: t => 1 - (1 - t) ** 5,
    expo: t => t >= 1 ? 1 : 1 - 2 ** (-10 * t),
    inOutQuad: t => t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2,
    back: t => {
        const u = t - 1;
        return 1 + (OVERSHOOT + 1) * u ** 3 + OVERSHOOT * u ** 2;
    },
};
const WINDOW_TYPES = new Set([
    Meta.WindowType.NORMAL, Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY,
]);

function scaleFactor() {
    return St.ThemeContext.get_for_stage(global.stage).scale_factor;
}

function lerp(a, b, t) {
    return a + (b - a) * t;
}

function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}

/** px a row at index slides from or to, beside the row at from. */
function slideOf(index, from) {
    return Math.sign(index - from) * SLIDE * scaleFactor();
}

/**
 * rect as it is drawn while its row, at row, is at scale s around its
 * middle and dy px off its place, clear.
 */
function aroundRow(rect, row, s, dy) {
    const cx = row.x + row.w / 2;
    const cy = row.y + row.h / 2;
    return {
        x: cx + (rect.x - cx) * s, y: cy + (rect.y - cy) * s + dy,
        w: rect.w * s, h: rect.h * s, o: 0,
    };
}

// The round corners of a window and its outline, as on the strip, and the
// darkening under the sidebar (lib/edgefade.js), which fades with the
// sidebar as it goes and comes back.
const WindowCorners = CornerEffect;

export class Overview {
    constructor({config, backdrop, tiling}) {
        this._config = config;
        this._backdrop = backdrop;
        this._tiling = tiling;
        this.isOpen = false;
        this._nodes = new Set();     // what moves: {kind, actor, now, from, to, ...}
        this._thumbs = new Map();    // Meta.Window -> node
        this._rows = new Map();      // workspace -> node
        this._pool = [];             // row widgets that are not used now
        this.sidebar = null;         // lib/sidebar.js, set by lib/kelpshell.js
        this._away = false;          // the sidebar is sent away for the overview
    }

    enable() {
        // A Clutter.Actor and not an St.Widget: an St.Widget takes
        // :insensitive when it stops being reactive and :focus with the key
        // focus, and either change computes the styles of every actor in
        // it again (9 and 8 ms for Control Center).
        this._overlay = new Clutter.Actor({
            reactive: true,
            clip_to_allocation: true,
            visible: false,
        });
        // A light darkening of the wallpaper, which stays in view: the
        // picture of it that covers the windows (_cover) is under it.
        this._veil = new St.Widget({style_class: 'kelp-overview-shade'});
        this._rowLayer = new Clutter.Actor();
        this._windowLayer = new Clutter.Actor();
        this._overlay.add_child(this._veil);
        this._overlay.add_child(this._rowLayer);
        this._overlay.add_child(this._windowLayer);
        // Close and minimize, over the window under the pointer.
        this._controls = new St.BoxLayout({
            style_class: 'kelp-overview-controls', opacity: 0, visible: false, reactive: true,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
        });
        const button = (icon, name, fn, style = '') => {
            const b = new St.Button({
                style_class: `kelp-overview-button ${style}`,
                child: new St.Icon({icon_name: icon}),
                can_focus: false,
                accessible_name: name,
            });
            b.connect('clicked', () => {
                const win = this._hover?.win;
                if (win && this.isOpen && !this._closing)
                    fn(win);
            });
            return b;
        };
        this._controls.add_child(button('window-minimize-symbolic', 'Minimize', win => win.minimize()));
        this._controls.add_child(button('window-close-symbolic', 'Close',
            win => this._closeWindow(win)));
        this._controls.add_child(button('application-exit-symbolic', 'Force Quit',
            win => win.kill(), 'kelp-overview-kill'));
        this._controls.connect('leave-event', (_a, event) => {
            if (!this._isHoverActor(event.get_related()))
                this._setHover(null);
            return Clutter.EVENT_PROPAGATE;
        });
        this._overlay.add_child(this._controls);

        this._overlay.connect('button-press-event', (_a, event) => this._onPress(event));
        this._overlay.connect('motion-event', (_a, event) => this._onMotion(event));
        this._overlay.connect('button-release-event', (_a, event) => this._onRelease(event));
        this._overlay.connect('scroll-event', (_a, event) => this._onScroll(event));
        this._overlay.connect('key-press-event', (_a, event) => this._onKey(event));
        // In the shell's group under the sidebar, put there at each open:
        // the sidebar slides out over the overview and back in over it, as
        // it is over the windows.
        Main.layoutManager.uiGroup.add_child(this._overlay);

        this._tiling.onChanged(this._changedFn = () => this._queueSync());
        global.workspace_manager.connectObject(
            'notify::n-workspaces', () => this._queueSync(),
            'workspaces-reordered', () => this._queueSync(),
            this);
    }

    disable() {
        this.close(null, {animate: false});
        global.workspace_manager.disconnectObject(this);
        this._tiling.offChanged(this._changedFn);
        if (this._syncId)
            global.compositor.get_laters().remove(this._syncId);
        this._syncId = 0;
        this._overlay.destroy();
        this._overlay = this._veil = this._controls = null;
        this._hover = this._controlsNode = null;
        this.sidebar = null;
        this._rowLayer = this._windowLayer = null;
        this._rows.clear();
        this._pool = [];
    }

    toggle() {
        if (this.isOpen)
            this.close();
        else if (Main.actionMode === Shell.ActionMode.NORMAL)
            this.open();
    }

    /**
     * For lib/warm.js: the rows and the wallpaper as they open, without the
     * windows. null while it is open or closing.
     */
    rehearse() {
        if (this.isOpen || !this._overlay || this._overlay.visible || this._closing)
            return null;
        const monitor = this._monitor();
        if (!monitor)
            return null;
        this._place(monitor);
        const layout = this._layout(this._model());
        this._syncRows(layout);
        for (const node of this._nodes)
            this._apply(node, node.to);
        return {actor: this._overlay, isOpen: () => this.isOpen || !!this._closing};
    }

    _monitor() {
        return Main.layoutManager.primaryMonitor;
    }

    /**
     * The overlay over every monitor: the primary one, monitor, has the
     * rows of the workspaces, each other monitor its own row.
     */
    _place(monitor) {
        this._monitorRect = monitor;
        const all = this._bounds();
        this._origin = {x: all.x, y: all.y};
        this._overlay.set_position(all.x, all.y);
        this._overlay.set_size(all.width, all.height);
        this._veil.set_size(all.width, all.height);
    }

    /** The rectangle round every monitor, in the stage's coordinates. */
    _bounds() {
        const ms = Main.layoutManager.monitors;
        const x = Math.min(...ms.map(m => m.x));
        const y = Math.min(...ms.map(m => m.y));
        const x1 = Math.max(...ms.map(m => m.x + m.width));
        const y1 = Math.max(...ms.map(m => m.y + m.height));
        return {x, y, width: x1 - x, height: y1 - y};
    }

    /** The rectangle of monitor index in the overlay's coordinates. */
    _inOverlay(index) {
        const m = Main.layoutManager.monitors[index] ?? this._monitorRect;
        const o = this._origin ?? {x: 0, y: 0};
        return {x: m.x - o.x, y: m.y - o.y, width: m.width, height: m.height};
    }

    // ---- opening and closing ----

    open() {
        if (this.isOpen)
            return;
        const monitor = this._monitor();
        if (!monitor) {
            console.log('kelpshell: overview: no monitor to open on');
            return;
        }
        this._finishClose();
        endRehearsal(this._overlay);
        const grab = Main.pushModal(this._overlay, {actionMode: Shell.ActionMode.POPUP});
        if (!grab) {
            console.log('kelpshell: overview: no grab');
            return;
        }
        this._grab = grab;
        this.isOpen = true;
        this._scrollY = 0;
        this._press = this._drag = this._rowDrag = null;
        this._place(monitor);
        this._cover();
        this._stack();

        const active = global.workspace_manager.get_active_workspace();
        this._openedOn = active;
        const model = this._model();
        this._signature = this._signatureOf(model);
        this._scrollToRow(model, active.index());
        const layout = this._layout(model);
        this._syncRows(layout);
        this._syncThumbs(layout);
        this._floats = this._floatingThumbs(active);

        // Where each part starts, and when and how it goes: the windows of
        // the active workspace where they are drawn, the nearest the middle
        // of the monitor first; the rows a little smaller and clear, those
        // of other workspaces off their places above or below, one after
        // another out from the active one; the windows of other workspaces
        // where they are on their workspace, which is a whole screen above
        // or below for each workspace between (_awayRect), at full size;
        // the windows on no strip where they are, to fade there.
        const activeIndex = active.index();
        const indexOf = ws => ws?.index() ?? activeIndex;
        const rowStart = ws => {
            const to = this._rows.get(ws)?.to;
            return to && {to, dy: slideOf(indexOf(ws), activeIndex)};
        };
        // Everything moves together, on one curve with no overshoot: a
        // stagger and a bounce made the windows look loose.
        const rowTiming = () => ({ms: FLY_MS, ease: EASE.quint});
        const flying = [];
        for (const node of this._nodes) {
            const to = node.to;
            if (node.kind === 'veil') {
                node.now = {...to, o: 0};
                node.timing = {ms: DIM_MS};
            } else if (node.kind === 'thumb' && node.win.minimized) {
                // Not on the screen: it fades in at its place.
                node.now = {...to, o: 0};
                node.timing = rowTiming(node.ws);
            } else if (node.kind === 'thumb' && (node.ws === active || node.ws?.monitor !== undefined)) {
                // Of another monitor: from where it is there, off this one.
                node.now = this._drawnRect(node.win, to.o) ?? {...to, o: 0};
                flying.push(node);
            } else if (node.kind === 'float') {
                node.now = {...node.now};
                node.timing = {ms: FLOAT_MS};
            } else if (node.kind === 'row') {
                const dy = slideOf(indexOf(node.ws), activeIndex);
                node.now = {...to, y: to.y + dy, s: ROW_FROM, o: 0};
                node.timing = rowTiming(node.ws);
            } else if (node.kind === 'thumb' && node.ws &&
                       this._awayRect(node.win, indexOf(node.ws) - activeIndex, to.o)) {
                // As the windows of the active workspace go.
                node.now = this._awayRect(node.win, indexOf(node.ws) - activeIndex, to.o);
                flying.push(node);
            } else {
                const row = rowStart(node.ws);
                node.now = row ? aroundRow(to, row.to, ROW_FROM, row.dy) : {...to, o: 0};
                node.timing = rowTiming(node.ws);
            }
            this._apply(node, node.now);
        }
        for (const node of flying)
            node.timing = {ms: FLY_MS, ease: EASE.quint};
        this._raiseActive(active);

        this._overlay.reactive = true;
        this._overlay.show();
        this._overlay.grab_key_focus();
        // Once the first frame, which looks as the screen did, is drawn.
        afterSettle(this._overlay, () => {
            if (!this.isOpen)
                return;
            this._sidebarAway(true, SIDEBAR_MS);
            // Windows under the pointer grow once they are in their rows,
            // not on their way there.
            this._animate(FLY_MS);
            clearTimeout(this._settleId);
            this._settleId = setTimeout(() => {
                this._settleId = 0;
                this._settled = this.isOpen;
            }, adjustAnimationTime(FLY_MS));
        });
    }

    /**
     * Close into a workspace: win gets the focus, or with none the
     * workspace at index is shown. Neither: back to where it opened.
     */
    /**
     * Asks win to close. An app that asks first, about unsaved work, opens
     * a dialog or keeps the window open: the overview then closes onto it,
     * so the question can be answered.
     */
    _closeWindow(win) {
        this._endAsk();
        const display = global.display;
        const ask = shown => {
            this._endAsk();
            if (this.isOpen && !this._closing)
                this.close(shown);
        };
        // A dialog can get its parent after it is created, by when it is
        // shown, and that sends no notify.
        const created = display.connect('window-created', (_d, w) => {
            const check = () => {
                if (w.get_transient_for() === win)
                    ask(w);
            };
            check();
            w.connectObject('shown', check, this);
        });
        const unmanaged = win.connect('unmanaged', () => this._endAsk());
        const id = setTimeout(() => ask(win), ASK_MS);
        this._ask = () => {
            display.disconnect(created);
            for (const w of display.list_all_windows())
                w.disconnectObject(this);
            win.disconnect(unmanaged);
            clearTimeout(id);
        };
        win.delete(global.get_current_time());
    }

    _endAsk() {
        this._ask?.();
        this._ask = null;
    }

    close(win = null, {index = null, animate = true} = {}) {
        this._endAsk();
        if (!this.isOpen)
            return;
        this.isOpen = false;
        this._settled = false;
        clearTimeout(this._settleId);
        this._settleId = 0;
        this._endDrag(false);
        // A held row goes back: the order stays as it was.
        this._rowDrag = null;
        this._setHover(null);
        // The buttons go at once: they do not fly back with the window.
        this._controls.hide();
        this._controls.opacity = 0;
        this._controlsNode = null;
        Main.popModal(this._grab);
        this._grab = null;
        this._overlay.reactive = false;

        const wm = global.workspace_manager;
        const target = win?.get_workspace() ??
            (index !== null ? wm.get_workspace_by_index(index) : null) ??
            wm.get_active_workspace();
        // The overlay covers the switch: the shell's slide is not run.
        this._withoutSlide(() => {
            if (win)
                Main.activateWindow(win);
            else if (target !== wm.get_active_workspace())
                target.activate(global.get_current_time());
        });
        // The strips of that workspace are placed at once where the switch
        // puts them, under the cover: the windows fly straight to their
        // last places. Following the strip as it scrolled to the picked
        // window made them turn and jump halfway.
        const pickedStrip = win ? this._tiling.tiles.get(win)?.strip : null;
        for (const strip of this._tiling.strips.values()) {
            // With the strip of a window picked on another monitor.
            if (strip.workspace !== target && strip !== pickedStrip)
                continue;
            const focus = win && this._tiling.tiles.get(win)?.strip === strip
                ? this._tiling.tiles.get(win).column : null;
            if (focus)
                strip.ensureVisible(focus);
            strip.layout(false);
        }

        if (!animate || !St.Settings.get().enable_animations) {
            this._finishClose();
            return;
        }
        // The windows of that workspace fly to where they are drawn,
        // followed for as long as they move there, the one that was picked
        // first. The other rows go back out above and below, smaller, with
        // their windows, and the sidebar slides back in.
        const targetIndex = target.index();
        if (target !== this._openedOn) {
            for (const node of this._floats)
                node.to = {...node.now, o: 0};
            this._floats = this._floatingThumbs(target, true);
        }
        const leave = {ms: BACK_MS, ease: EASE.quint};
        for (const node of this._nodes) {
            const now = node.now;
            if (node.kind === 'veil') {
                node.to = {...now, o: 0};
                node.timing = {ms: DIM_MS};
            } else if (node.kind === 'float') {
                if (node.ws === target)
                    node.to = {...now, o: 255};
                // Once the windows are nearly at their places.
                node.timing = node.ws === target
                    ? {delay: BACK_MS - FLOAT_MS, ms: FLOAT_MS} : {ms: FLOAT_MS};
            } else if (node.kind === 'thumb' && node.win.minimized) {
                node.to = {...now, o: 0};
                node.timing = leave;
            } else if (node.kind === 'thumb' && (node.ws === target || node.ws?.monitor !== undefined)) {
                const shown = node.win;
                node.to = () => this._drawnRect(shown, 255) ?? {...now, o: 0};
                node.timing = {ms: BACK_MS, ease: EASE.quint};
            } else if (node.kind === 'row') {
                const dy = slideOf(node.ws?.index() ?? targetIndex, targetIndex);
                node.to = {...now, y: now.y + dy, s: ROW_FROM, o: 0};
                node.timing = leave;
            } else if (node.kind === 'thumb' && node.ws &&
                       this._awayRect(node.win, node.ws.index() - targetIndex, 255)) {
                // Back to where it is on its workspace, off the screen.
                const shown = node.win;
                const by = node.ws.index() - targetIndex;
                node.to = () => this._awayRect(shown, by, 255) ?? {...now, o: 0};
                node.timing = {ms: BACK_MS, ease: EASE.quint};
            } else {
                const row = this._rows.get(node.ws)?.now;
                const dy = slideOf(node.ws?.index() ?? targetIndex, targetIndex);
                node.to = row ? aroundRow(now, row, ROW_FROM, dy) : {...now, o: 0};
                node.timing = leave;
            }
        }
        this._raiseActive(target);
        if (win)
            this._raiseWindow(win);
        this._sidebarAway(false, SIDEBAR_MS);
        this._closing = this._animate(BACK_MS, () => this._finishClose());
    }

    /** Send the sidebar away for the overview, or bring it back, over ms. */
    _sidebarAway(away, ms) {
        if (away === this._away)
            return;
        this._away = away;
        this.sidebar?.overviewAway(away, ms);
        // The darkening and blur under the sidebar slide out and in with it,
        // all the way, as they reach past its cards. Over a fullscreen
        // window the sidebar only fades, and they fade with it.
        const fade = this._tiling.fade;
        const shift = this.sidebar?.awayShift?.() ?? 0;
        // The blur is of the real windows, which are covered: it goes at
        // once. On the way back it is of the copies that fly back, over
        // them (they are over the real windows), and it comes in with the
        // darkening. Of the real windows it would come into sight only as
        // the copies go, at once.
        if (away) {
            fade?.frostTo(0, FROST_MS);
        } else if (ms > 0 && fade && this._windowLayer) {
            this._endCloneBlur?.();
            this._endCloneBlur = fade.blurInstead([this._windowLayer]);
            fade.stackFrostOver(this._overlay);
            fade.frostTo(1, ms, 0, Clutter.AnimationMode.EASE_OUT_CUBIC);
        } else {
            fade?.frostTo(1);
        }
        if (!away) {
            fade?.slideTo(0, ms);
            fade?.fadeTo(1, ms);
        } else if (shift > 0) {
            fade?.slideTo(-Math.max(shift, fade.reach()), ms);
        } else {
            fade?.fadeTo(0, ms);
        }
    }

    /** The clone of win over every other. */
    _raiseWindow(win) {
        const node = this._thumbs.get(win);
        if (node)
            this._windowLayer.set_child_above_sibling(node.actor, null);
    }

    _finishClose() {
        if (!this._overlay)
            return;
        this._closing = null;
        this._timeline?.stop();
        this._timeline = null;
        this._base?.destroy();
        this._base = null;
        this._tiling.fade?.stackOver(null);
        this._endCloneBlur?.();
        this._endCloneBlur = null;
        for (const node of [...this._nodes]) {
            if (node.kind !== 'row' && node.kind !== 'veil')
                this._drop(node);
        }
        this._floats = [];
        if (!this.isOpen) {
            this._overlay.hide();
            // At once if it was not on its way back.
            this._sidebarAway(false, 0);
        }
    }

    /**
     * Run fn with the shell's slide between workspaces turned off, as it is
     * while the shell's own overview is shown.
     */
    _withoutSlide(fn) {
        const wm = Main.wm;
        const own = Object.hasOwn(wm, '_shouldAnimate');
        const before = wm._shouldAnimate;
        wm._shouldAnimate = () => false;
        try {
            fn();
        } finally {
            if (own)
                wm._shouldAnimate = before;
            else
                delete wm._shouldAnimate;
        }
    }

    /**
     * A picture of the wallpaper over the windows of the monitor, under
     * the sidebar: the windows are seen only through their clones. The
     * shell's slide between workspaces is drawn under it too.
     */
    _cover() {
        this._base?.destroy();
        const all = this._bounds();
        const base = new St.Widget({
            x: all.x, y: all.y,
            width: all.width, height: all.height,
            clip_to_allocation: true,
        });
        // A wallpaper of its own for each monitor, from the shell's cache.
        // A clone of the shell's wallpaper is drawn with the parts Mutter
        // culls under opaque windows left out (meta-background-content.c
        // keeps them out in a clone's paint too), and the windows showed
        // through the overview there.
        const managers = Main.layoutManager.monitors.map((m, i) => {
            const manager = new Background.BackgroundManager({
                container: base, monitorIndex: i, controlPosition: false,
            });
            manager.connect('changed', () => manager.backgroundActor.set_position(m.x - all.x, m.y - all.y));
            manager.backgroundActor.set_position(m.x - all.x, m.y - all.y);
            return manager;
        });
        base.connect('destroy', () => managers.forEach(manager => manager.destroy()));
        Main.uiGroup.insert_child_above(base, global.window_group);
        this._base = base;
    }

    /** The overlay over the cover and under the sidebar. */
    _stack() {
        const ui = Main.layoutManager.uiGroup;
        const sidebar = this.sidebar?.actor;
        if (sidebar?.get_parent() === ui)
            ui.set_child_below_sibling(this._overlay, sidebar);
        else
            ui.set_child_above_sibling(this._overlay, null);
        if (this._base) {
            ui.set_child_below_sibling(this._base, this._overlay);
            // Over the picture of the wallpaper, so that they are seen as
            // they slide.
            this._tiling.fade?.stackOver(this._base);
        }
    }

    // ---- the model and its layout ----

    /**
     * The workspaces of the primary monitor, each with its columns in
     * order: [{ws, columns: [{width, tiles: [{win, weight}]}]}].
     */
    _model() {
        const columnsOf = strip => (strip?.columns ?? [])
            .filter(col => !col.pending && col.tiles.length > 0)
            .map(col => ({
                width: col.width,
                tiles: col.tiles
                    .filter(t => t.win.get_compositor_private())
                    .map(t => ({win: t.win, weight: t.weight || 1})),
            }))
            .filter(col => col.tiles.length > 0);
        // Minimized windows at the end of the row of their workspace and
        // monitor, faded, each as wide as it was. ws null: any workspace.
        const minimizedOn = (monitor, ws) => global.display.list_all_windows()
            .filter(win => win.minimized && WINDOW_TYPES.has(win.get_window_type()) &&
                !win.skip_taskbar && !this._tiling.dropdown?.is(win) && win.get_monitor() === monitor &&
                (!ws || win.located_on_workspace(ws)) && win.get_compositor_private())
            .sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence())
            .map(win => ({
                width: Math.max(1, visibleRect(this._config, win).width),
                tiles: [{win, weight: 1}],
                minimized: true,
            }));
        const wm = global.workspace_manager;
        const primary = global.display.get_primary_monitor();
        const strips = [...this._tiling.strips.values()];
        const rows = [];
        for (let i = 0; i < wm.get_n_workspaces(); i++) {
            const ws = wm.get_workspace_by_index(i);
            const strip = strips.find(st => st.workspace === ws && st.monitor === primary);
            const columns = [...columnsOf(strip), ...minimizedOn(primary, ws)];
            rows.push({ws, monitor: primary, columns});
        }
        // Each other monitor is one row more, under the workspaces: its
        // strip, with the windows of the active workspace when workspaces
        // are on every monitor.
        const active = wm.get_active_workspace();
        const perMonitor = Meta.prefs_get_workspaces_only_on_primary();
        for (let m = 0; m < global.display.get_n_monitors(); m++) {
            if (m === primary)
                continue;
            const strip = strips.find(st => st.monitor === m &&
                (perMonitor ? st.workspace === null : st.workspace === active));
            rows.push({
                ws: this._monitorRow(m), monitor: m,
                columns: [...columnsOf(strip), ...minimizedOn(m, perMonitor ? null : active)],
            });
        }
        return rows;
    }

    /**
     * The key of the row of a monitor that is not the primary, in place of
     * a workspace: the same object for as long as the monitor is there.
     * Its index() is the active workspace's, whose windows it shows.
     */
    _monitorRow(monitor) {
        this._monitorRows ??= new Map();
        let row = this._monitorRows.get(monitor);
        if (!row) {
            row = {
                monitor,
                index: () => global.workspace_manager.get_active_workspace_index(),
            };
            this._monitorRows.set(monitor, row);
        }
        return row;
    }

    _signatureOf(model) {
        const tiles = col => col.tiles.map(t => `${t.win.get_stable_sequence()}*${t.weight}`).join(',');
        return model.map(row => {
            const columns = row.columns.map(col => `${col.minimized ? 'm' : ''}${col.width}/${tiles(col)}`).join('|');
            const id = row.ws.monitor !== undefined ? `m${row.ws.monitor}` : this._tiling.workspaceId(row.ws);
            return `${id}:${columns}:${workspaceName(row.ws)}`;
        }).join(';');
    }

    /** The work area of the strips of monitor and the room between their windows. */
    _strip(monitor = global.display.get_primary_monitor()) {
        const area = global.workspace_manager.get_active_workspace().get_work_area_for_monitor(monitor);
        const gap = this._config.values.layout.gap * scaleFactor();
        return {area, gap};
    }

    /**
     * The row heights, the scale of the strips and where the rows start,
     * for n rows on monitor (the primary when null).
     */
    _metrics(n, monitor = null) {
        const s = scaleFactor();
        const m = monitor === null ? this._monitorRect : Main.layoutManager.monitors[monitor];
        const {area, gap} = this._strip(monitor ?? undefined);
        const stripH = Math.max(1, area.height - 2 * gap);
        const avail = m.height - 2 * OUTER * s;
        const fair = (avail - (n - 1) * ROW_GAP * s) / Math.max(1, n);
        const rowH = Math.round(clamp(fair, MIN_ROW * s, MAX_SCALE * stripH + 2 * ROW_PAD * s));
        const total = n * rowH + (n - 1) * ROW_GAP * s;
        const maxScroll = Math.max(0, total - avail);
        const top = total <= avail ? OUTER * s + (avail - total) / 2 : OUTER * s;
        return {rowH, top, total, maxScroll, avail, stripH, gap, area};
    }

    /** The scroll that has the row at index in the middle, as far as it goes. */
    _scrollToRow(model, index) {
        const s = scaleFactor();
        const primary = global.display.get_primary_monitor();
        const {rowH, maxScroll, avail} = this._metrics(model.filter(row => row.monitor === primary).length);
        const y = index * (rowH + ROW_GAP * s) - (avail - rowH) / 2;
        this._scrollY = clamp(y, 0, maxScroll);
    }

    /**
     * Where everything of a model is drawn: {rows: [{ws, rect, columns:
     * [{x, width, wins}]}], wins: Map(win -> rect), wsOf: Map(win ->
     * workspace)}, in the coordinates of the overlay. A rect is {x, y, w,
     * h, o}.
     */
    _layout(model) {
        const s = scaleFactor();
        const primary = global.display.get_primary_monitor();
        const own = model.filter(row => row.monitor === primary);
        const metrics = this._metrics(own.length);
        this._primaryRows = own.length;
        this._maxScroll = metrics.maxScroll;
        this._scrollY = clamp(this._scrollY ?? 0, 0, metrics.maxScroll);
        const rows = [];
        const wins = new Map();
        const wsOf = new Map();
        const monitorOf = new Map();
        // A row at rect, with its strip of windows rowStripH high. The
        // windows are WINDOW_GAP apart on the screen, not the strip's gap
        // made smaller: a window under the pointer grows into that room
        // and still stays apart from the next.
        const between = WINDOW_GAP * s;
        const gutter = (namedWorkspaces().length > 0 ? NAMED_GUTTER : GUTTER) * s;
        const place = (row, rect, rowStripH) => {
            const innerX = rect.x + gutter;
            const innerW = Math.max(1, rect.w - 2 * gutter);
            const innerH = rect.h - 2 * ROW_PAD * s;
            const widths = row.columns.reduce((sum, col) => sum + col.width, 0);
            const room = Math.max(1, innerW - Math.max(0, row.columns.length - 1) * between);
            const k = Math.min(innerH / rowStripH, widths > 0 ? room / widths : Infinity);
            const stripW = widths * k + Math.max(0, row.columns.length - 1) * between;
            const left = innerX + (innerW - stripW) / 2;
            const y0 = rect.y + (rect.h - rowStripH * k) / 2;
            const columns = [];
            let cx = left;
            for (const col of row.columns) {
                columns.push({x: cx, width: col.width * k, wins: col.tiles.map(t => t.win)});
                // The heights the strip gives the windows of a column, with
                // the same room between them.
                const n = col.tiles.length;
                const avail = rowStripH * k - (n - 1) * between;
                const total = col.tiles.reduce((sum, t) => sum + t.weight, 0);
                let ty = 0;
                let used = 0;
                for (let j = 0; j < n; j++) {
                    const t = col.tiles[j];
                    const h = j === n - 1 ? avail - used : Math.round(avail * t.weight / total);
                    used += h;
                    wsOf.set(t.win, row.ws);
                    monitorOf.set(t.win, row.monitor);
                    wins.set(t.win, {
                        x: cx, y: y0 + ty,
                        w: col.width * k, h: Math.max(1, h),
                        o: col.minimized ? MINIMIZED_OPACITY : 255,
                    });
                    ty += h + between;
                }
                cx += col.width * k + between;
            }
            rows.push({ws: row.ws, monitor: row.monitor, rect, columns});
        };
        const p = this._inOverlay(primary);
        let i = 0;
        for (const row of model) {
            if (row.monitor === primary) {
                const y = Math.round(p.y + metrics.top + i * (metrics.rowH + ROW_GAP * s) - this._scrollY);
                place(row, {
                    x: p.x + OUTER * s, y, w: p.width - 2 * OUTER * s, h: metrics.rowH, o: 255,
                }, metrics.stripH);
                i++;
            } else {
                // Its one row in the middle of its monitor.
                const m = this._inOverlay(row.monitor);
                const mm = this._metrics(1, row.monitor);
                place(row, {
                    x: m.x + OUTER * s, y: Math.round(m.y + mm.top),
                    w: m.width - 2 * OUTER * s, h: mm.rowH, o: 255,
                }, mm.stripH);
            }
        }
        return {rows, wins, wsOf, monitorOf};
    }

    /** Where a window is drawn on the screen now, in the overlay's coordinates. */
    /**
     * Where a window of another workspace is, by workspaces away from the
     * one shown: its place on its strip, a monitor's height above or below
     * for each.
     */
    _awayRect(win, by, o) {
        if (by === 0)
            return null;
        const r = this._drawnRect(win, o);
        if (!r)
            return null;
        return {...r, y: r.y + by * this._monitorRect.height};
    }

    _drawnRect(win, o) {
        if (!win.get_compositor_private())
            return null;
        const r = this._tiling.drawnRect(win);
        const m = this._origin ?? {x: 0, y: 0};
        return {x: r.x - m.x, y: r.y - m.y, w: r.width, h: r.height, o};
    }

    // ---- the actors ----

    /** A row for each workspace of the layout, and the veil. */
    _syncRows(layout) {
        if (!this._veilNode) {
            this._veilNode = {kind: 'veil', actor: this._veil, now: {x: 0, y: 0, w: 0, h: 0, o: 0}};
            this._nodes.add(this._veilNode);
        }
        this._veilNode.to = {x: 0, y: 0, w: 0, h: 0, o: 255};
        const active = global.workspace_manager.get_active_workspace();
        // The empty row at the end stays where it is, as in the sidebar:
        // when the last window of a workspace closes, the shell removes
        // the empty workspace at the end, and the row that goes is the one
        // whose window closed.
        const last = layout.rows.findLast(row => row.ws.monitor === undefined);
        const shown = new Set(layout.rows.map(row => row.ws));
        const bottom = [...this._rows].filter(([ws]) => ws.monitor === undefined)
            .reduce((a, b) => !a || b[1].now.y > a[1].now.y ? b : a, null);
        const emptied = last && this._rows.get(last.ws);
        if (bottom && emptied && bottom[1] !== emptied && !shown.has(bottom[0]) &&
            last.columns.length === 0) {
            this._rows.set(bottom[0], emptied);
            this._rows.set(last.ws, bottom[1]);
            emptied.ws = bottom[0];
            bottom[1].ws = last.ws;
        }
        const seen = new Set();
        layout.rows.forEach((row, i) => {
            seen.add(row.ws);
            let node = this._rows.get(row.ws);
            if (!node) {
                node = this._newRow(row.ws);
                node.now = {...row.rect, o: 0};
            }
            this._rest(node, row.rect);
            this._apply(node, node.now);
            // A monitor's row has no number: it has no workspaces.
            node.label.text = row.ws.monitor === undefined ? `${i + 1}` : '';
            const name = workspaceName(row.ws);
            node.name.text = name;
            node.name.visible = !!name;
            if (row.ws === active)
                node.actor.add_style_pseudo_class('checked');
            else
                node.actor.remove_style_pseudo_class('checked');
            node.to = row.rect;
            node.columns = row.columns;
        });
        for (const [ws, node] of this._rows) {
            if (!seen.has(ws)) {
                this._rows.delete(ws);
                node.to = {...node.now, o: 0};
                node.gone = true;
            }
        }
    }

    _newRow(ws) {
        let actor = this._pool.pop();
        if (!actor) {
            // A tint with a hairline (stylesheet); the fill in it lights the
            // row a window is held over.
            actor = new St.Widget({
                style_class: 'kelp-overview-row',
                layout_manager: new Clutter.BinLayout(),
                reactive: true,
                pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
            });
            actor.add_child(new St.Widget({
                style_class: 'kelp-overview-fill',
                x_expand: true,
                y_expand: true,
            }));
            actor._label = new St.Label({style_class: 'kelp-overview-number'});
            actor._name = new St.Label({style_class: 'kelp-overview-name'});
            const title = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'kelp-overview-title',
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.START,
                y_align: Clutter.ActorAlign.CENTER,
            });
            title.add_child(actor._label);
            title.add_child(actor._name);
            actor.add_child(title);
            this._rowLayer.add_child(actor);
        }
        actor.show();
        actor.remove_style_pseudo_class('drop');
        const node = {kind: 'row', actor, ws, label: actor._label, name: actor._name, columns: []};
        actor._kelpNode = node;
        this._rows.set(ws, node);
        this._nodes.add(node);
        return node;
    }

    /** A thumbnail for each window of the layout. */
    _syncThumbs(layout) {
        // In the order the windows are stacked, so the clones overlap as
        // the windows do when they leave and come back.
        const order = global.get_window_actors().map(a => a.meta_window);
        const wins = [...layout.wins.keys()].sort((a, b) => order.indexOf(a) - order.indexOf(b));
        for (const win of wins) {
            let node = this._thumbs.get(win);
            if (!node) {
                node = this._newThumb(win, 'thumb');
                if (!node)
                    continue;
                node.now = {...layout.wins.get(win), o: 0};
                this._apply(node, node.now);
            } else {
                this._refit(node);
            }
            node.ws = layout.wsOf.get(win) ?? null;
            node.clipTo = this._inOverlay(layout.monitorOf.get(win) ?? win.get_monitor());
            if (node !== this._drag?.node)
                node.to = layout.wins.get(win);
        }
        // The held window is in no row while it is between them.
        for (const [win, node] of this._thumbs) {
            if (!layout.wins.has(win) && node !== this._drag?.node) {
                this._thumbs.delete(win);
                node.to = {...node.now, o: 0};
                node.gone = true;
            }
        }
    }

    /**
     * Clones of the windows of a workspace that are on no strip, where
     * they are drawn: they fade where they are. hidden: from no opacity, to full.
     */
    _floatingThumbs(ws, hidden = false) {
        const primary = global.display.get_primary_monitor();
        const floats = [];
        for (const actor of global.get_window_actors()) {
            const win = actor.meta_window;
            if (!win || win.minimized || !WINDOW_TYPES.has(win.get_window_type()) ||
                win.get_monitor() !== primary || !win.located_on_workspace(ws) ||
                this._tiling.tiles.get(win)?.strip || this._thumbs.has(win))
                continue;
            const rect = this._drawnRect(win, 255);
            const node = rect && this._newThumb(win, 'float');
            if (!node)
                continue;
            node.ws = ws;
            node.clipTo = this._inOverlay(primary);
            node.now = hidden ? {...rect, o: 0} : rect;
            node.to = hidden ? {...rect, o: 255} : {...rect, o: 0};
            this._apply(node, node.now);
            floats.push(node);
        }
        return floats;
    }

    _newThumb(win, kind) {
        const source = win.get_compositor_private()?.get_first_child();
        if (!source)
            return null;
        const box = new St.Widget({
            reactive: kind === 'thumb',
            clip_to_allocation: true,
        });
        box.set_pivot_point(0, 0);
        const clone = new Thumbnail({source});
        box.add_child(clone);
        const node = {kind, actor: box, clone, win};
        box._kelpNode = node;
        if (kind === 'thumb') {
            box.connect('enter-event', () => {
                if (this.isOpen && this._settled && !this._drag && !this._closing)
                    this._setHover(node);
                return Clutter.EVENT_PROPAGATE;
            });
            box.connect('leave-event', (_a, event) => {
                if (this._hover === node && !this._isHoverActor(event.get_related()))
                    this._setHover(null);
                return Clutter.EVENT_PROPAGATE;
            });
        }
        this._refit(node);
        const values = this._config.values;
        if (this._tiling.corners?.masks(win)) {
            // The clone is cut by the window's own mask, at opacity 254
            // as the window is drawn: at 255 Mutter draws the opaque part
            // of a surface without the mask. An offscreen buffer for each
            // thumbnail made the first frame of every opening 8 to 10 ms
            // longer (8 windows, 2560x1440).
            clone.opacity = 254;
            clone.offscreen_redirect = 0;
            node.corners = CornerOverlay.create({alone: true});
            node.corners.add_constraint(new Clutter.BindConstraint({
                source: box, coordinate: Clutter.BindCoordinate.SIZE,
            }));
            box.add_child(node.corners);
            this._shape(node);
        } else if (HAVE_SNIPPETS && (values.windows.clipCorners || values.windows.outline)) {
            node.corners = new WindowCorners();
            box.add_effect(node.corners);
            this._shape(node);
        }
        if (!source.get_first_child()?.width)
            box.add_child(this._unseen(win, box));
        this._windowLayer.add_child(box);
        this._nodes.add(node);
        if (kind === 'thumb')
            this._thumbs.set(win, node);
        win.connectObject('unmanaging', () => this._queueSync(), box);
        return node;
    }

    /**
     * What stands for a window that has not been on the screen yet: a card
     * with the icon of its app. It opened on a workspace that was not
     * shown, by a rule or at a login, and Mutter has no picture of it.
     */
    _unseen(win, box) {
        const app = Shell.WindowTracker.get_default().get_window_app(win);
        const card = new St.Bin({
            style_class: 'kelp-overview-unseen',
            child: new St.Icon({
                gicon: app?.get_icon() ?? new Gio.ThemedIcon({name: 'application-x-executable'}),
                icon_size: UNSEEN_ICON,
            }),
        });
        card.add_constraint(new Clutter.BindConstraint({source: box, coordinate: Clutter.BindCoordinate.SIZE}));
        return card;
    }

    /**
     * The clone at the window's size now: what is drawn of it, the title
     * bar of lib/titlebar.js included, at the box's corner, as the strip
     * draws it (tiling's drawnRect is of the same part).
     */
    _refit(node) {
        const win = node.win;
        const frame = visibleRect(this._config, win);
        const buffer = win.get_buffer_rect();
        const bar = this._tiling.titlebars?.barOf(win) ?? null;
        if (bar !== (node.bar?.source ?? null)) {
            node.bar?.destroy();
            node.bar = null;
            if (bar) {
                node.bar = new Clutter.Clone({source: bar});
                node.actor.add_child(node.bar);
            }
        }
        if (node.bar) {
            node.bar.set_position(bar.x + buffer.x - frame.x, bar.y + buffer.y - frame.y);
            node.bar.set_size(bar.width, bar.height);
        }
        if (node.fw === frame.width && node.fh === frame.height &&
            node.bx === buffer.x - frame.x && node.by === buffer.y - frame.y)
            return;
        node.fw = Math.max(1, frame.width);
        node.fh = Math.max(1, frame.height);
        node.bx = buffer.x - frame.x;
        node.by = buffer.y - frame.y;
        node.actor.set_size(node.fw, node.fh);
        node.clone.set_position(node.bx, node.by);
        node.clone.set_size(buffer.width, buffer.height);
        this._shape(node);
    }

    _shape(node) {
        if (!node.corners)
            return;
        const values = this._config.values;
        const s = scaleFactor();
        const radius = values.windows.clipCorners ? values.focusRing.radius * s : 0;
        let line = null;
        if (values.windows.outline)
            line = isLight() ? OUTLINE_LIGHT : OUTLINE;
        node.corners.setShape([0, 0, node.fw, node.fh], radius, line, s);
    }

    _drop(node) {
        this._nodes.delete(node);
        node.hoverTimeline?.stop();
        if (node === this._hover)
            this._setHover(null);
        if (node === this._controlsNode) {
            this._controls.hide();
            this._controlsNode = null;
        }
        if (node.kind === 'row') {
            node.actor.hide();
            node.actor._kelpNode = null;
            this._pool.push(node.actor);
            return;
        }
        if (this._thumbs.get(node.win) === node)
            this._thumbs.delete(node.win);
        node.actor.destroy();
    }

    /** The windows of ws over the others. */
    _raiseActive(ws) {
        for (const node of this._nodes) {
            if ((node.kind === 'thumb' || node.kind === 'float') && node.ws === ws)
                this._windowLayer.set_child_above_sibling(node.actor, null);
        }
        if (this._drag)
            this._windowLayer.set_child_above_sibling(this._drag.node.actor, null);
    }

    /**
     * The place a row rests at, where it is laid out. It is
     * moved from there by a translation, see _apply().
     */
    _rest(node, rect) {
        const x = Math.round(rect.x);
        const y = Math.round(rect.y);
        if (node.rest?.x !== x || node.rest?.y !== y)
            node.actor.set_position(x, y);
        node.rest = {x, y};
    }

    /**
     * A part drawn at rect r: {x, y, w, h, o} and for a row s, its scale
     * around its middle. Only the size of a row is laid out, and only
     * when the number of rows changes.
     */
    _apply(node, r) {
        const actor = node.actor;
        if (!actor)
            return;
        node.now = r;
        actor.opacity = clamp(Math.round(r.o), 0, 255);
        if (node.kind === 'veil')
            return;
        if (node.kind === 'row') {
            const w = Math.max(0, Math.round(r.w));
            const h = Math.max(0, Math.round(r.h));
            if (actor.width !== w || actor.height !== h)
                actor.set_size(w, h);
            const rest = node.rest ?? {x: 0, y: 0};
            actor.set_translation(Math.round(r.x) - rest.x, Math.round(r.y) - rest.y, 0);
            const s = r.s ?? 1;
            actor.set_scale(s, s);
            return;
        }
        // At the window's own shape, in the middle of r: a place of
        // another shape (a column of its own for a window of a stack, a
        // width the client has not taken yet) does not squeeze it. Grown
        // around its middle while the pointer is on it.
        const fit = Math.min(r.w / node.fw, r.h / node.fh);
        const longest = Math.max(1, node.fw * fit, node.fh * fit);
        const g = 1 + 2 * HOVER_GROW * scaleFactor() * (node.hover ?? 0) / longest;
        const k = fit * g;
        const w = node.fw * k;
        const h = node.fh * k;
        const x = r.x + (r.w - w) / 2;
        const y = r.y + (r.h - h) / 2;
        actor.set_translation(Math.round(x), Math.round(y), 0);
        actor.set_scale(k, k);
        // Cut at the edges of its monitor, as the window is, so nothing
        // of it shows on the next monitor on its way. Not while it is held.
        const cut = node !== this._drag?.node ? node.clipTo : null;
        if (cut && k > 0) {
            const x0 = clamp((cut.x - Math.round(x)) / k, 0, node.fw);
            const y0 = clamp((cut.y - Math.round(y)) / k, 0, node.fh);
            const x1 = clamp((cut.x + cut.width - Math.round(x)) / k, 0, node.fw);
            const y1 = clamp((cut.y + cut.height - Math.round(y)) / k, 0, node.fh);
            actor.set_clip(x0, y0, x1 - x0, y1 - y0);
        } else if (actor.has_clip) {
            actor.remove_clip();
        }
        if (node === this._controlsNode)
            this._placeControls(node, x, y, w);
    }

    /** Whether actor is the window under the pointer or its buttons. */
    _isHoverActor(actor) {
        for (let a = actor; a; a = a.get_parent()) {
            if (a === this._controls || (this._hover && a === this._hover.actor))
                return true;
        }
        return false;
    }

    /**
     * The window under the pointer: it grows a little and shows its
     * buttons. The buttons go with the window, in and out as it grows
     * and shrinks (_placeControls).
     */
    _setHover(node) {
        if (node === this._hover)
            return;
        const old = this._hover;
        this._hover = node;
        if (old)
            this._easeHover(old, 0);
        if (node) {
            this._controlsNode = node;
            this._controls.show();
            this._overlay.set_child_above_sibling(this._controls, null);
            this._easeHover(node, 1);
            this._apply(node, node.now);
        }
    }

    /** node.hover, from 0 to 1, eased to value over HOVER_MS. */
    _easeHover(node, value) {
        node.hoverTimeline?.stop();
        const from = node.hover ?? 0;
        if (from === value)
            return;
        const timeline = new Clutter.Timeline({actor: this._overlay, duration: adjustAnimationTime(HOVER_MS)});
        timeline.set_progress_mode(Clutter.AnimationMode.EASE_OUT_QUAD);
        timeline.connect('new-frame', () => {
            node.hover = from + (value - from) * timeline.get_progress();
            if (node.now && this._nodes.has(node))
                this._apply(node, node.now);
        });
        timeline.connect('stopped', (_t, finished) => {
            if (finished) {
                node.hover = value;
                if (node.now && this._nodes.has(node))
                    this._apply(node, node.now);
            }
            if (node.hoverTimeline === timeline)
                node.hoverTimeline = null;
        });
        node.hoverTimeline = timeline;
        timeline.start();
    }

    /**
     * The buttons on the top right corner of the window, standing a little
     * out of it: they overlap its edge, so the pointer goes from the
     * window straight onto them. They come in with
     * the window's growth, a little larger and clearer, and go with it.
     */
    _placeControls(node, x, y, w) {
        const controls = this._controls;
        const t = node.hover ?? 0;
        if (node !== this._hover && t <= 0) {
            controls.hide();
            controls.opacity = 0;
            this._controlsNode = null;
            return;
        }
        const [, natW] = controls.get_preferred_width(-1);
        const [, natH] = controls.get_preferred_height(-1);
        const out = CONTROLS_OUT * natH;
        controls.set_position(Math.round(x + w - natW + out), Math.round(y - out));
        controls.opacity = Math.round(255 * t);
        const k = lerp(CONTROLS_FROM, 1, t);
        controls.set_scale(k, k);
    }

    // ---- motion ----

    /**
     * Every part from where it is now to its .to (a rect, or a function
     * that gives one at each frame). A part's .timing, {delay, ms, ease},
     * says when it starts, how long it takes and on which curve; without
     * one it starts at once and takes ms on EASE.cubic. Returns the
     * timeline.
     */
    _animate(ms, done = null) {
        this._timeline?.stop();
        this._timeline = null;
        const nodes = [...this._nodes];
        let total = 0;
        for (const node of nodes) {
            node.from = {...node.now};
            const timing = node.timing ?? {};
            node.timing = null;
            node.run = {
                delay: adjustAnimationTime(timing.delay ?? 0),
                ms: adjustAnimationTime(timing.ms ?? ms),
                ease: timing.ease ?? EASE.cubic,
            };
            total = Math.max(total, node.run.delay + node.run.ms);
        }
        const resolve = node => typeof node.to === 'function' ? node.to() : node.to;
        const step = elapsed => {
            for (const node of nodes) {
                if (!this._nodes.has(node) || !node.to)
                    continue;
                const to = resolve(node);
                const {delay, ms: length, ease} = node.run;
                const t = length > 0 ? clamp((elapsed - delay) / length, 0, 1) : 1;
                const e = ease(t);
                const f = node.from;
                this._apply(node, {
                    x: lerp(f.x, to.x, e), y: lerp(f.y, to.y, e),
                    w: lerp(f.w, to.w, e), h: lerp(f.h, to.h, e),
                    o: lerp(f.o, to.o, e), s: lerp(f.s ?? 1, to.s ?? 1, e),
                });
            }
        };
        const end = () => {
            step(Infinity);
            for (const node of nodes) {
                if (node.gone && this._nodes.has(node))
                    this._drop(node);
            }
            done?.();
        };
        if (total <= 0) {
            end();
            return null;
        }
        const timeline = new Clutter.Timeline({actor: this._overlay, duration: Math.ceil(total)});
        timeline.connect('new-frame', () => step(timeline.get_elapsed_time()));
        timeline.connect('completed', () => {
            if (this._timeline === timeline)
                this._timeline = null;
            end();
        });
        this._timeline = timeline;
        timeline.start();
        return timeline;
    }

    _queueSync() {
        if (!this.isOpen || this._syncId)
            return;
        this._syncId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._syncId = 0;
            this._sync();
            return false;
        });
    }

    /** The places of everything after a change of the strips. */
    _sync(ms = MOVE_MS) {
        if (!this.isOpen || this._drag || this._rowDrag)
            return;
        const model = this._model();
        const signature = this._signatureOf(model);
        if (signature === this._signature)
            return;
        this._signature = signature;
        const layout = this._layout(model);
        this._syncRows(layout);
        this._syncThumbs(layout);
        const leaving = [...this._nodes].filter(n => n.kind === 'row' && n.gone && !n.leaving);
        if (leaving.length > 0) {
            for (const node of leaving) {
                node.leaving = true;
                const now = node.now;
                node.to = {...now, x: now.x - now.w * REMOVE_SHIFT, o: 0};
                node.timing = {ms: REMOVE_SLIDE_MS, ease: EASE.inOutQuad};
            }
            for (const node of this._nodes) {
                if (!node.leaving)
                    node.timing = {delay: REMOVE_SLIDE_MS, ms: REMOVE_CLOSE_MS, ease: EASE.cubic};
            }
            this._animate(REMOVE_CLOSE_MS);
            return;
        }
        this._animate(ms);
    }

    // ---- pointer and keys ----

    _nodeAt(actor) {
        for (let a = actor; a && a !== this._overlay; a = a.get_parent()) {
            if (a._kelpNode)
                return a._kelpNode;
        }
        return null;
    }

    _local(event) {
        const [x, y] = event.get_coords();
        return [x - this._origin.x, y - this._origin.y];
    }

    /** The event is on the close and minimize buttons, which take it themselves. */
    _onControls(event) {
        const target = global.stage.get_event_actor(event);
        return !!target && !!this._controls?.contains(target);
    }

    _onPress(event) {
        if (this._onControls(event))
            return Clutter.EVENT_PROPAGATE;
        if (!this.isOpen || event.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_STOP;
        const [x, y] = this._local(event);
        this._press = {node: this._nodeAt(global.stage.get_event_actor(event)), x, y};
        return Clutter.EVENT_STOP;
    }

    _onMotion(event) {
        if (!this.isOpen || !this._press)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = this._local(event);
        if (this._drag) {
            this._dragTo(x, y);
            return Clutter.EVENT_STOP;
        }
        if (this._rowDrag) {
            this._rowDragTo(y);
            return Clutter.EVENT_STOP;
        }
        const node = this._press.node;
        const threshold = DRAG_THRESHOLD * scaleFactor();
        const moved = Math.hypot(x - this._press.x, y - this._press.y) >= threshold;
        if (node?.kind === 'thumb' && !node.win.minimized && !this._closing && moved)
            this._startDrag(node, this._press.x, this._press.y, x, y);
        else if (node?.kind === 'row' && !this._closing && moved && this._movableRow(node))
            this._startRowDrag(node, this._press.y, y);
        return Clutter.EVENT_STOP;
    }

    _onRelease(event) {
        // A click on a button there is the button's: it does not also close
        // the overview, which then left the button nothing to act on.
        if (this._onControls(event) && !this._drag && !this._rowDrag) {
            this._press = null;
            return Clutter.EVENT_PROPAGATE;
        }
        if (!this.isOpen || event.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_STOP;
        const press = this._press;
        this._press = null;
        if (this._drag) {
            this._endDrag(true);
            return Clutter.EVENT_STOP;
        }
        if (this._rowDrag) {
            this._endRowDrag();
            return Clutter.EVENT_STOP;
        }
        if (!press)
            return Clutter.EVENT_STOP;
        const node = this._nodeAt(global.stage.get_event_actor(event));
        if (node !== press.node)
            return Clutter.EVENT_STOP;
        if (node?.kind === 'thumb')
            this.close(node.win);
        else if (node?.kind === 'row' && node.ws.monitor === undefined)
            this.close(null, {index: node.ws.index()});
        else
            this.close();
        return Clutter.EVENT_STOP;
    }

    _onScroll(event) {
        if (!this.isOpen || this._maxScroll <= 0)
            return Clutter.EVENT_STOP;
        const [dx, dy] = event.get_scroll_delta?.() ?? [0, 0];
        let delta = 0;
        const direction = event.get_scroll_direction();
        if (direction === Clutter.ScrollDirection.UP)
            delta = -1;
        else if (direction === Clutter.ScrollDirection.DOWN)
            delta = 1;
        else if (direction === Clutter.ScrollDirection.SMOOTH)
            delta = Math.abs(dy) >= Math.abs(dx) ? dy : 0;
        if (!delta)
            return Clutter.EVENT_STOP;
        const {rowH} = this._metrics(this._primaryRows ?? 1);
        this._scrollY = clamp(this._scrollY + delta * rowH * SCROLL_STEP, 0, this._maxScroll);
        this._relayout(SCROLL_MS);
        return Clutter.EVENT_STOP;
    }

    _onKey(event) {
        const symbol = event.get_key_symbol();
        if (symbol === Clutter.KEY_Escape || symbol === Clutter.KEY_Return ||
            symbol === Clutter.KEY_KP_Enter) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    /**
     * The places of the model as it is, with a held window put in its drop
     * place, or with a held workspace row in the place it would go to.
     */
    _relayout(ms) {
        let model = this._drag
            ? this._dragModel(this._drag.node.win, this._drag.target) : this._model();
        if (this._rowDrag)
            model = this._rowModel(model);
        const layout = this._layout(model);
        this._syncRows(layout);
        this._syncThumbs(layout);
        if (this._drag)
            this._holdSlot(layout);
        if (this._rowDrag)
            this._holdRow(layout);
        this._animate(ms);
    }

    // ---- dragging a workspace row ----

    /** The rows of workspaces, in order, but the empty one at the end of dynamic workspaces. */
    _movableCount() {
        const wm = global.workspace_manager;
        const n = wm.get_n_workspaces();
        const last = wm.get_workspace_by_index(n - 1);
        const spare = Meta.prefs_get_dynamic_workspaces() &&
            !this._model().find(row => row.ws === last)?.columns.length;
        return spare ? n - 1 : n;
    }

    _movableRow(node) {
        return node.ws.monitor === undefined && node.ws.index() < this._movableCount();
    }

    /**
     * A workspace row is dragged by its number or the room around its
     * windows: it and its windows follow the pointer up and down, the
     * other rows move to make room, and the numbers follow the order the
     * rows are in. The drop puts the workspace there.
     */
    _startRowDrag(node, py, y) {
        this._setHover(null);
        this._rowDrag = {
            node,
            from: node.ws.index(),
            to: node.ws.index(),
            grab: py - node.now.y,
            y,
            count: this._movableCount(),
        };
        this._rowLayer.set_child_above_sibling(node.actor, null);
        for (const thumb of this._thumbs.values()) {
            if (thumb.ws === node.ws)
                this._windowLayer.set_child_above_sibling(thumb.actor, null);
        }
        this._relayout(SHIFT_MS);
    }

    /** The model with the held workspace's row moved to its place. */
    _rowModel(model) {
        const drag = this._rowDrag;
        const rows = [...model];
        const [row] = rows.splice(drag.from, 1);
        rows.splice(drag.to, 0, row);
        return rows;
    }

    /** The held row and its windows: under the pointer, where it took the row. */
    _holdRow(layout) {
        const drag = this._rowDrag;
        const slot = layout.rows.find(r => r.ws === drag.node.ws)?.rect;
        if (!slot)
            return;
        const dy = () => this._rowDrag ? this._rowDrag.y - this._rowDrag.grab - slot.y : 0;
        drag.node.to = () => ({...slot, y: slot.y + dy()});
        drag.held = [drag.node];
        for (const [win, thumb] of this._thumbs) {
            if (layout.wsOf.get(win) !== drag.node.ws)
                continue;
            const r = layout.wins.get(win);
            thumb.to = () => ({...r, y: r.y + dy()});
            drag.held.push(thumb);
        }
    }

    _rowDragTo(y) {
        const drag = this._rowDrag;
        drag.y = y;
        // The place among the other rows that the middle of the held row
        // has passed the middle of.
        const {rowH} = this._metrics(this._primaryRows ?? 1);
        const step = rowH + ROW_GAP * scaleFactor();
        const top = this._inOverlay(global.display.get_primary_monitor()).y +
            this._metrics(this._primaryRows ?? 1).top - this._scrollY;
        const middle = y - drag.grab + rowH / 2;
        const to = clamp(Math.floor((middle - top) / step), 0, drag.count - 1);
        if (to !== drag.to) {
            drag.to = to;
            this._relayout(SHIFT_MS);
            return;
        }
        if (!this._timeline) {
            for (const node of drag.held ?? [])
                this._apply(node, node.to());
        }
    }

    _endRowDrag() {
        const drag = this._rowDrag;
        this._rowDrag = null;
        // Where it is now, so that it eases to its place from there.
        for (const node of drag.held ?? [])
            node.to = {...node.now};
        if (drag.to !== drag.from) {
            const ws = global.workspace_manager.get_workspace_by_index(drag.from);
            if (ws)
                global.workspace_manager.reorder_workspace(ws, drag.to);
        }
        if (!this.isOpen)
            return;
        this._signature = null;
        this._sync(MOVE_MS);
    }

    // ---- dragging a window ----

    _startDrag(node, px, py, x, y) {
        this._setHover(null);
        const r = node.now;
        this._drag = {
            node,
            // Where the pointer took it, as a share of its size.
            fx: r.w > 0 ? (px - r.x) / r.w : 0.5,
            fy: r.h > 0 ? (py - r.y) / r.h : 0.5,
            x, y,
            w: r.w, h: r.h,
            target: null,
        };
        node.actor.reactive = false;
        this._windowLayer.set_child_above_sibling(node.actor, null);
        // The model without the window: the places it can be dropped.
        this._drag.base = this._layout(this._dragModel(node.win, null));
        this._dragTo(x, y);
    }

    /**
     * The model with the held window taken out of its column, and put as a
     * column of its own at target {row, gap} when there is one.
     */
    _dragModel(win, target) {
        let width = 0;
        const model = this._model().map(row => ({
            ws: row.ws,
            monitor: row.monitor,
            columns: row.columns.map(col => {
                if (col.tiles.some(t => t.win === win))
                    width = col.width;
                return {...col, tiles: col.tiles.filter(t => t.win !== win)};
            }).filter(col => col.tiles.length > 0),
        }));
        if (target)
            model[target.row]?.columns.splice(target.gap, 0, {width, tiles: [{win, weight: 1}]});
        return model;
    }

    /** The row and the place between two columns under the pointer, or null. */
    _targetAt(x, y) {
        const rows = this._drag.base.rows;
        const row = rows.findIndex(r => y >= r.rect.y && y < r.rect.y + r.rect.h);
        if (row < 0 || x < rows[row].rect.x || x >= rows[row].rect.x + rows[row].rect.w)
            return null;
        const gap = rows[row].columns.filter(c => c.x + c.width / 2 < x).length;
        return {row, gap};
    }

    _dragTo(x, y) {
        const drag = this._drag;
        drag.x = x;
        drag.y = y;
        const target = this._targetAt(x, y);
        const same = target?.row === drag.target?.row && target?.gap === drag.target?.gap;
        if (!same) {
            drag.target = target;
            const over = target ? drag.base.rows[target.row]?.ws : null;
            for (const node of this._rows.values()) {
                if (over && node.ws === over)
                    node.actor.add_style_pseudo_class('drop');
                else
                    node.actor.remove_style_pseudo_class('drop');
            }
            drag.node.to = () => this._heldRect();
            this._relayout(SHIFT_MS);
            return;
        }
        if (!this._timeline)
            this._apply(drag.node, this._heldRect());
    }

    /** The size the held window has in the place it would be dropped in. */
    _holdSlot(layout) {
        const drag = this._drag;
        const slot = drag.target ? layout.wins.get(drag.node.win) : null;
        if (slot) {
            // Its own shape, as large as fits the place.
            const node = drag.node;
            const k = Math.min(slot.w / node.fw, slot.h / node.fh);
            drag.w = node.fw * k;
            drag.h = node.fh * k;
        }
        drag.node.to = () => this._heldRect();
    }

    /** The held window under the pointer, where the pointer took it. */
    _heldRect() {
        const d = this._drag;
        if (!d)
            return null;
        return {x: d.x - d.fx * d.w, y: d.y - d.fy * d.h, w: d.w, h: d.h, o: 255};
    }

    /** drop: put the window where it is held; else it goes back. */
    _endDrag(drop) {
        const drag = this._drag;
        if (!drag)
            return;
        this._drag = null;
        drag.node.actor.reactive = true;
        drag.node.to = {...drag.node.now};
        for (const node of this._rows.values())
            node.actor.remove_style_pseudo_class('drop');
        const target = drag.target;
        if (drop && target) {
            // Between the windows of the columns on either side.
            const columns = drag.base.rows[target.row]?.columns ?? [];
            const prev = columns[target.gap - 1]?.wins[0] ?? null;
            const next = columns[target.gap]?.wins[0] ?? null;
            const row = drag.base.rows[target.row];
            try {
                if (row?.ws.monitor !== undefined)
                    this._tiling.placeOnMonitor(drag.node.win, row.ws.monitor, prev, next);
                else if (row)
                    this._tiling.placeWindow(drag.node.win, row.ws.index(), prev, next);
            } catch (e) {
                console.warn(`kelpshell: overview, drop: ${e.message}`);
            }
        }
        if (!this.isOpen)
            return;
        this._signature = null;
        this._sync(MOVE_MS);
    }
}
