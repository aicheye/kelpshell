// SPDX-License-Identifier: GPL-3.0-or-later

// Changes to the stock shell: hide the top bar, replace the overview with
// the launcher, stack workspaces vertically, and move notification banners.
// Everything here is undone in disable().

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as EndSessionDialog from 'resource:///org/gnome/shell/ui/endSessionDialog.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {apartRect, windowRects} from './apart.js';
import {later} from './cleanup.js';
import {Color} from './compat.js';
import {debug} from './debug.js';
import {SWIPE_FINGERS as LAUNCHER_FINGERS} from './launcher.js';
import {setLayer} from './layers.js';
import {Overrides} from './overrides.js';
import {comeOut, goIn} from './motion.js';
import {PEEL_MS, SIDEBAR_AT, setOpening, sidebarIn, whenQuiet, windowsOut} from './peel.js';
import {holdTransitions} from './settle.js';
import {rubberBand} from './spring.js';

// The wallpaper, blurred and a little darker, is what a session starts from
// and ends on, as on macOS, where the login window is the user's wallpaper
// blurred: radius px before the scale factor, brightness from 0 to 1.
const BLUR_RADIUS = 40;
const BLUR_BRIGHTNESS = 0.7;
// The start of a session shows the wallpaper blurred at full brightness:
// at BLUR_BRIGHTNESS the screen went darker as the session took over from
// the login screen and lighter again as the fade cleared it.
const LOGIN_BRIGHTNESS = 1;
// The start of a session: the desktop clears out of the blurred wallpaper
// over LOGIN_MS, and the sidebar slides in as on an unlock (lib/peel.js).
const LOGIN_MS = 800;
// Before that the wallpaper fades in out of the login screen's background
// over LOGIN_IN_MS (#lockDialogGroup in the shell's stylesheets, both styles).
const LOGIN_IN_MS = 400;
const LOGIN_GREY = new Color({red: 0x22, green: 0x22, blue: 0x26, alpha: 255});
// The shell and the session's apps are still starting when the session's
// first frames are drawn, and the main loop stops for 50 to 200 ms at a
// time then. The blurred wallpaper stays until 'startup-complete' and then
// until the main loop has run QUIET_MS without a stop (lib/peel.js), at
// most QUIET_LIMIT_MS: a fade that runs during the stops
// skips most of its frames.
const QUIET_MS = 100;
const QUIET_LIMIT_MS = 1000;
// The end of a session (_peelSession): the sidebar slides out and the
// windows shrink to PEEL_SCALE and fade over PEEL_MS, leaving the wallpaper;
// from PEEL_BLUR_AT ms the wallpaper blurs over ENDING_MS.
const PEEL_BLUR_AT = 60;
const ENDING_MS = 500;
// After that the screen goes black over BLACK_MS.
const BLACK_MS = 300;
// ms: the screen comes back if the session still runs this long after: an
// app held the log out, and the dialog asks about it.
const ENDING_BACK_MS = 8000;
// What the end session dialog says on the session bus when it is confirmed
// or cancelled (endSessionDialog.js).
const END_SESSION_PATH = '/org/gnome/SessionManager/EndSessionDialog';
const END_SESSION_IFACE = 'org.gnome.SessionManager.EndSessionDialog';

// px between the edges of a tiled window and the edges of a banner over it.
const BANNER_INSET = 12;
// A window whose left edge is this near the banner's place counts as at the
// sidebar's edge, see _bannerPlace().
const BANNER_EDGE_REACH = 24;
// ms after the last change of the layout before the banner moves: the
// windows take about that long to get to their new places.
const BANNER_LAYOUT_MS = 300;
// ms a banner by the card takes to follow the card to where it has settled.
const BANNER_SETTLE_MS = 200;

// Touchpad units of a three-finger swipe that slide the workspaces by one.
// The shell's own length is 300 (TOUCHPAD_BASE_HEIGHT in swipeTracker.js).
const WORKSPACE_SWIPE_UNITS = 440;
// A progress of the workspaces' slide this near a workspace is at it
// (EPSILON in swipeTracker.js).
const WORKSPACE_AT = 0.005;
// A swipe past the first or the last workspace slides on by a rubber band,
// as a swipe past an end of the strip does (Strip.swipeUpdate): at most
// this share of a workspace (the size of rubberBand).
const WORKSPACE_STRETCH = 0.5;

const BANNER_ALIGN = {
    left: Clutter.ActorAlign.START,
    center: Clutter.ActorAlign.CENTER,
    right: Clutter.ActorAlign.END,
};

/**
 * The wallpaper of every monitor, blurred and darker, over the whole stage,
 * on black. It is a clone of the shell's backgrounds, so it is drawn while
 * the group they are in is hidden or clear.
 */
function wallpaperCover(brightness = BLUR_BRIGHTNESS) {
    // Drawn into one picture before its opacity is applied. Without it the
    // black under the wallpaper and the wallpaper each get the opacity, and
    // halfway through a fade the screen was 25% darker than at either end.
    const cover = new Clutter.Actor({
        background_color: new Color({red: 0, green: 0, blue: 0, alpha: 255}),
        offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
    });
    cover.add_constraint(new Clutter.BindConstraint({
        source: global.stage,
        coordinate: Clutter.BindCoordinate.ALL,
    }));
    const wallpaper = new Clutter.Clone({source: Main.layoutManager._backgroundGroup});
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    wallpaper.add_effect(new Shell.BlurEffect({
        radius: BLUR_RADIUS * scale,
        brightness,
        mode: Shell.BlurMode.ACTOR,
    }));
    cover.add_child(wallpaper);
    return cover;
}

export class Tweaks {
    constructor(config, backdrop) {
        this._config = config;
        this._backdrop = backdrop;
        this._overrides = new Overrides();
        this._cornerHooks = new Map();   // hot corner -> id of its 'trigger' handler
        // Called when the Super key is tapped or a hot corner is hit, with
        // the monitor of that corner, or -1 for the key.
        this.onSuper = null;
    }

