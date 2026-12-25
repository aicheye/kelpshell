// SPDX-License-Identifier: GPL-3.0-or-later

// Control Center: the panel of system controls beside the sidebar, in place
// of the shell's quick settings popup. It is laid out as Control Center on
// macOS: tiles for what has a page (Wi-Fi, Bluetooth, Focus), small round
// toggles for what is only on or off, the sliders, and a row of buttons at
// the foot. A › opens a page in the panel itself (lib/menu.js).
//
// The tiles follow the shell's own quick settings toggles, those of other
// extensions too, so the shell keeps doing the work: their pages are made
// from the rows of the toggle's menu. Focus and Keep Awake are kelpshell's.

import AccountsService from 'gi://AccountsService';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gvc from 'gi://Gvc';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Screenshot from 'resource:///org/gnome/shell/ui/screenshot.js';
import {Avatar} from 'resource:///org/gnome/shell/ui/userWidget.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';
import {Ornament} from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle, QuickSlider, QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {onDisable} from './cleanup.js';
import {shell} from './compat.js';
import {SideMenu} from './menu.js';
import {MicLevel} from './miclevel.js';
import {VOLUME_SETTLE_MS, VOLUME_WRITE_MS, iconButton, menuHeading, menuRow, menuSeparator, panelGroup, sliderEnd, sliderRow, steadySlider, tile, toggleButton} from './ui.js';

// The shell's toggles that kelpshell shows otherwise: Focus is in place of
// Do Not Disturb, and the apps without a window are in the controls card.
const SKIP = new Set(['DoNotDisturbToggle', 'BackgroundAppsToggle']);

// px, logical: between two tiles, the $space-3 of style/_theme.scss.
const TILE_GAP = 8; // the gap between windows (layout.gap)
const SMALL_COLUMNS = 4;
// The most small toggles in one row.
const SMALL_MAX = 5;

// s: how often an open page looks whether the rows of the shell's menu
// have changed. The menus have no one signal for that.
const PAGE_POLL_S = 1;

function scaleFactor() {
    return St.ThemeContext.get_for_stage(global.stage).scale_factor;
}

function themed(name) {
    return name ? Gio.ThemedIcon.new(name) : null;
}

/**
 * The symbolic form of a themed icon, so that every row of a page is drawn
 * in one colour: the shell's Bluetooth menu has full colour icons for some
 * kinds of device (audio-card, a green chip).
 */
function symbolic(gicon) {
    if (!(gicon instanceof Gio.ThemedIcon))
        return gicon;
    const names = gicon.get_names();
    if (names.some(name => name.endsWith('-symbolic')))
        return gicon;
    // A device type with no symbolic icon in the theme (a Sonos is an
    // audio-card) takes the one of its kind, never the coloured picture.
    const theme = iconTheme();
    const own = names.map(name => `${name}-symbolic`).filter(name => theme.has_icon(name));
    const kind = names.some(name => name.startsWith('audio') || name.includes('speaker'))
        ? 'audio-speakers-symbolic' : 'bluetooth-active-symbolic';
    return Gio.ThemedIcon.new_from_names([...own, kind]);
}

let theme_ = null;
onDisable(() => (theme_ = null));
function iconTheme() {
    theme_ ??= new St.IconTheme();
    return theme_;
}

/** What a shell toggle shows: for tile().sync() and toggleButton().sync(). */
function toggleState(toggle) {
    return {
        gicon: toggle.gicon ?? themed(toggle.iconName),
        title: toggle.title,
        detail: toggle.subtitle,
        checked: toggle.checked,
    };
}

/** Equal columns with TILE_GAP between them. Returns {actor, add(child)}. */
function grid(columns) {
    const gap = TILE_GAP * scaleFactor();
    const layout = new Clutter.GridLayout({column_homogeneous: true, column_spacing: gap, row_spacing: gap});
    const actor = new St.Widget({layout_manager: layout, x_expand: true});
    let count = 0;
    const add = child => {
        layout.attach(child, count % columns, Math.floor(count / columns), 1, 1);
        count++;
    };
    // Empty places keep a short row in the columns of a full one.
    for (let i = 0; i < columns; i++)
        layout.attach(new Clutter.Actor({x_expand: true}), i, 99, 1, 1);
    return {actor, add};
}

// ------------------------------------------------------------ menus mirrored

/** The rows of a shell menu that can be shown, in order, sections opened up. */
function menuItems(menu) {
    const items = [];
    const walk = list => {
        for (const item of list) {
            if (item.actor && !item.actor.visible)
                continue;
            if (item.section?._getMenuItems)
                walk(item.section._getMenuItems());
            else if (item.menu?._getMenuItems && item.constructor.name === 'PopupSubMenuMenuItem')
                walk(item.menu._getMenuItems());
            else if (item._getMenuItems)
                walk(item._getMenuItems());
            else
                items.push(item);
        }
    };
    walk(menu._getMenuItems());
    return items;
}

