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

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gvc from 'gi://Gvc';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Screenshot from 'resource:///org/gnome/shell/ui/screenshot.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';
import {Ornament} from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle, QuickSlider, QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {SideMenu} from './menu.js';
import {iconButton, menuRow, menuSeparator, panelGroup, sliderRow, tile, toggleButton} from './ui.js';

// The shell's toggles that kelpshell shows otherwise: Focus is in place of
// Do Not Disturb, and the apps without a window are in the controls card.
const SKIP = new Set(['DoNotDisturbToggle', 'BackgroundAppsToggle']);

// px, logical: between two tiles, the $space-3 of style/_theme.scss.
const TILE_GAP = 8; // the gap between windows (layout.gap)
const SMALL_COLUMNS = 4;

// s: how often an open page looks whether the rows of the shell's menu
// have changed. The menus have no one signal for that.
const PAGE_POLL_S = 1;

// ms after a slider is let go before it follows what it sets again.
const SETTLE_MS = 400;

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
    return Gio.ThemedIcon.new_from_names([...names.map(name => `${name}-symbolic`), ...names]);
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

// ------------------------------------------------------------ Control Center

/**
 * The panel. sidebar: the sidebar, output: the OutputMenu of the volume
 * row, whose devices are the page of the volume slider.
 */
export class ControlCenter extends SideMenu {
    constructor(sidebar, output) {
        super(sidebar, 'kelp-control-center');
        this._output = output;
        this._blocksBanners = true;
        this._qs = Main.panel.statusArea.quickSettings ?? null;
        this._actions = SystemActions.getDefault();
        this._control = Volume.getMixerControl();
        this._focus = sidebar.focus;
        this._awake = new KeepAwake();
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

    close(animate = true) {
        super.close(animate);
        this._unwatch();
    }

    /** Fill again once the signals of this turn of the main loop are in. */
    _soon() {
        if (this._later || !this.isOpen)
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

        // Small toggles: the rest of the shell's, then Keep Awake.
        const toggleRow = grid(SMALL_COLUMNS);
        for (const toggle of small)
            toggleRow.add(this._smallToggle(toggle));
        toggleRow.add(this._awakeToggle());
        const smallGroup = panelGroup();
        smallGroup.add_child(toggleRow.actor);
        this._list.add_child(smallGroup);

        // Sliders: brightness and the microphone as the shell shows them,
        // the volume with the devices as its page.
        const sliders = panelGroup('kelp-panel-sliders');
        for (const item of this._items()) {
            if (item instanceof QuickSlider && item.visible && item.constructor.name !== 'OutputStreamSlider')
                sliders.add_child(this._mirrorSlider(item));
        }
        sliders.insert_child_at_index(this._volumeSlider(), Math.min(1, sliders.get_n_children()));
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
        this._rows.push(this._row({actor: t.main, run: () => toggle.emit('clicked', 1)}));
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
        this._rows.push(this._row({actor: t.actor, run: () => toggle.emit('clicked', 1)}));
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
    _mirrorPage(shellMenu, title, toggle = null) {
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

    /** A slider that sets what a shell slider sets (brightness, the microphone). */
    _mirrorSlider(item) {
        const shell = item.slider;
        const hasMenu = item.menuEnabled && item.menu && menuItems(item.menu).length > 1;
        const row = sliderRow({more: hasMenu});
        const sync = () => {
            row.icon.gicon = item.gicon ?? themed(item.iconName);
            if (!row.slider._held && !row.slider._settling)
                row.slider.value = shell.value;
        };
        sync();
        row.slider._resync = sync;
        this._watch(shell, ['notify::value', sync]);
        this._watch(item, ['notify::gicon', sync], ['notify::icon-name', sync], ['notify::visible', () => this._soon()]);
        this._hold(row.slider);
        // The brightness is set once a frame at most: the shell writes it
        // to the display, which takes longer than the pointer moves.
        let later = 0;
        row.slider.connect('notify::value', () => {
            if (!row.slider._held || later)
                return;
            later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                later = 0;
                shell.value = row.slider.value;
                return GLib.SOURCE_REMOVE;
            });
        });
        row.actor.connect('destroy', () => {
            if (later)
                global.compositor.get_laters().remove(later);
            later = 0;
        });
        row.button.connect('clicked', () => item.emit('icon-clicked'));
        row.button.reactive = item._iconButton?.reactive ?? false;
        if (row.more)
            this._rows.push(this._row({actor: row.more, run: () => this.push(this._mirrorPage(item.menu, item.menu._headerTitle?.text ?? ''))}));
        return row.actor;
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
            if (!row.slider._held && !row.slider._settling)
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
        row.slider._resync = sync;
        this._hold(row.slider);
        row.slider.connect('notify::value', () => {
            const sink = stream();
            if (!sink || !row.slider._held)
                return;
            sink.volume = row.slider.value * max();
            sink.push_volume();
            if (sink.is_muted && row.slider.value > 0)
                sink.change_is_muted(false);
        });
        row.button.connect('clicked', () => {
            const sink = stream();
            sink?.change_is_muted(!sink.is_muted);
        });
        this._rows.push(this._row({actor: row.more, run: () => this.push(this._output.page('Sound Output'))}));
        return row.actor;
    }

    /**
     * slider._held is true while the pointer moves it, so that only a move
     * of the user's is passed on, and the panel does not fill under it.
     */
    _hold(slider) {
        slider._held = false;
        const hold = held => {
            // Let go, the slider stays where it was put while the values
            // set during the drag come back: they are older than it is,
            // and taking them made the knob jump back and forth.
            if (slider._held && !held) {
                slider._settling = true;
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
                    slider._settling = false;
                    // A slider of a panel that closed is gone.
                    if (!slider._held && slider.mapped)
                        slider._resync?.();
                    return GLib.SOURCE_REMOVE;
                });
            }
            slider._held = held;
            this._holding = held;
            if (!held && this._soonAfterHold) {
                this._soonAfterHold = false;
                this._soon();
            }
        };
        slider.connect('drag-begin', () => hold(true));
        slider.connect('drag-end', () => hold(false));
        // A click or a scroll moves it with no drag.
        for (const [signal, held] of [['button-press-event', true], ['button-release-event', false]]) {
            slider.connect(signal, () => {
                hold(held);
                return Clutter.EVENT_PROPAGATE;
            });
        }
        slider.connect('scroll-event', () => {
            hold(true);
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                hold(false);
                return GLib.SOURCE_REMOVE;
            });
            return Clutter.EVENT_PROPAGATE;
        });
    }

    /** Screenshot and recording, settings, lock and the power page. */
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
        add('emblem-system-symbolic', 'Settings', () => {
            this.close();
            Shell.AppSystem.get_default().lookup_app('org.gnome.Settings.desktop')?.activate();
        });
        add('system-lock-screen-symbolic', 'Lock', () => {
            this.close(false);
            this._actions.activateLockScreen();
        }, true);
        const power = this._items().find(item => item.constructor.name === 'SystemItem')?.menu;
        if (power) {
            add('system-shutdown-symbolic', 'Power Off', () => {
            // The shell looks which of them can be done each time its
            // power button is shown.
                this._actions.forceUpdate();
                this.push(this._mirrorPage(power, 'Power Off'));
            });
        }
        return footer;
    }
}