    enable() {
        this._watchEnding();

        // The shell closes these popups only through their top bar buttons,
        // and does nothing while the bar is hidden. The items of quick
        // settings call them (Suspend, Restart, an app's settings, ...): the
        // popup stayed open under the lock screen or the dialog.
        for (const [method, role] of [['closeQuickSettings', 'quickSettings'], ['closeCalendar', 'dateMenu']])
            Main.panel[method] = () => Main.panel.statusArea[role]?.menu?.close();
        this._gridlessCalendar(true);

        // A hidden chrome actor still reserves its screen edge, and the shell
        // shows the panel again after every fullscreen change. Turn both off
        // in the layout manager's record for the panel.
        const panelBox = Main.layoutManager.panelBox;
        this._panelRecord = Main.layoutManager._trackedActors?.find(a => a.actor === panelBox);
        if (this._panelRecord) {
            this._panelSaved = {
                affectsStruts: this._panelRecord.affectsStruts,
                trackFullscreen: this._panelRecord.trackFullscreen,
            };
            this._panelRecord.affectsStruts = false;
            this._panelRecord.trackFullscreen = false;
        }
        panelBox.hide();
        panelBox.connectObject('notify::visible', () => {
            if (panelBox.visible)
                panelBox.hide();
        }, this);
        Main.layoutManager._queueUpdateRegions();

        this._applySettings();
        this._ifaceSettings.connectObject('changed::color-scheme', () => {
            if (this._wantedGtkTheme() !== this._gtkTheme)
                this._applySettings();
        }, this);
        this._replaceOverview();
        Main.layoutManager.connectObject(
            'hot-corners-changed', () => this._hookHotCorners(), this);
        this._hookHotCorners();

        this._bannerAlign = Main.messageTray.bannerAlignment;
        this.apply();

        // Notification banners get the card material as they appear. The
        // banner slides in, so its position is read again once it has settled.
        // The banner cannot be wrapped (the message tray owns it), so its
        // shadow is a sibling under it. That sibling is a card of its own
        // with the live blur, as the sidebar's cards and the menus have: the
        // banner shows the windows under it, blurred, and not the picture
        // of the wallpaper over a window. See .kelp-shadow in the stylesheet.
        const bannerBin = Main.messageTray._bannerBin;
        bannerBin?.connectObject(
            'child-added', (_bin, banner) => {
                if (banner === this._bannerShadow)
                    return;
                this._bannerShadow?.destroy();
                this._banner = banner;
                banner.add_style_class_name('kelp-banner');
                // A tiled window is layout.gap from the screen edge. The
                // banner is BANNER_INSET further in, so its edges do not
                // lie on the window's edges.
                const margin =
                    `margin: ${this._config.values.layout.gap + BANNER_INSET}px;`;
                const shadow = this._backdrop.under(banner, 'kelp-shadow-banner',
                    {x_expand: true, y_expand: true, style: margin}, `${margin} `);
                this._bannerShadow = shadow;
                bannerBin.insert_child_below(shadow, banner);
                banner.connectObject('destroy', () => {
                    if (this._banner === banner)
                        this._banner = null;
                    // The shadow of an earlier banner went when this one
                    // was added.
                    if (this._bannerShadow === shadow) {
                        this._bannerShadow = null;
                        shadow.destroy();
                    }
                }, this);
            },
            'transitions-completed', () => {
                if (this._banner)
                    this._backdrop.update(this._banner);
            },
            this);
        // The banner's own animation starts once its first frame is drawn,
        // see settle.js. The message tray creates the transitions after it
        // has added the banner, so they are looked for before the next
        // frame. Without this the first banner after a login takes a step
        // of 35% of the way in one frame.
        bannerBin?.connectObject('child-added', (_bin, banner) => {
            if (banner === this._bannerShadow || this._bannerHoldId)
                return;
            this._bannerHoldId = global.compositor.get_laters().add(
                Meta.LaterType.BEFORE_REDRAW, () => {
                    this._bannerHoldId = 0;
                    holdTransitions(bannerBin, ['opacity', 'y', 'scale-x', 'scale-y', 'translation-x']);
                    return GLib.SOURCE_REMOVE;
                });
        }, this);

        this._bannerByCard(true);

        // The shell is dark unless the "color-scheme" setting is
        // "prefer-light", so with the light style of Settings ("default")
        // it stays dark. With this session value it is light for "default"
        // too and dark for "prefer-dark". The shell then loads its own
        // light theme and this extension's stylesheet-light.css.
        this._colorScheme = Main.sessionMode.colorScheme;
        Main.sessionMode.colorScheme = 'prefer-light';
        St.Settings.get().notify('color-scheme');
    }

    /**
     * GNOME settings that are set while the extension is enabled. Edge
     * tiling is off: dragging a window to a screen edge would show the
     * half-screen preview and then resize the window on drop. The hot
     * corner follows launcher.hotCorner: the shell's hot corner toggles the
     * overview, and that call opens the launcher, see _replaceOverview.
     * The GTK 3 theme is Adwaita-dark while "color-scheme" is "prefer-dark":
     * GTK 3 ignores that key, and Electron apps such as 1Password take their
     * dark or light look from the GTK 3 theme.
     */
    _applySettings() {
        this._hotCorner = !!this._config.values.launcher.hotCorner;
        this._gtkTheme = this._wantedGtkTheme();
        this._overrides.apply([
            {
                schema: 'org.gnome.desktop.interface', key: 'gtk-theme',
                value: GLib.Variant.new_string(this._gtkTheme),
            },
            {
                schema: 'org.gnome.mutter', key: 'edge-tiling',
                value: GLib.Variant.new_boolean(false),
            },
            {
                schema: 'org.gnome.desktop.interface', key: 'enable-hot-corners',
                value: GLib.Variant.new_boolean(this._hotCorner),
            },
        ]);
    }

    _wantedGtkTheme() {
        this._ifaceSettings ??= new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        return this._ifaceSettings.get_string('color-scheme') === 'prefer-dark'
            ? 'Adwaita-dark' : 'Adwaita';
    }