/** What a shell menu row shows: {separator} or {title, detail, gicon, checked}, or null. */
function itemState(item) {
    if (item.constructor.name === 'PopupSeparatorMenuItem')
        return {separator: true};
    const title = item.label?.text ?? item._label?.text ?? '';
    if (!title)
        return null;
    const icon = item._icon ?? item._signalIcon ?? null;
    const ornament = item._ornament;
    const checked = ornament === Ornament.CHECK || ornament === Ornament.DOT ||
        item._selectedIcon?.visible === true;
    return {
        title,
        detail: item._subtitle?.visible !== false ? item._subtitle?.text ?? '' : '',
        gicon: symbolic(icon?.gicon ?? themed(icon?.icon_name)),
        checked,
        sensitive: item.sensitive !== false,
    };
}

/** A text that changes when anything the page shows changes. */
function menuSignature(menu) {
    return menuItems(menu).map(item => {
        const state = itemState(item);
        return state ? `${state.title}|${state.detail}|${state.checked}|${state.gicon?.to_string?.()}` : '';
    }).join('\n');
}

/**
 * A click on a shell toggle, as St gives it: a toggle in toggle mode (Night
 * Light) changes its checked first, which an emitted clicked alone does not.
 */
function press(toggle) {
    if (toggle.toggle_mode)
        toggle.checked = !toggle.checked;
    toggle.emit('clicked', 1);
}

// The rows of the power page, which the shell gives no icons.
const POWER_ICONS = {
    'Blank Screen': 'video-display-symbolic',
    'Suspend': 'weather-clear-night-symbolic',
    'Restart': 'system-reboot-symbolic',
    'Power Off': 'system-shutdown-symbolic',
    'Log Out': 'system-log-out-symbolic',
};

// --------------------------------------------------------------------- Focus

// The end of Focus, in seconds since the epoch: kept by the shell across
// restarts, see shell_global_set_persistent_state().
const FOCUS_STATE = 'kelp-focus-until';
// Focus that was turned on with no end.
const FOCUS_OPEN = -1;

/**
 * Do Not Disturb with an end, as Focus on macOS: banners stay away until
 * it is turned off or its time is over. Notifications still go to the
 * notifications card.
 */
export class Focus {
    constructor() {
        this._settings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._timer = 0;
        this._listeners = new Set();
        this._settings.connectObject('changed::show-banners', () => {
            // Turned off elsewhere: the end goes too.
            if (!this.on)
                this._store(0);
            this._emit();
        }, this);
        const until = this.until;
        if (until > 0 && until <= Date.now() / 1000)
            this.set(false);
        else
            this._arm();
    }

    destroy() {
        this._settings.disconnectObject(this);
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this._listeners.clear();
    }

    get on() {
        return !this._settings.get_boolean('show-banners');
    }

    /** s since the epoch at which it ends, FOCUS_OPEN for none, 0 when off. */
    get until() {
        const value = global.get_persistent_state('x', FOCUS_STATE);
        return value ? Number(value.unpack()) : 0;
    }

    /** on: whether Focus is on; until: when it ends, s since the epoch, or FOCUS_OPEN. */
    set(on, until = FOCUS_OPEN) {
        this._store(on ? until : 0);
        this._settings.set_boolean('show-banners', !on);
        this._arm();
        this._emit();
    }

    /** fn() is called each time Focus or its end changes. Returns a function that stops that. */
    watch(fn) {
        this._listeners.add(fn);
        return () => this._listeners.delete(fn);
    }

    /** What the tile says under its title. */
    describe() {
        if (!this.on)
            return 'Off';
        const until = this.until;
        if (until <= 0)
            return 'On';
        const end = GLib.DateTime.new_from_unix_local(until);
        const today = GLib.DateTime.new_now_local();
        const clock = end.format('%-l:%M %p');
        return end.get_day_of_year() === today.get_day_of_year() ? `Until ${clock}` : `Until tomorrow, ${clock}`;
    }

    /**
     * The ends to choose from: [title, until] in s since the epoch. This
     * evening is left out once it is evening.
     */
    choices() {
        const now = GLib.DateTime.new_now_local();
        const at = (days, hour) => GLib.DateTime.new_local(now.get_year(), now.get_month(),
            now.get_day_of_month(), hour, 0, 0).add_days(days).to_unix();
        const choices = [['For 1 hour', now.add_hours(1).to_unix()]];
        if (now.get_hour() < 17)
            choices.push(['Until this evening', at(0, 18)]);
        choices.push(['Until tomorrow morning', at(1, 8)]);
        choices.push(['Until I turn it off', FOCUS_OPEN]);
        return choices;
    }