    /**
     * The shell's hot corner plays its ripple only while the overview is
     * opening or closing, and here the overview never opens: the corner
     * opens the launcher. The ripple is played from here, on the same
     * trigger and under the conditions the shell checks before it toggles
     * the overview. The shell makes its corners again when the monitors or
     * the setting change.
     *
     * A corner triggers on two pointer barriers, as long as the top bar is
     * high. The shell makes a corner without them and adds them when the
     * top bar gets its allocation. A hidden bar gets none, so a corner made
     * while the bar is hidden has no barriers and never triggers: that is
     * every corner of a session that starts with the extension enabled.
     * Those corners get their barriers here.
     */
    _hookHotCorners() {
        for (const corner of this._cornerHooks.keys()) {
            if (!corner._pressureBarrier)
                this._cornerHooks.delete(corner);
        }
        const size = Main.layoutManager.panelBox.height;
        for (const corner of Main.layoutManager.hotCorners) {
            const barrier = corner?._pressureBarrier;
            if (!barrier)
                continue;
            if (!corner._verticalBarrier && size > 0)
                corner.setBarrierSize(size);
            if (this._cornerHooks.has(corner))
                continue;
            this._cornerHooks.set(corner, barrier.connect('trigger', () => {
                if (corner._monitor?.inFullscreen ||
                    !Main.overview.shouldToggleByCornerOrButton())
                    return;
                corner._ripples?.playAnimation(corner._x, corner._y);
            }));
        }
    }

    /**
     * The monitor of the hot corner the pointer is pushed into, or -1. The
     * shell's corner calls overview.toggle() with nothing that says which
     * corner it was, and each monitor can have one. Without this the
     * launcher would open on the monitor of the last click, which can be
     * another one.
     */
    _cornerMonitor() {
        const [x, y] = global.get_pointer();
        for (const corner of Main.layoutManager.hotCorners) {
            if (corner?._monitor && Math.abs(x - corner._x) <= 2 && Math.abs(y - corner._y) <= 2)
                return corner._monitor.index;
        }
        return -1;
    }

    _unhookHotCorners() {
        for (const [corner, id] of this._cornerHooks)
            corner._pressureBarrier?.disconnect(id);
        this._cornerHooks.clear();
    }

    /**
     * The overview's window picker, app grid and search repeat what the
     * minimap and the launcher do, so the overview never opens. The Super
     * key, which toggles it, toggles the launcher. Its methods are replaced
     * on the instance, so deleting them in disable() brings the originals
     * back.
     */
    _replaceOverview() {
        const overview = Main.overview;
        if (Main.layoutManager._startingUp)
            this._openSession();
        if (overview.visible)
            overview.hide();
        overview.toggle = () => this.onSuper?.(this._cornerMonitor());
        overview.show = () => {};
        // The three-finger swipe up enters the overview without show().
        if (overview._swipeTracker)
            overview._swipeTracker.enabled = false;
        // Super also closes the launcher, which holds a modal grab.
        Main.wm.allowKeybinding('overlay-key', Shell.ActionMode.NORMAL |
            Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP);
    }