    /**
     * The tile of Focus in a panel (lib/menu.js): it turns Focus on or off,
     * and its › opens the page of its ends.
     */
    tile(menu) {
        const t = tile({more: true});
        t.sync({
            gicon: themed('weather-clear-night-symbolic'),
            title: 'Focus',
            detail: this.describe(),
            checked: this.on,
        });
        menu._rows.push(menu._row({actor: t.main, run: () => this.set(!this.on)}));
        menu._rows.push(menu._row({actor: t.more, run: () => menu.push(this.page())}));
        return t.actor;
    }

    /** The page of the ends: one closes the page, Focus on until then. */
    page() {
        return {
            title: 'Focus',
            fill: menu => {
                const open = this.on && this.until <= 0;
                menu._add(menuRow({icon: null, title: 'Off', checked: !this.on}), () => this.set(false));
                for (const [title, end] of this.choices()) {
                    menu._add(menuRow({icon: null, title, checked: end === FOCUS_OPEN && open}), () => {
                        this.set(true, end);
                        menu.pop();
                    });
                }
                if (this.on && this.until > 0) {
                    menu._list.add_child(menuSeparator());
                    menu._list.add_child(new St.Label({text: this.describe(), style_class: 'kelp-row-empty'}));
                }
            },
        };
    }

    _store(until) {
        global.set_persistent_state(FOCUS_STATE, until ? new GLib.Variant('x', until) : null);
    }

    _arm() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        const until = this.until;
        if (!this.on || until <= 0)
            return;
        const left = Math.max(1, Math.ceil(until - Date.now() / 1000));
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, left, () => {
            this._timer = 0;
            this.set(false);
            return GLib.SOURCE_REMOVE;
        });
    }

    _emit() {
        for (const fn of this._listeners)
            fn();
    }
}

// ---------------------------------------------------------------- Keep Awake

/**
 * Keep Awake: the screen does not blank or lock and the computer does not
 * suspend while it is on, through an inhibitor of the session manager,
 * as Caffeine and Amphetamine do. It ends with the shell.
 */
class KeepAwake {
    constructor() {
        this._cookie = 0;
        this._busy = false;
        this.onChanged = null;
    }

    get on() {
        return this._cookie !== 0;
    }

    toggle() {
        if (this._busy)
            return;
        this._busy = true;
        const call = (method, params, done) => Gio.DBus.session.call(
            'org.gnome.SessionManager', '/org/gnome/SessionManager', 'org.gnome.SessionManager',
            method, params, null, Gio.DBusCallFlags.NONE, -1, null, (bus, result) => {
                try {
                    done(bus.call_finish(result));
                } catch (e) {
                    console.warn(`kelpshell: Keep Awake: ${e.message}`);
                }
                this._busy = false;
                this.onChanged?.();
            });
        if (this.on) {
            const cookie = this._cookie;
            call('Uninhibit', new GLib.Variant('(u)', [cookie]), () => {
                this._cookie = 0;
            });
        } else {
            // 4: suspend, 8: idle.
            call('Inhibit', new GLib.Variant('(susu)', ['org.gnome.Shell', 0, 'Keep Awake', 4 | 8]),
                reply => {
                    [this._cookie] = reply.deepUnpack();
                });
        }
    }

    destroy() {
        if (this.on) {
            Gio.DBus.session.call('org.gnome.SessionManager', '/org/gnome/SessionManager',
                'org.gnome.SessionManager', 'Uninhibit', new GLib.Variant('(u)', [this._cookie]),
                null, Gio.DBusCallFlags.NONE, -1, null, null);
        }
        this._cookie = 0;
        this.onChanged = null;
    }
}

/** Whether two lists have the same items in the same order. */
function sameList(a, b) {
    return a.length === b.length && a.every((item, i) => item === b[i]);
}

// ------------------------------------------------------------ Control Center

/**
 * The panel. sidebar: the sidebar, output: the OutputMenu of the volume
 * row, whose devices are the page of the volume slider.
 */
// The brightness sliders of the panel and its brightness page. While one is
// on screen, GNOME's brightness popup is not shown (see VolumeRow in
// lib/sidebar.js, which does the same for the volume).
const brightnessRows = new Set();

function brightnessRow(actor) {
    brightnessRows.add(actor);
    actor.connect('destroy', () => brightnessRows.delete(actor));
    return actor;
}

/** Whether a brightness slider of the panel is on screen. */
export function brightnessShown() {
    return [...brightnessRows].some(actor => actor.mapped);
}