    /**
     * The start of a session: every monitor shows the wallpaper blurred,
     * and the desktop clears out of it, at the same time; the sidebar
     * slides in as it does.
     *
     * Left alone, the shell starts a session in the overview. That hides the
     * windows and the wallpaper of the primary monitor behind the overview's
     * dark background, and keeps the wallpaper of every other monitor hidden
     * until the overview's opening animation is over, about 1.7 s. Those
     * wallpapers then fade in over another second.
     *
     * The extension is enabled at some point during that. Measured in
     * GNOME 51, it is after 'startup-prepared', while the overview's
     * animation runs. The case before 'startup-prepared' is handled too:
     * there the shell is told the session has no overview, and it fades the
     * desktop in itself.
     */
    _openSession() {
        const layout = Main.layoutManager;
        const ui = layout.uiGroup;
        // Everything the shell draws is in this group. Every monitor shows
        // the blurred wallpaper, and the desktop clears out of it. The shell
        // removes its own grey when its animation ends, so the wallpaper
        // stays until the fade is over.
        const backdrop = wallpaperCover(LOGIN_BRIGHTNESS);
        this._startupBackdrop = backdrop;
        setOpening(true);
        // The sidebar is made later in the same enable(), before the first
        // frame. While the blurred wallpaper covers the desktop it is drawn
        // in its place under it, so the work of its first frame is done
        // before the fade. When the fade starts it moves off screen, with
        // the darkening under it off, and slides in once the fade has
        // cleared most of the desktop.
        let made = false;
        let fading = false;
        const slideIn = () => {
            setOpening(false);
            if (this._startupBackdrop)
                this._stopSidebarIn = sidebarIn(this.sidebar, SIDEBAR_AT);
        };
        this._sidebarLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._sidebarLater = 0;
            made = true;
            if (fading)
                slideIn();
            return GLib.SOURCE_REMOVE;
        });

        // The shell keeps the wallpapers of the other monitors hidden and
        // clips the windows to the primary monitor until its animation is
        // over, and it starts a session without an overview at 75% size.
        const reveal = () => {
            ui.set_scale(1, 1);
            global.window_group.remove_clip();
            for (const manager of layout._bgManagers ?? []) {
                const actor = manager.backgroundActor;
                actor.remove_all_transitions();
                actor.show();
                actor.opacity = 255;
            }
        };

        if (Main.sessionMode.hasOverview) {
            Main.sessionMode.hasOverview = false;
            this._startupOverview = true;
        }
        if (Main.overview.visible) {
            // The overview is opening. Its group is made transparent, and
            // the windows it hid are shown, until _replaceOverview() has
            // closed it.
            layout.overviewGroup.opacity = 0;
            Main.overview.connectObject('hidden', () => this._showOverviewGroup(), this);
            global.window_group.show();
            global.top_window_group.show();
            reveal();
            // The blurred wallpaper lies over the desktop and fades out.
            // That is the same cross-fade as the desktop fading in over it,
            // but the desktop is drawn once per frame: a group with an
            // opacity below 255 is drawn into a texture the size of the
            // stage first, every frame, windows and all.
            // The session starts in the grey of the login screen, and the
            // wallpaper fades in out of it over LOGIN_IN_MS. The grey is a
            // layer over the wallpaper, so the wallpaper is drawn and
            // blurred from the first frame, while the grey hides it: its
            // opacity is not changed, which would blur it again in every
            // frame, and the first blur stopped the main loop for 187 ms.
            global.stage.add_child(backdrop);
            const grey = new Clutter.Actor({background_color: LOGIN_GREY});
            grey.add_constraint(new Clutter.BindConstraint({
                source: global.stage,
                coordinate: Clutter.BindCoordinate.ALL,
            }));
            backdrop.add_child(grey);
            const clear = () => {
                fading = true;
                if (made)
                    slideIn();
                backdrop.ease({
                    opacity: 0,
                    duration: LOGIN_MS,
                    mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
                    onStopped: finished => {
                        if (finished)
                            this._endSessionOpening();
                    },
                });
            };
            this._fadeWhenQuiet = () => (this._stopQuiet = whenQuiet(() => {
                grey.ease({
                    opacity: 0,
                    duration: LOGIN_IN_MS,
                    mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
                    onStopped: finished => {
                        if (finished)
                            clear();
                    },
                });
            }, QUIET_MS, QUIET_LIMIT_MS));
            this._stopOverviewOpening();
        } else {
            // The shell fades the group in itself, over the backdrop, now.
            fading = true;
            ui.opacity = 0;
            global.stage.insert_child_below(backdrop, null);
            layout.connectObject('startup-prepared', () => {
                ui.opacity = 0;
                reveal();
            }, this);
        }
        layout.connectObject('startup-complete', () => {
            // The shell has just set the other monitors' wallpapers to
            // transparent, to fade them in over a second.
            reveal();
            this._restoreStartupOverview();
            if (this._fadeWhenQuiet)
                this._fadeWhenQuiet();
            else if (!ui.get_transition('opacity'))
                this._endSessionOpening();
            this._fadeWhenQuiet = null;
        }, this);
    }

    /**
     * The session's end, as its start in reverse. Once the end session
     * dialog is confirmed, the session closes the windows and the shell
     * takes the extensions away and exits; the screen then keeps the
     * shell's last frame until the login screen is drawn, seconds later.
     * So the desktop peels away and the wallpaper is blurred before the dialog
     * says it is confirmed, and what goes after that is not seen.
     */
    _watchEnding() {
        const bus = Gio.DBus.session;
        const on = (signal, fn) => bus.signal_subscribe(null, END_SESSION_IFACE, signal,
            END_SESSION_PATH, null, Gio.DBusSignalFlags.NONE, fn);
        this._endingIds = [
            // An end confirmed some other way than the dialog's buttons
            // (gnome-session-quit --no-prompt): the blurred wallpaper at once.
            ...['ConfirmedLogout', 'ConfirmedShutdown', 'ConfirmedReboot'].map(signal =>
                on(signal, () => this._peelSession(0))),
            on('Canceled', () => this._unpeelSession()),
        ];
        this._ending = null;
        this._endingBackId = 0;

        // A confirmed dialog ends the session as soon as it says so on the
        // bus, and the shell stops drawing a few frames later. So it says
        // so once the peel is over.
        const proto = EndSessionDialog.EndSessionDialog.prototype;
        const confirm = proto._confirm;
        const tweaks = this;
        this._dialogConfirm = confirm;
        proto._confirm = async function (signal) {
            this._stopTimer();
            this._fadeOutDialog();
            await tweaks._peelSession(PEEL_BLUR_AT + ENDING_MS + BLACK_MS);
            return confirm.call(this, signal);
        };
    }

    /**
     * The session's end: the sidebar slides out, the windows shrink and
     * fade, and the wallpaper blurs. Resolves after ms, when it is
     * blurred. The blurred wallpaper stays, over anything added to the stage after it,
     * until the shell exits, or comes back after ENDING_BACK_MS if the
     * session runs on.
     */
    _peelSession(ms) {
        if (!this._ending) {
            const animate = ms > 0 && St.Settings.get().enable_animations;
            const mode = Clutter.AnimationMode.EASE_IN_OUT_QUAD;
            const peeled = [];
            const sidebar = this.sidebar?.actor;
            if (sidebar) {
                peeled.push({actor: sidebar, back: {translation_x: sidebar.translation_x, opacity: sidebar.opacity}});
                sidebar.ease({
                    translation_x: -(sidebar.x + sidebar.width),
                    opacity: 0,
                    duration: animate ? PEEL_MS : 0,
                    mode,
                });
            }
            // The rest the shell draws over the windows (banners, frames,
            // popups, dialogs) fades with them.
            for (const actor of Main.layoutManager.uiGroup.get_children()) {
                if (actor === sidebar || actor === global.window_group || !actor.visible)
                    continue;
                peeled.push({actor, back: {opacity: actor.opacity}});
                actor.ease({opacity: 0, duration: animate ? PEEL_MS : 0, mode});
            }
            // Frames and outlines drawn beside the windows go with them;
            // the wallpaper stays.
            const windows = new Set(global.get_window_actors());
            for (const actor of global.window_group.get_children()) {
                if (windows.has(actor) || actor === Main.layoutManager._backgroundGroup || !actor.visible)
                    continue;
                peeled.push({actor, back: {opacity: actor.opacity}});
                actor.ease({opacity: 0, duration: animate ? PEEL_MS : 0, mode});
            }
            const windowsPeel = windowsOut(animate ? PEEL_MS : 0);
            this.sidebar?.tiling?.fade?.fadeTo(0, animate ? PEEL_MS : 0);
            // The blurred wallpaper comes over what is left: the wallpaper
            // blurs as the windows go.
            const cover = wallpaperCover();
            cover.opacity = 0;
            global.stage.add_child(cover);
            setLayer(cover, 'session-end');
            cover.ease({
                opacity: 255,
                delay: animate ? PEEL_BLUR_AT : 0,
                duration: animate ? ENDING_MS : 0,
                mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
            });
            // Then black, which is what the screen shows next, between the
            // session and the login screen, and the pointer goes.
            const black = new Clutter.Actor({
                background_color: new Color({red: 0, green: 0, blue: 0, alpha: 255}),
                opacity: 0,
            });
            black.add_constraint(new Clutter.BindConstraint({
                source: global.stage,
                coordinate: Clutter.BindCoordinate.ALL,
            }));
            cover.add_child(black);
            const tracker = global.backend.get_cursor_tracker();
            let hidden = false;
            const hidePointer = () => {
                if (!hidden)
                    tracker.inhibit_cursor_visibility();
                hidden = true;
            };
            black.ease({
                opacity: 255,
                delay: animate ? PEEL_BLUR_AT + ENDING_MS : 0,
                duration: animate ? BLACK_MS : 0,
                mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
                onStopped: finished => {
                    if (finished)
                        hidePointer();
                },
            });
            const showPointer = () => {
                if (hidden)
                    tracker.uninhibit_cursor_visibility();
                hidden = false;
            };
            this._ending = {cover, black, showPointer, peeled, windows: windowsPeel};
            debug('session ending: the desktop peels away');
            global.stage.connectObject('child-added', (_stage, child) => {
                if (child !== cover)
                    setLayer(cover, 'session-end');
            }, cover);
            cover.connect('destroy', () => global.stage.disconnectObject(cover));
            this._endingBackId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ENDING_BACK_MS, () => {
                this._endingBackId = 0;
                this._unpeelSession();
                return GLib.SOURCE_REMOVE;
            });
        }
        return new Promise(resolve => {
            if (ms <= 0) {
                resolve();
                return;
            }
            // The end of the session waits for this.
            later(ms, resolve, {flush: true});
        });
    }

    /** The session runs on: everything comes back. */
    _unpeelSession() {
        if (this._endingBackId)
            GLib.source_remove(this._endingBackId);
        this._endingBackId = 0;
        const ending = this._ending;
        this._ending = null;
        if (!ending)
            return;
        debug('session ending: the desktop comes back');
        const mode = Clutter.AnimationMode.EASE_OUT_CUBIC;
        for (const {actor, back} of ending.peeled)
            actor.ease({...back, duration: PEEL_MS, mode});
        ending.windows.back(PEEL_MS);
        ending.showPointer();
        ending.black.ease({opacity: 0, duration: PEEL_MS, mode});
        this.sidebar?.tiling?.fade?.fadeTo(1, PEEL_MS);
        ending.cover.ease({
            opacity: 0, duration: ENDING_MS, mode,
            onStopped: () => ending.cover.destroy(),
        });
    }

    _unwatchEnding() {
        for (const id of this._endingIds ?? [])
            Gio.DBus.session.signal_unsubscribe(id);
        this._endingIds = [];
        if (this._dialogConfirm)
            EndSessionDialog.EndSessionDialog.prototype._confirm = this._dialogConfirm;
        this._dialogConfirm = null;
        if (this._endingBackId)
            GLib.source_remove(this._endingBackId);
        this._endingBackId = 0;
        this._ending?.showPointer();
        this._ending?.cover.destroy();
        this._ending = null;
    }

    _endSessionOpening() {
        this._stopQuiet?.();
        this._stopQuiet = null;
        this._fadeWhenQuiet = null;
        Main.layoutManager.uiGroup.opacity = 255;
        this._startupBackdrop?.destroy();
        this._startupBackdrop = null;
        setOpening(false);
        if (this._sidebarLater)
            global.compositor.get_laters().remove(this._sidebarLater);
        this._sidebarLater = 0;
        // Where the sidebar was not on its way in yet.
        const actor = this.sidebar?.actor;
        if (actor && !actor.get_transition('translation-x') &&
            (actor.translation_x || actor.opacity < 255))
            this._stopSidebarIn = sidebarIn(this.sidebar, 0);
    }

    /**
     * The shell blocks input and key bindings until the last part of the
     * overview's opening animation is over, a second after it starts. The
     * parts are stopped, so that is now. The shell starts them at the first
     * frame, which can be after the extension is enabled, so this is called
     * again when the overview has closed.
     */
    _stopOverviewOpening() {
        const controls = Main.overview._overview?.controls;
        for (const actor of [controls, controls?._searchEntryBin, controls?.dash])
            this._stopTransitions(actor);
    }

    /**
     * A transition removed during its delay never says that it stopped, and
     * the shell waits for the dash's. So it is started without the delay first.
     */
    _stopTransitions(actor) {
        const waiting = actor?.get_transition('translation-y');
        if (waiting?.delay && !waiting.is_playing()) {
            waiting.stop();
            waiting.delay = 0;
            waiting.start();
        }
        actor?.remove_all_transitions();
    }

    /**
     * The shell starts the animation once the overview has been laid out.
     * An overview that closed before the first frame, as on a machine that
     * draws slowly or finds the extension quickly, is hidden and never laid
     * out: the shell then waited for good, with the session grey and its
     * input blocked. The wait is ended here, and the parts it starts, which
     * nothing shows, are stopped and put where they end.
     */
    _endOverviewWait() {
        const controls = Main.overview._overview?.controls;
        const layout = controls?.layout_manager;
        if (!layout?._postAllocationCallbacks?.length)
            return;
        // The animation of the search entry starts from its place on the
        // screen, which is not a number for an actor never laid out.
        const entry = controls._searchEntryBin;
        entry.get_transformed_position = () => [0, 0];
        layout._runPostAllocation();
        // What waited goes on after this handler, before any idle.
        later(0, () => {
            delete entry.get_transformed_position;
            this._settleOverview();
        }, {flush: true, priority: GLib.PRIORITY_HIGH});
    }

    _showOverviewGroup() {
        Main.overview.disconnectObject(this);
        Main.layoutManager.overviewGroup.opacity = 255;
        this._settleOverview();
        if (Main.layoutManager._startingUp)
            this._endOverviewWait();
    }

    /** The parts are where the opening animation ends, for a later overview. */
    _settleOverview() {
        this._stopOverviewOpening();
        const controls = Main.overview._overview?.controls;
        if (!controls)
            return;
        controls.opacity = 255;
        controls._searchEntryBin.translation_y = 0;
        controls.dash.translation_y = 0;
    }

    _restoreStartupOverview() {
        if (this._startupOverview)
            Main.sessionMode.hasOverview = true;
        this._startupOverview = false;
    }

    _restoreOverview() {
        const overview = Main.overview;
        this._restoreStartupOverview();
        this._showOverviewGroup();
        if (this._startupBackdrop) {
            Main.layoutManager.uiGroup.remove_transition('opacity');
            this._endSessionOpening();
        }
        delete overview.toggle;
        delete overview.show;
        if (overview._swipeTracker)
            overview._swipeTracker.enabled = true;
        Main.wm.allowKeybinding('overlay-key',
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW);
    }

    /**
     * The shell's three-finger swipe switches workspaces along one axis.
     * With workspaces stacked vertically it takes vertical swipes and the
     * strip takes horizontal ones. With workspaces in a row both would want
     * the horizontal swipe, so the shell's gesture is detached and the strip
     * keeps it. Super + scroll switches workspaces either way.
     *
     * The shell's gesture takes a swipe of three fingers or more. Here it
     * is connected through a filter that keeps four-finger swipes from it
     * while they open the launcher (gestures.launcherSwipe).
     *
     * The shell's gesture tells its tracker how far the fingers moved and
     * that 300 touchpad units are one workspace, in the last argument of
     * its 'update' and 'end' signals. While the workspaces are stacked the
     * gesture's emit() puts WORKSPACE_SWIPE_UNITS there, so the same
     * movement slides the workspaces 300 / WORKSPACE_SWIPE_UNITS as far.
     * The tracker's time for the rest of the way after the fingers lift is
     * in proportion to that length.
     *
     * A swipe moves the workspaces by one at most. In the shell that holds
     * for a swipe that begins with the workspaces at rest: one that begins
     * while they still slide after the swipe before may end a workspace
     * further, so a second short movement of the fingers passes over a
     * workspace. Here the tracker is given only the two workspaces the
     * slide is between as the places such a swipe can end at.
     *
     * how is 'vertical', 'detached', or 'stock' for the shell's own
     * connection.
     */
    _syncWorkspaceGesture(how) {
        const tracker = Main.wm._workspaceAnimation?._swipeTracker;
        const gesture = tracker?._touchpadGesture;
        if (!gesture?._handleEvent || how === this._workspaceGesture)
            return;
        this._workspaceGesture = how;
        global.stage.disconnectObject(gesture);
        delete gesture.emit;
        delete tracker.confirmSwipe;
        delete tracker._updateGesture;
        if (how === 'detached')
            return;
        const handle = gesture._handleEvent.bind(gesture);
        if (how === 'stock') {
            global.stage.connectObject('event::touchpad', handle, gesture);
            return;
        }
        global.stage.connectObject('event::touchpad', (actor, event) =>
            this._isLauncherSwipe(event) ? Clutter.EVENT_PROPAGATE : handle(actor, event),
        gesture);
        const emit = gesture.emit;
        gesture.emit = (name, ...args) => {
            if (name === 'update' || name === 'end')
                args[args.length - 1] = WORKSPACE_SWIPE_UNITS;
            return emit.call(gesture, name, ...args);
        };
        const confirm = tracker.confirmSwipe;
        tracker.confirmSwipe = (distance, points, progress, cancelProgress) => {
            tracker._kelpEnds = [points[0], points.at(-1)];
            tracker._kelpRaw = null;
            const below = points.filter(point => point <= progress).at(-1);
            const above = points.find(point => point >= progress);
            if (below !== undefined && above !== undefined &&
                progress - below > WORKSPACE_AT && above - progress > WORKSPACE_AT)
                points = [below, above];
            return confirm.call(tracker, distance, points, progress, cancelProgress);
        };
        // The shell stops the slide at the first and the last workspace.
        // Past them it goes on by rubberBand, and comes back when the
        // fingers lift: the end of the swipe goes to the nearest workspace.
        // Between the workspaces the shell's limits stay.
        const update = tracker._updateGesture;
        tracker._updateGesture = function (delta, distance) {
            const ends = this._kelpEnds;
            if (this._state !== 1 || !ends) {
                update.call(this, delta, distance);
                return;
            }
            const [lo, hi] = this._getBounds(this._initialProgress);
            let raw = (this._kelpRaw ?? this._progress) + delta / distance;
            raw = Math.max(lo === ends[0] ? -Infinity : lo, Math.min(hi === ends[1] ? Infinity : hi, raw));
            this._kelpRaw = raw;
            let p = raw;
            if (raw < ends[0])
                p = ends[0] - rubberBand(ends[0] - raw, WORKSPACE_STRETCH);
            else if (raw > ends[1])
                p = ends[1] + rubberBand(raw - ends[1], WORKSPACE_STRETCH);
            this._progress = p;
            this.emit('update', p);
        };
        tracker.orientation = Clutter.Orientation.VERTICAL;
    }

    /** True for a touchpad event that lib/launcher.js handles: a four-finger swipe. */
    _isLauncherSwipe(event) {
        return this._config.values.gestures.launcherSwipe &&
            event.type() === Clutter.EventType.TOUCHPAD_SWIPE &&
            event.get_touchpad_gesture_finger_count() === LAUNCHER_FINGERS;
    }

    /**
     * A banner comes in next to the notification card of the sidebar,
     * with its top level with the card's top, and slides out of the
     * sidebar and back into it. Elsewhere it comes down from the top of
     * the screen, as the shell has it, at the place bannerPosition names:
     * when the config says so, or when the card is not shown.
     *
     * The banner is held at its place by the translation of the shell's
     * bin. The shell moves the bin's y, so its two ways of showing and
     * hiding the banner are replaced here while the banner is by the card.
     */
    _bannerByCard(on) {
        const tray = Main.messageTray;
        if (!on) {
            this._stopBannerFollow?.();
            this._stopBannerFollow = null;
            if (this._bannerPaintId)
                global.stage.disconnect(this._bannerPaintId);
            this._bannerPaintId = 0;
            for (const [name, own] of Object.entries(this._trayOwn ?? {})) {
                if (tray[name] === own)
                    delete tray[name];
            }
            this._trayOwn = null;
            this._bannerHome(tray);
            return;
        }
        const show = tray._updateShowingNotification;
        const hide = tray._hideNotification;
        this._trayOwn = {
            _updateShowingNotification: () => {
                const place = this._bannerPlace(tray);
                if (place?.pending) {
                    // Once the card has been laid out and drawn. The tray
                    // takes the banner as on its way in meanwhile.
                    tray._notificationState = MessageTray.State.SHOWING;
                    if (!this._bannerPaintId) {
                        this._bannerPaintId = global.stage.connect('after-paint', () => {
                            global.stage.disconnect(this._bannerPaintId);
                            this._bannerPaintId = 0;
                            if (tray._notification &&
                                tray._notificationState === MessageTray.State.SHOWING)
                                tray._updateShowingNotification();
                        });
                    }
                    return undefined;
                }
                if (!place) {
                    this._bannerHome(tray);
                    return show.call(tray);
                }
                return this._showBanner(tray, place);
            },
            _hideNotification: animate => this._bannerNear
                ? this._hideBanner(tray, animate) : hide.call(tray, animate),
        };
        Object.assign(tray, this._trayOwn);
    }

    /** The bin of the banners at the place the shell gives it. */
    _bannerHome(tray) {
        const bin = tray._bannerBin;
        if (!bin || !this._bannerNear)
            return;
        this._bannerNear = false;
        tray.clip_to_allocation = true;
        bin.translation_x = bin.translation_y = 0;
        tray.bannerAlignment =
            BANNER_ALIGN[this._config.values.notifications.bannerPosition] ?? Clutter.ActorAlign.END;
    }

    /**
     * The translation of the bin that puts the banner by the card, apart
     * from the edges of the windows behind it (lib/apart.js), or null.
     */
    _bannerPlace(tray) {
        const bin = tray._bannerBin;
        const banner = tray._banner;
        if (this._config.values.notifications.bannerPosition !== 'sidebar' || !bin || !banner)
            return null;
        const anchor = this.sidebar?.bannerAnchor();
        const monitor = this.sidebar?.monitor;
        if (!anchor || !monitor)
            return null;
        if (anchor.pending)
            return anchor;
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // The banner lies in the bin at this margin from its corner, see
        // the banner's style in enable().
        const margin = (this._config.values.layout.gap + BANNER_INSET) * s;
        const [, width] = banner.get_preferred_width(-1);
        const [, height] = banner.get_preferred_height(width);
        const gap = this._config.values.layout.gap * s;
        const bottom = monitor.y + monitor.height - gap;
        // Level with the top of the card: only its x moves, and only away
        // from the left edge of a window that starts at the sidebar's edge,
        // the one edge the banner's own left edge could run along: 12 px,
        // as the other cards beside the sidebar (besidePlace in
        // lib/apart.js). Edges further right moved it for nothing.
        const y = Math.max(monitor.y + gap, Math.min(anchor.y, bottom - height));
        const reach = BANNER_EDGE_REACH * s;
        const edges = windowRects(this.tiling, monitor.index)
            .filter(r => Math.abs(r.x - anchor.x) < reach &&
                r.y < y + height && y < r.y + r.height)
            .map(r => ({x: r.x, y: r.y, width: 0, height: r.height}));
        const rect = apartRect({x: anchor.x, y, width, height}, edges, {
            xLo: anchor.x, xHi: monitor.x + monitor.width - gap,
            yLo: y, yHi: y + height, apart: 12,
        });
        // The bin's corner is that of the tray, which has the work area.
        const [trayX, trayY] = tray.get_transformed_position();
        return {x: Math.round(rect.x - trayX - margin), y: Math.round(rect.y - trayY - margin)};
    }

    /** _updateShowingNotification of the shell, with the banner by the card. */
    _showBanner(tray, place) {
        const bin = tray._bannerBin;
        const notification = tray._notification;
        notification.acknowledged = true;
        notification.playSound();
        if (notification.urgency === MessageTray.Urgency.CRITICAL ||
            notification.source.policy.forceExpanded)
            tray._expandBanner(true);
        tray._notificationState = MessageTray.State.SHOWING;
        bin.remove_all_transitions();
        bin.set_x_align(Clutter.ActorAlign.START);
        bin.y = 0;
        bin.scale_x = bin.scale_y = 1;
        bin.translation_y = place.y;
        // A new banner comes out of the sidebar. One that is shown already
        // moves to the place of its new size.
        const fresh = !this._bannerNear;
        this._bannerNear = true;
        // The tray is on the primary monitor and cuts what it draws to
        // that. The cards can be on another monitor, and the banner with
        // them (Sidebar._homeMonitor).
        tray.clip_to_allocation = false;
        // It follows the card while it is shown, and the windows: once
        // they have moved to a new layout, it eases in or out from the edge
        // of a window that is now at the sidebar's edge or has left it.
        this._stopBannerFollow?.();
        const stopAnchor = this.sidebar?.onBannerAnchorMoved(() => this._settleBanner(tray)) ?? null;
        let laterId = 0;
        const onLayout = () => {
            if (laterId)
                GLib.source_remove(laterId);
            laterId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, BANNER_LAYOUT_MS, () => {
                laterId = 0;
                this._settleBanner(tray);
                return GLib.SOURCE_REMOVE;
            });
        };
        this.tiling?.onChanged(onLayout);
        this._stopBannerFollow = () => {
            stopAnchor?.();
            this.tiling?.offChanged(onLayout);
            if (laterId)
                GLib.source_remove(laterId);
            laterId = 0;
        };
        comeOut(bin, place.x, {
            fresh,
            onComplete: () => {
                tray._notificationState = MessageTray.State.SHOWN;
                tray._showNotificationCompleted();
                tray._updateState();
                // The card may have been on its way to its place.
                this._settleBanner(tray);
            },
        });
    }

    /** The banner by the card moves to where the card is now. */
    _settleBanner(tray) {
        const bin = tray._bannerBin;
        if (!bin || !this._bannerNear || tray._notificationState !== MessageTray.State.SHOWN)
            return;
        const now = this._bannerPlace(tray);
        if (now && !now.pending &&
            (now.x !== bin.translation_x || now.y !== bin.translation_y)) {
            bin.ease({
                translation_x: now.x,
                translation_y: now.y,
                duration: BANNER_SETTLE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }
    }

    /** _hideNotification of the shell, with the banner going into the sidebar. */
    _hideBanner(tray, animate) {
        const bin = tray._bannerBin;
        tray._notificationFocusGrabber.ungrabFocus();
        tray._banner.disconnectObject(tray);
        tray._resetNotificationLeftTimeout();
        bin.remove_all_transitions();
        tray._notificationState = MessageTray.State.HIDING;
        this._stopBannerFollow?.();
        this._stopBannerFollow = null;
        goIn(bin, {
            animate,
            onStopped: () => {
                tray._notificationState = MessageTray.State.HIDDEN;
                tray._hideNotificationCompleted();
                tray._updateState();
            },
        });
    }

    /** Apply the parts that depend on the config. */
    apply() {
        const v = this._config.values;
        if (!this._bannerNear) {
            Main.messageTray.bannerAlignment =
                BANNER_ALIGN[v.notifications.bannerPosition] ?? Clutter.ActorAlign.END;
        }
        this._setWorkspaceLayout(v.layout.verticalWorkspaces);
        if (!!v.launcher.hotCorner !== this._hotCorner)
            this._applySettings();
    }

    _setWorkspaceLayout(vertical) {
        this._syncWorkspaceGesture(vertical ? 'vertical' : 'detached');
        if (vertical) {
            global.workspace_manager.override_workspace_layout(
                Meta.DisplayCorner.TOPLEFT, false, -1, 1);
        } else {
            global.workspace_manager.override_workspace_layout(
                Meta.DisplayCorner.TOPLEFT, false, 1, -1);
        }
    }

    /**
     * The shell's calendar is in the top bar, which stays hidden, and
     * lib/today.js moves it from month to month for its event source. It
     * made 42 day buttons again for each month and for each change of the
     * events (12 ms each, measured): it now only asks the source for the
     * six weeks it would show, the range lib/today.js reads.
     */
    _gridlessCalendar(on) {
        const calendar = Main.panel.statusArea.dateMenu?._calendar;
        if (!calendar?._eventSource || typeof calendar._rebuildCalendar !== 'function')
            return;
        if (!on) {
            if (!Object.hasOwn(calendar, '_rebuildCalendar'))
                return;
            delete calendar._rebuildCalendar;
            calendar._rebuildCalendar();
            calendar._update();
            return;
        }
        const children = calendar.get_children();
        for (let i = calendar._firstDayIndex; i < children.length; i++)
            children[i].destroy();
        calendar._buttons = [];
        calendar._rebuildCalendar = function () {
            // As the shell's: from the start of the week before the month,
            // a week earlier when the month starts on the first day of a
            // week, six weeks on.
            const begin = new Date(this._selectedDate.getFullYear(), this._selectedDate.getMonth(), 1);
            this._calendarBegin = new Date(begin);
            this._markedAsToday = new Date();
            const toWeekStart = (7 + begin.getDay() - this._weekStart) % 7;
            begin.setDate(begin.getDate() - ((toWeekStart === 0 ? 7 : 0) + toWeekStart));
            const end = new Date(begin);
            end.setDate(end.getDate() + 42);
            this._buttons = [];
            this._eventSource.requestRange(begin, end);
        };
        calendar._rebuildCalendar();
    }

    disable() {
        this._stopSidebarIn?.();
        this._stopSidebarIn = null;
        this._unwatchEnding();
        delete Main.panel.closeQuickSettings;
        delete Main.panel.closeCalendar;
        this._gridlessCalendar(false);
        // Only what enable() got as far as saving is put back.
        if (this._colorScheme !== undefined) {
            Main.sessionMode.colorScheme = this._colorScheme;
            this._colorScheme = undefined;
            St.Settings.get().notify('color-scheme');
        }
        Main.layoutManager.disconnectObject(this);
        this._unhookHotCorners();
        this._restoreOverview();
        this._ifaceSettings?.disconnectObject(this);
        this._overrides.restore();
        this._bannerByCard(false);
        Main.messageTray._bannerBin?.disconnectObject(this);
        if (this._bannerHoldId)
            global.compositor.get_laters().remove(this._bannerHoldId);
        this._bannerHoldId = 0;
        // A banner that is on the screen now is the shell's again.
        this._banner?.disconnectObject(this);
        this._banner?.remove_style_class_name('kelp-banner');
        this._bannerShadow?.destroy();
        this._bannerShadow = this._banner = null;
        const panelBox = Main.layoutManager.panelBox;
        panelBox.disconnectObject(this);
        if (this._panelRecord)
            Object.assign(this._panelRecord, this._panelSaved);
        this._panelRecord = null;
        // As the shell shows it: not over a fullscreen window.
        panelBox.visible = !(global.window_group.visible &&
            Main.layoutManager.primaryMonitor?.inFullscreen);
        Main.layoutManager._queueUpdateRegions();

        if (this._bannerAlign !== undefined)
            Main.messageTray.bannerAlignment = this._bannerAlign;
        this._bannerAlign = undefined;
        global.workspace_manager.override_workspace_layout(
            Meta.DisplayCorner.TOPLEFT, false, 1, -1);

        // Workspaces are in a row again: the shell's swipe is horizontal.
        this._syncWorkspaceGesture('stock');
        const tracker = Main.wm._workspaceAnimation?._swipeTracker;
        if (tracker)
            tracker.orientation = Clutter.Orientation.HORIZONTAL;
    }
}