export class ControlCenter extends SideMenu {
    /** output: the sound menu; volume: the volume row of the sidebar, whose level the slider follows. */
    constructor(sidebar, output, volume) {
        super(sidebar, 'kelp-control-center');
        this._output = output;
        this._volume = volume;
        this._blocksBanners = true;
        // The rows stay from one opening to the next, and follow what
        // they show while the panel is closed (see SideMenu).
        this._keepsRows = true;
        this._rehearsalName = 'control center';
        this._qs = Main.panel.statusArea.quickSettings ?? null;
        this._actions = SystemActions.getDefault();
        this._control = Volume.getMixerControl();
        this._focus = sidebar.focus;
        this._awake = new KeepAwake();
        // The slider of the microphone while the panel has one, and how
        // loud it is.
        this._mic = null;
        this._micLevel = new MicLevel(level => this._mic?.setLevel(level));
        // What _fill() connected to, given back when it fills again or the
        // panel closes: [object, ...].
        this._watched = [];
        this._later = 0;
        this._holding = false;
        this._soonAfterHold = false;
        this._unwatchFocus = this._focus.watch(() => this._soon());
        this._awake.onChanged = () => this._soon();
    }

    destroy() {
        this._unwatch();
        this._unwatchFocus();
        if (this._later)
            GLib.source_remove(this._later);
        this._later = 0;
        this._awake.destroy();
        super.destroy();
    }

    open(anchor) {
        // The monitor's own buttons can have changed its brightness: the
        // kept rows follow it once it is read.
        if (!this.isOpen)
            this._sidebar.displays?.refresh();
        super.open(anchor);
        this._listen();
    }

    close(animate = true) {
        super.close(animate);
        this._listen();
    }

    /** Listen to the microphone while its slider is on screen, and only then. */
    _listen() {
        const source = this.isOpen && this._mic ? this._control.get_default_source() : null;
        this._micLevel.listen(source?.name ?? null);
    }

    /**
     * Fill again once the signals of this turn of the main loop are in.
     * Closed, the rows are out of date and built again before the next
     * opening.
     */
    _soon() {
        if (!this.isOpen) {
            this.markStale();
            return;
        }
        if (this._later)
            return;
        this._later = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._later = 0;
            // A slider under the pointer is not taken from it: the panel
            // fills once it is let go.
            if (this._holding)
                this._soonAfterHold = true;
            else
                this._rebuild();
            return GLib.SOURCE_REMOVE;
        });
    }

    _watch(object, ...signals) {
        const args = signals.flatMap(([name, fn]) => [name, fn]);
        object.connectObject(...args, this);
        this._watched.push(object);
    }

    _unwatch() {
        for (const object of this._watched)
            object.disconnectObject?.(this);
        this._watched = [];
    }

    /** A page fills from its own rows: the tiles of the list go, and what they followed. */
    _fillPage() {
        this._unwatch();
        super._fillPage();
        this._listen();
    }

    /** The shell's quick settings items, in the order the shell has them. */
    _items() {
        return this._qs?.menu?._grid?.get_children() ?? [];
    }

    _fill() {
        this._unwatch();
        this._list.destroy_all_children();
        this._rows = [];
        this._selected = -1;

        const toggles = this._items().filter(item =>
            (item instanceof QuickToggle || item instanceof QuickMenuToggle) &&
            item.visible && !SKIP.has(item.constructor.name));
        // A tile with a page only for a menu that has rows: the menu of
        // Keyboard has only a slider.
        const big = toggles.filter(t => t instanceof QuickMenuToggle && t.menuEnabled &&
            menuItems(t.menu).some(item => itemState(item)?.title));
        const small = toggles.filter(t => !big.includes(t));

        // Tiles: the shell's toggles that have a menu, then Focus.
        const tiles = grid(2);
        for (const toggle of big)
            tiles.add(this._toggleTile(toggle));
        tiles.add(this._focus.tile(this));
        const group = panelGroup();
        group.add_child(tiles.actor);
        this._list.add_child(group);

        // Small toggles: the rest of the shell's, then Keep Awake. Up to
        // SMALL_MAX in one row, more in rows as even as they can be: five
        // in four columns left one alone in a second row.
        const count = small.length + 1;
        const columns = count <= SMALL_COLUMNS ? SMALL_COLUMNS : Math.ceil(count / Math.ceil(count / SMALL_MAX));
        const toggleRow = grid(columns);
        for (const toggle of small)
            toggleRow.add(this._smallToggle(toggle));
        toggleRow.add(this._awakeToggle());
        const smallGroup = panelGroup();
        smallGroup.add_child(toggleRow.actor);
        this._list.add_child(smallGroup);

        // Sliders: brightness as the shell shows it, with the monitors on
        // a cable, the volume with the devices as its page, and the
        // microphone, which the shell shows only while an app records.
        const sliders = panelGroup('kelp-panel-sliders');
        let brightness = false;
        for (const item of this._items()) {
            if (!(item instanceof QuickSlider) || !item.visible ||
                ['OutputStreamSlider', 'InputStreamSlider'].includes(item.constructor.name))
                continue;
            if (item.constructor.name === 'BrightnessItem' && !brightness) {
                brightness = true;
                sliders.add_child(this._brightness(item));
            } else {
                sliders.add_child(this._mirrorSlider(item));
            }
        }
        if (!brightness) {
            const monitors = this._brightness(null);
            if (monitors)
                sliders.insert_child_at_index(monitors, 0);
        }
        const volume = this._volumeSlider();
        sliders.insert_child_at_index(volume, Math.min(1, sliders.get_n_children()));
        const microphone = this._microphoneSlider();
        if (microphone)
            sliders.insert_child_above(microphone, volume);
        // A slider without a › puts its knob at full in line with the ›s.
        const hasMore = row => row.get_children().some(c => c.has_style_class_name?.('kelp-tile-more'));
        for (const row of sliders.get_children().filter(r => !hasMore(r)))
            row.add_child(sliderEnd());
        this._list.add_child(sliders);

        this._list.add_child(this._footer());
    }

    /** A tile that follows a shell toggle with a menu; its › opens the menu as a page. */
    _toggleTile(toggle) {
        const t = tile({more: true});
        const sync = () => t.sync(toggleState(toggle));
        sync();
        this._watch(toggle,
            ['notify::checked', sync], ['notify::title', sync], ['notify::subtitle', sync],
            ['notify::gicon', sync], ['notify::icon-name', sync],
            ['notify::visible', () => this._soon()], ['notify::menu-enabled', () => this._soon()]);
        this._rows.push(this._row({actor: t.main, run: () => press(toggle)}));
        const open = () => this.push(this._mirrorPage(toggle.menu, toggle.title, toggle));
        this._rows.push(this._row({actor: t.more, run: open}));
        return t.actor;
    }

    _smallToggle(toggle) {
        const t = toggleButton();
        const sync = () => t.sync(toggleState(toggle));
        sync();
        this._watch(toggle,
            ['notify::checked', sync], ['notify::title', sync],
            ['notify::gicon', sync], ['notify::icon-name', sync],
            ['notify::visible', () => this._soon()]);
        this._rows.push(this._row({actor: t.actor, run: () => press(toggle)}));
        return t.actor;
    }

    _awakeToggle() {
        const t = toggleButton();
        t.sync({gicon: themed('preferences-desktop-screensaver-symbolic'), title: 'Keep Awake', checked: this._awake.on});
        this._rows.push(this._row({actor: t.actor, run: () => this._awake.toggle()}));
        return t.actor;
    }

    /**
     * The rows of a shell menu as a page, followed while it is shown. The
     * Wi-Fi toggle scans for networks while its page is shown, as it does
     * while its menu is open. A row that opens a window closes the panel.
     */
    _mirrorPage(shellMenu, title, toggle = null, icons = null) {
        let poll = 0;
        let last = '';
        return {
            title: shellMenu._headerTitle?.text || title,
            enter: () => {
                toggle?._startScanning?.();
                poll = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, PAGE_POLL_S, () => {
                    if (menuSignature(shellMenu) !== last)
                        this._rebuild();
                    return GLib.SOURCE_CONTINUE;
                });
            },
            fill: menu => {
                last = menuSignature(shellMenu);
                const settings = new Set(Object.values(shellMenu._settingsActions ?? {}));
                let lastWasLine = true;
                const items = menuItems(shellMenu);
                for (const [index, item] of items.entries()) {
                    const state = itemState(item);
                    if (!state)
                        continue;
                    if (state.separator) {
                        if (!lastWasLine && index < items.length - 1)
                            menu._list.add_child(menuSeparator());
                        lastWasLine = true;
                        continue;
                    }
                    lastWasLine = false;
                    // A Bluetooth device: its icon in a circle, filled while
                    // it is connected, as the outputs of the sound page and
                    // as macOS shows them, with no word for it.
                    const device = item._device ?? null;
                    if (device && 'connected' in device) {
                        const row = menuRow({
                            icon: state.gicon,
                            title: device.alias || device.name || state.title,
                            checked: device.connected,
                            round: true,
                        });
                        menu._add(row, () => item.activate(Clutter.get_current_event()));
                        continue;
                    }
                    // Rows of the shell's without an icon can be given one
                    // by their title, without its "…" (icons).
                    const named = icons?.[state.title.replace(/…$/, '')];
                    if (!state.gicon && named)
                        state.gicon = themed(named);
                    const hasIcon = state.gicon !== null;
                    const row = menuRow({
                        icon: hasIcon ? state.gicon : false,
                        title: state.title,
                        detail: state.detail || null,
                        checked: settings.has(item) ? null : state.checked,
                    });
                    row.actor.reactive = state.sensitive;
                    menu._add(row, () => {
                        if (settings.has(item))
                            menu.close();
                        item.activate(Clutter.get_current_event());
                    });
                }
            },
            leave: () => {
                toggle?._stopScanning?.();
                if (poll)
                    GLib.source_remove(poll);
                poll = 0;
            },
        };
    }

    /**
     * Brightness: one slider for every screen, the laptop's (the shell's
     * slider, item, or null without one) and the monitors on a cable
     * (lib/ddc.js). With monitors its › opens the page of each screen's
     * own slider. Returns null with no screen to set.
     */
    _brightness(item) {
        const displays = this._sidebar.displays;
        const monitors = displays?.list ?? [];
        let sync = () => {};
        if (displays) {
            // The panel fills again when a monitor comes or goes.
            this._watched.push({
                disconnectObject: displays.watch(() => {
                    if (!sameList(displays.list, monitors))
                        this._soon();
                    else
                        sync();
                }),
            });
            // The monitor's own buttons can have changed it.
            displays.refresh();
        }
        if (!monitors.length)
            return item ? brightnessRow(this._mirrorSlider(item)) : null;
        const page = () => this.push(this._brightnessPage());
        if (item)
            return brightnessRow(this._mirrorSlider(item, {page, write: value => displays.setEvery(value)}));

        // No screen of the shell's: the slider shows the first monitor.
        const row = sliderRow({more: true});
        row.icon.icon_name = 'display-brightness-symbolic';
        row.button.reactive = row.button.can_focus = false;
        sync = () => {
            if (!row.slider.held)
                row.slider.value = monitors[0].value;
        };
        sync();
        this._steady(row.slider, value => displays.setEvery(value), sync);
        this._rows.push(this._row({actor: row.more, run: page}));
        return brightnessRow(row.actor);
    }

    /**
     * The page of the brightness slider: a slider for each screen under
     * its name, and Link Displays, which gives them one brightness that
     * the brightness keys move too.
     */
    _brightnessPage() {
        const displays = this._sidebar.displays;
        let stop = null;
        return {
            title: 'Brightness',
            fill: menu => {
                stop?.();
                const syncs = [];
                const add = (name, icon, value, write, watch = null) => {
                    menu._list.add_child(menuHeading(name));
                    const row = sliderRow();
                    row.icon.icon_name = icon;
                    row.button.reactive = row.button.can_focus = false;
                    row.slider.accessible_name = name;
                    const sync = () => {
                        if (!row.slider.held && value() !== null)
                            row.slider.value = value();
                    };
                    sync();
                    this._steady(row.slider, write, sync);
                    watch?.(row, sync);
                    syncs.push(sync);
                    menu._list.add_child(brightnessRow(row.actor));
                };
                for (const scale of shell.brightnessManager?.scales ?? []) {
                    add(scale.name, 'computer-symbolic', () => scale.value, value => (scale.value = value),
                        (row, sync) => scale.connectObject('notify::value', sync, row.actor));
                }
                const monitors = displays.list;
                for (const display of monitors) {
                    add(display.name, 'video-display-symbolic', () => display.value,
                        value => displays.set(display, value));
                }
                menu._list.add_child(menuSeparator());
                menu._add(menuRow({
                    icon: 'video-joined-displays-symbolic', title: 'Link Displays', checked: displays.linked, round: true,
                }), () => (displays.linked = !displays.linked));
                // The page fills again for a monitor that comes or goes
                // and for the link.
                const linked = displays.linked;
                const unwatch = displays.watch(() => {
                    if (!sameList(displays.list, monitors) || displays.linked !== linked)
                        this._soon();
                    else
                        syncs.forEach(fn => fn());
                });
                stop = () => {
                    unwatch();
                    stop = null;
                };
            },
            leave: () => stop?.(),
        };
    }

    /**
     * A slider that sets what a shell slider sets (brightness, the
     * microphone). page: what its › opens in place of the shell's menu;
     * write(value): what it sets in place of the shell's slider; onSlider:
     * told the slider, which then shows a level too (LevelSlider).
     */
    _mirrorSlider(item, {page = null, write = null, onSlider = null} = {}) {
        const theirs = item.slider;
        const hasMenu = !!page || (item.menuEnabled && item.menu && menuItems(item.menu).length > 1);
        const row = sliderRow({more: hasMenu, level: !!onSlider});
        onSlider?.(row.slider);
        const sync = () => {
            row.icon.gicon = item.gicon ?? themed(item.iconName);
            if (!row.slider.held)
                row.slider.value = theirs.value;
        };
        sync();
        this._watch(theirs, ['notify::value', sync]);
        this._watch(item, ['notify::gicon', sync], ['notify::icon-name', sync],
            ['notify::visible', () => this._soon()], ['notify::menu-enabled', () => this._soon()]);
        this._steady(row.slider, write ?? (value => (theirs.value = value)), sync);
        row.button.connect('clicked', () => item.emit('icon-clicked'));
        row.button.reactive = item._iconButton?.reactive ?? false;
        if (row.more)
            this._rows.push(this._row({actor: row.more, run: page ?? (() => this.push(this._mirrorPage(item.menu, item.menu._headerTitle?.text ?? '')))}));
        return row.actor;
    }

    /** The microphone and how loud it is, with the inputs as its page. null without one. */
    _microphoneSlider() {
        const item = this._items().find(i => i.constructor.name === 'InputStreamSlider');
        if (!item)
            return null;
        const had = !!item.stream;
        this._watch(this._control, ['default-source-changed', () => {
            if (!!this._control.get_default_source() !== had)
                this._soon();
            else
                this._listen();
        }]);
        if (!had)
            return null;
        return this._mirrorSlider(item, {
            onSlider: slider => {
                this._mic = slider;
                slider.accessible_name = 'Microphone';
                slider.add_style_class_name('kelp-mic-slider');
                slider.connect('destroy', () => {
                    if (this._mic === slider)
                        this._mic = null;
                });
            },
        });
    }

    /** The output volume, with the devices of the sound menu as its page. */
    _volumeSlider() {
        const row = sliderRow({more: true});
        const control = this._control;
        const stream = () => control.get_state() === Gvc.MixerControlState.READY
            ? control.get_default_sink() : null;
        const max = () => control.get_vol_max_norm();
        const sync = () => {
            const sink = stream();
            row.actor.visible = !!sink;
            if (!sink)
                return;
            const muted = sink.is_muted;
            const level = muted ? 0 : sink.volume / max();
            if (!row.slider.held)
                row.slider.value = Math.min(1, level);
            const steps = ['low', 'medium', 'high'];
            const step = muted || level === 0 ? 'muted' : steps[Math.min(2, Math.floor(level * 3))];
            row.icon.icon_name = `audio-volume-${step}-symbolic`;
        };
        let watched = null;
        const follow = () => {
            if (watched)
                watched.disconnectObject(row);
            watched = stream();
            watched?.connectObject('notify::volume', sync, 'notify::is-muted', sync, row);
            sync();
        };
        this._watch(control, ['active-output-update', follow], ['default-sink-changed', follow]);
        row.actor.connect('destroy', () => watched?.disconnectObject(row));
        follow();
        // As fast as the sidebar's slider: also the levels AirPods send
        // before PipeWire has them.
        const unwatch = this._volume?.watchLevel(level => {
            if (!row.slider.held && !stream()?.is_muted)
                row.slider.value = level;
        });
        if (unwatch)
            row.actor.connect('destroy', unwatch);
        this._steady(row.slider, value => {
            const sink = stream();
            if (!sink)
                return;
            sink.volume = value * max();
            sink.push_volume();
            if (sink.is_muted && value > 0)
                sink.change_is_muted(false);
        }, sync, true);
        row.button.connect('clicked', () => {
            const sink = stream();
            sink?.change_is_muted(!sink.is_muted);
        });
        this._rows.push(this._row({actor: row.more, run: () => this.push(this._output.page('Sound Output'))}));
        return row.actor;
    }

    /** steadySlider(), and the panel does not fill again under a held slider. */
    _steady(slider, write, resync, volume = false) {
        steadySlider(slider, {
            write,
            resync,
            ...volume ? {every: VOLUME_WRITE_MS, settle: VOLUME_SETTLE_MS} : {},
            onHold: held => {
                this._holding = held;
                if (!held && this._soonAfterHold) {
                    this._soonAfterHold = false;
                    this._soon();
                }
            },
        });
    }

    /** The picture of the user, as round as the buttons beside it. */
    _accountButton() {
        const user = AccountsService.UserManager.get_default().get_user(GLib.get_user_name());
        const button = new St.Button({
            style_class: 'kelp-panel-button kelp-account-button',
            accessible_name: 'Account',
            can_focus: true,
        });
        const avatar = new Avatar(user, {styleClass: 'kelp-account-picture', reactive: false});
        const glyph = new St.Icon({
            icon_name: 'avatar-default-symbolic', style_class: 'kelp-panel-button-icon',
        });
        // The picture is read again once the account is loaded and when it
        // changes. Without one, a glyph as large as those beside it.
        const update = () => {
            avatar.update();
            button.set_child(avatar.child ? glyph : avatar);
        };
        user.connectObject('notify::is-loaded', update, 'changed', update, button);
        button.connect('destroy', () => {
            avatar.destroy();
            glyph.destroy();
        });
        update();
        return button;
    }

    /** Lock, switch to another user and log out, as the shell has them. */
    _accountPage() {
        const user = AccountsService.UserManager.get_default().get_user(GLib.get_user_name());
        const actions = this._actions;
        actions.forceUpdate();
        return {
            title: user.get_real_name() || user.get_user_name() || GLib.get_user_name(),
            fill: menu => {
                const run = fn => () => {
                    this.close(false);
                    fn();
                };
                if (actions.canLockScreen) {
                    menu._add(menuRow({icon: 'system-lock-screen-symbolic', title: 'Lock'}),
                        run(() => actions.activateLockScreen()));
                }
                if (actions.canSwitchUser) {
                    menu._add(menuRow({icon: 'system-switch-user-symbolic', title: 'Switch User…'}),
                        run(() => actions.activateSwitchUser()));
                }
                // The shell offers Log Out only with more than one user or
                // session, which left Lock alone on the page. Here it shows
                // unless the lockdown setting forbids it, as on macOS, and
                // asks the session manager itself when the shell would not.
                const forbidden = new Gio.Settings({schema_id: 'org.gnome.desktop.lockdown'})
                    .get_boolean('disable-log-out');
                if (actions.canLogout || (!forbidden && actions._session)) {
                    menu._add(menuRow({icon: 'system-log-out-symbolic', title: 'Log Out…'}),
                        run(() => {
                            if (actions.canLogout) {
                                actions.activateLogout();
                                return;
                            }
                            Main.overview.hide();
                            actions._session.LogoutAsync(0).catch(logError);
                        }));
                }
            },
        };
    }

    /**
     * The battery: its icon and how full it is, as the shell's power item
     * of its quick settings has them, which keeps following UPower. It
     * opens the Power page of Settings, as that item does. null without a
     * battery.
     */
    _batteryButton() {
        const item = this._items().find(i => i.constructor.name === 'SystemItem')?._powerToggle;
        if (!item)
            return null;
        const icon = new St.Icon({style_class: 'kelp-panel-button-icon'});
        const text = new St.Label({style_class: 'kelp-battery-text', y_align: Clutter.ActorAlign.CENTER});
        const box = new St.BoxLayout({style_class: 'kelp-battery-box'});
        box.add_child(icon);
        box.add_child(text);
        const button = new St.Button({
            style_class: 'kelp-panel-button kelp-battery-button',
            child: box,
            can_focus: true,
        });
        const sync = () => {
            button.visible = item.visible;
            icon.gicon = item.gicon ?? themed(item.icon_name || item.fallback_icon_name || 'battery-missing-symbolic');
            text.text = item.title ?? '';
            button.accessible_name = `Battery ${item.title ?? ''}`;
        };
        sync();
        this._watch(item, ['notify::visible', sync], ['notify::title', sync],
            ['notify::gicon', sync], ['notify::icon-name', sync]);
        this._rows.push(this._row({
            actor: button,
            run: () => {
                this.close();
                Shell.AppSystem.get_default().lookup_app('gnome-power-panel.desktop')?.activate();
            },
        }));
        return button;
    }

    /** Screenshot and recording, settings, the battery, the account page and the power page. */
    _footer() {
        const footer = new St.BoxLayout({style_class: 'kelp-panel-footer', x_expand: true});
        const add = (icon, name, run, end = false) => {
            const button = iconButton(icon, name);
            if (end)
                footer.add_child(new St.Widget({x_expand: true}));
            footer.add_child(button);
            this._rows.push(this._row({actor: button, run}));
        };
        // One button for both, as on macOS: the screenshot tool has its
        // own switch to recording.
        add('screenshot-recorded-symbolic', 'Screenshot or Recording', () => {
            this.close(false);
            Screenshot.showScreenshotUI();
        });
        add('applications-system-symbolic', 'Settings', () => {
            this.close();
            Shell.AppSystem.get_default().lookup_app('org.gnome.Settings.desktop')?.activate();
        });
        const battery = this._batteryButton();
        if (battery)
            footer.add_child(battery);
        // The account: its picture, opening a page with the lock, the
        // switch to another user and the logout.
        footer.add_child(new St.Widget({x_expand: true}));
        const account = this._accountButton();
        footer.add_child(account);
        this._rows.push(this._row({actor: account, run: () => this.push(this._accountPage())}));
        const power = this._items().find(item => item.constructor.name === 'SystemItem')?.menu;
        if (power) {
            add('system-shutdown-symbolic', 'Power Off', () => {
            // The shell looks which of them can be done each time its
            // power button is shown.
                this._actions.forceUpdate();
                this.push(this._mirrorPage(power, 'Power Off', null, POWER_ICONS));
            });
        }
        return footer;
    }
}
