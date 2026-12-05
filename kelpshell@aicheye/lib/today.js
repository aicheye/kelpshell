// SPDX-License-Identifier: GPL-3.0-or-later

// Today: the panel of the day beside the sidebar, in place of the shell's
// calendar popup. From the top: Focus, the month with a dot under each day
// that has events, the events of the day chosen (today at first) with the
// time to the next one, the world clocks and the weather, and the
// notifications grouped by app, as Notification Center on macOS has them.
// A group opens as a page (lib/menu.js) with each of its notifications and
// a way to turn the app's notifications off.
//
// The events, the clocks and the weather are those of the shell's calendar
// popup, which keeps loading them: its event source, its world clocks and
// its weather client.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {SideMenu} from './menu.js';
import {menuHeading, menuRow, menuSeparator, panelGroup} from './ui.js';

const VERTICAL = Clutter.Orientation.VERTICAL;
const DAY_MS = 24 * 60 * 60 * 1000;
// The groups of notifications shown before "Show more".
const GROUPS = 4;
// ms the panel waits after the events change before it fills again.
const EVENTS_WAIT_MS = 250;

function label(text, styleClass, props = {}) {
    return new St.Label({text, style_class: styleClass, ...props});
}

function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function sameMonth(a, b) {
    return !!a && !!b && a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}

function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** 9:30 AM, as the clock card writes the time. */
function clock(date) {
    return GLib.DateTime.new_from_unix_local(Math.floor(date.getTime() / 1000)).format('%-l:%M %p');
}

/** How long ago, short: now, 5m, 2h, Mon, Dec 5. */
function ago(datetime) {
    if (!datetime)
        return '';
    const now = GLib.DateTime.new_now_local();
    const minutes = Math.floor(now.difference(datetime) / 60e6);
    if (minutes < 1)
        return 'now';
    if (minutes < 60)
        return `${minutes}m`;
    if (minutes < 24 * 60)
        return `${Math.floor(minutes / 60)}h`;
    if (minutes < 7 * 24 * 60)
        return datetime.format('%a');
    return datetime.format('%b %-d');
}

/** In 25 min, in 2 h, now: the time to an event of today. */
function until(date) {
    const minutes = Math.round((date.getTime() - Date.now()) / 60000);
    if (minutes <= 0)
        return 'now';
    if (minutes < 60)
        return `in ${minutes} min`;
    return `in ${Math.round(minutes / 60)} h`;
}

/** The text of a notification: its title over one line of its body. */
function notificationText(title, body) {
    const box = new St.BoxLayout({orientation: VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
    const titleLabel = label(title, 'kelp-note-title');
    titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    box.add_child(titleLabel);
    if (body) {
        const bodyLabel = label(body.replace(/\s+/g, ' '), 'kelp-note-body');
        bodyLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        box.add_child(bodyLabel);
    }
    return box;
}

export class Today extends SideMenu {
    constructor(sidebar) {
        super(sidebar, 'kelp-control-center kelp-today');
        this._blocksBanners = true;
        this._focus = sidebar.focus;
        this._dateMenu = Main.panel.statusArea.dateMenu ?? null;
        // The month shown and the day chosen in it.
        this._month = startOfDay(new Date());
        this._month.setDate(1);
        this._day = startOfDay(new Date());
        this._later = 0;
        this._watched = [];
        this._showAll = false;
        this._unwatchFocus = this._focus.watch(() => this._soon());
    }

    destroy() {
        this._unwatch();
        this._unwatchFocus();
        if (this._later)
            GLib.source_remove(this._later);
        this._later = 0;
        super.destroy();
    }

    open(anchor) {
        if (!this.isOpen) {
            // Each time it opens, at today.
            this._day = startOfDay(new Date());
            this._month = new Date(this._day.getFullYear(), this._day.getMonth(), 1);
            this._showAll = false;
        }
        super.open(anchor);
    }

    close(animate = true) {
        super.close(animate);
        this._unwatch();
    }

    get _events() {
        return this._dateMenu?._eventSource ?? null;
    }

    /**
     * Fill again a little later, once. wait: ms; the events come in
     * several replies after the source empties itself, and the panel
     * fills once for all of them.
     */
    _soon(wait = 0) {
        if (this._later || !this.isOpen)
            return;
        this._later = GLib.timeout_add(GLib.PRIORITY_DEFAULT, wait, () => {
            this._later = 0;
            this._rebuild();
            return GLib.SOURCE_REMOVE;
        });
    }

    _watch(object, ...signals) {
        object.connectObject(...signals.flat(), this);
        this._watched.push(object);
    }

    _unwatch() {
        for (const object of this._watched)
            object.disconnectObject?.(this);
        this._watched = [];
    }

    _fillPage() {
        this._unwatch();
        super._fillPage();
    }

    _fill() {
        this._unwatch();
        this._list.destroy_all_children();
        this._rows = [];
        this._selected = -1;

        // The events of the month shown. The shell's own calendar, which
        // is not shown, asks its event source for the weeks of the month it
        // is at each time the events change, so it is moved to this month:
        // a range of this panel's own would be swapped for its range at
        // once, and each swap loads the events again, without end.
        const events = this._events;
        if (events) {
            const calendar = this._dateMenu?._calendar;
            if (calendar && !sameMonth(calendar._selectedDate, this._month))
                calendar.setDate(this._month);
            this._watch(events, ['changed', () => this._soon(EVENTS_WAIT_MS)]);
        }
        const tray = Main.messageTray;
        this._watch(tray, ['source-added', () => this._soon()], ['source-removed', () => this._soon()]);

        this._list.add_child(this._focusGroup());
        this._list.add_child(this._monthGroup());
        this._list.add_child(this._eventsGroup());
        const world = this._worldGroup();
        if (world)
            this._list.add_child(world);
        const notes = this._notesGroup();
        if (notes)
            this._list.add_child(notes);
    }

    /** Focus, as in Control Center. */
    _focusGroup() {
        const group = panelGroup();
        group.add_child(this._focus.tile(this));
        return group;
    }

    /** The first day of the six weeks the month grid shows. */
    _gridStart() {
        const offset = (this._month.getDay() - Shell.util_get_week_start() + 7) % 7;
        return new Date(this._month.getFullYear(), this._month.getMonth(), 1 - offset);
    }

    /** The month: its name with ‹ and ›, the days of the week, six weeks. */
    _monthGroup() {
        const group = panelGroup('kelp-month');
        const head = new St.BoxLayout({style_class: 'kelp-month-head', x_expand: true});
        const name = GLib.DateTime.new_local(this._month.getFullYear(), this._month.getMonth() + 1, 1, 0, 0, 0)
            .format(this._month.getFullYear() === new Date().getFullYear() ? '%B' : '%B %Y');
        head.add_child(label(name, 'kelp-month-name', {x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
        const step = (iconName, months, accessibleName) => {
            const button = new St.Button({
                style_class: 'kelp-month-step',
                child: new St.Icon({icon_name: iconName, style_class: 'kelp-month-step-glyph'}),
                accessible_name: accessibleName,
                can_focus: true,
            });
            this._rows.push(this._row({
                actor: button,
                run: () => {
                    this._month = new Date(this._month.getFullYear(), this._month.getMonth() + months, 1);
                    this._rebuild();
                },
            }));
            head.add_child(button);
        };
        // Back to today, while another day or month is shown.
        const now = startOfDay(new Date());
        if (!sameDay(this._day, now) || !sameMonth(this._month, now)) {
            const back = new St.Button({
                label: 'Today', style_class: 'kelp-heading-button', can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            this._rows.push(this._row({
                actor: back,
                run: () => {
                    this._day = now;
                    this._month = new Date(now.getFullYear(), now.getMonth(), 1);
                    this._rebuild();
                },
            }));
            head.add_child(back);
        }
        step('go-previous-symbolic', -1, 'Previous Month');
        step('go-next-symbolic', 1, 'Next Month');
        group.add_child(head);

        const layout = new Clutter.GridLayout({column_homogeneous: true});
        const days = new St.Widget({layout_manager: layout, x_expand: true, style_class: 'kelp-month-days'});
        const first = this._gridStart();
        for (let i = 0; i < 7; i++) {
            const date = new Date(first.getTime() + i * DAY_MS);
            const letter = GLib.DateTime.new_local(date.getFullYear(), date.getMonth() + 1, date.getDate(), 0, 0, 0)
                .format('%a').slice(0, 1);
            layout.attach(label(letter, 'kelp-month-weekday', {x_align: Clutter.ActorAlign.CENTER}), i, 0, 1, 1);
        }
        const today = new Date();
        const events = this._events;
        for (let i = 0; i < 42; i++) {
            const date = new Date(first.getFullYear(), first.getMonth(), first.getDate() + i);
            const box = new St.BoxLayout({orientation: VERTICAL, x_align: Clutter.ActorAlign.CENTER});
            box.add_child(label(`${date.getDate()}`, 'kelp-day-number', {x_align: Clutter.ActorAlign.CENTER}));
            const dot = new St.Widget({style_class: 'kelp-day-dot', x_align: Clutter.ActorAlign.CENTER});
            dot.opacity = events?.hasEvents(date) ? 255 : 0;
            box.add_child(dot);
            const button = new St.Button({style_class: 'kelp-day', child: box, can_focus: true, x_expand: true});
            if (date.getMonth() !== this._month.getMonth())
                button.add_style_class_name('kelp-day-other');
            if (sameDay(date, today))
                button.add_style_class_name('kelp-day-today');
            if (sameDay(date, this._day))
                button.add_style_pseudo_class('checked');
            this._rows.push(this._row({
                actor: button,
                run: () => {
                    this._day = date;
                    if (date.getMonth() !== this._month.getMonth())
                        this._month = new Date(date.getFullYear(), date.getMonth(), 1);
                    this._rebuild();
                },
            }));
            layout.attach(button, i % 7, 1 + Math.floor(i / 7), 1, 1);
        }
        group.add_child(days);
        return group;
    }

    /**
     * The events of the day chosen, each with its time; today the next one
     * says how long until it starts. Its row opens the calendar app.
     */
    _eventsGroup() {
        const group = panelGroup('kelp-panel-list');
        const day = this._day;
        const today = sameDay(day, new Date());
        const title = today ? 'Today'
            : GLib.DateTime.new_local(day.getFullYear(), day.getMonth() + 1, day.getDate(), 0, 0, 0).format('%A, %B %-d');
        group.add_child(menuHeading(title));
        const end = new Date(day.getTime() + DAY_MS);
        const list = (this._events?.getEvents(day, end) ?? [])
            .filter(e => e.end > day && e.date < end)
            .sort((a, b) => a.date - b.date);
        const calendar = Shell.AppSystem.get_default().lookup_app('org.gnome.Calendar.desktop');
        const open = () => {
            this.close();
            calendar?.activate();
        };
        if (list.length === 0) {
            group.add_child(label(this._events?.isLoading ? 'Loading…' : 'No events', 'kelp-row-empty'));
            return group;
        }
        let next = today ? list.find(e => e.date > new Date()) : null;
        for (const event of list) {
            const allDay = event.date <= day && event.end >= end;
            const time = allDay ? 'All day' : `${clock(event.date)} – ${clock(event.end)}`;
            const row = menuRow({
                icon: false,
                title: notificationText(event.summary, time),
                detail: event === next ? until(event.date) : null,
                styleClass: event.end < new Date() ? 'kelp-event kelp-event-past' : 'kelp-event',
            });
            row.title.x_expand = true;
            if (row.detail)
                row.detail.x_expand = false;
            if (event === next)
                next = null;
            group.add_child(row.actor);
            this._rows.push(this._row({actor: row.actor, run: open}));
        }
        return group;
    }

    /** The world clocks and the weather of the shell's calendar popup, or null. */
    _worldGroup() {
        const rows = [];
        const weather = this._dateMenu?._weatherItem?._weatherClient;
        if (weather?.available && weather.hasLocation && weather.info?.is_valid()) {
            const info = weather.info;
            rows.push(menuRow({
                icon: Gio.ThemedIcon.new(info.get_symbolic_icon_name()),
                title: info.get_location_name(),
                detail: info.get_temp_summary(),
            }));
            rows.at(-1).run = () => {
                this.close();
                weather.activateApp();
            };
        }
        const now = GLib.DateTime.new_now_local();
        for (const {location} of this._dateMenu?._clocksItem?._locations ?? []) {
            const tz = location.get_timezone();
            if (!tz)
                continue;
            const there = now.to_timezone(GLib.TimeZone.new_identifier(tz.get_identifier()) ?? GLib.TimeZone.new_utc());
            const diff = Math.round((there.get_utc_offset() - now.get_utc_offset()) / 3600e6);
            const sameDate = there.get_day_of_year() === now.get_day_of_year();
            let detail = there.format('%-l:%M %p');
            if (!sameDate)
                detail += there.compare(now) > 0 || diff > 0 ? ', tomorrow' : ', yesterday';
            rows.push(menuRow({
                icon: Gio.ThemedIcon.new('preferences-system-time-symbolic'),
                title: location.get_city_name() || location.get_name(),
                detail,
            }));
            rows.at(-1).run = () => {
                this.close();
                Shell.AppSystem.get_default().lookup_app('org.gnome.clocks.desktop')?.activate();
            };
        }
        if (rows.length === 0)
            return null;
        const group = panelGroup('kelp-panel-list');
        for (const row of rows) {
            group.add_child(row.actor);
            this._rows.push(this._row({actor: row.actor, run: row.run}));
        }
        return group;
    }

    /**
     * The notifications by app, the app with the newest first: {title,
     * sources, notes}, notes newest first. One app can have more than one
     * source (each notify-send is one), so they go together by name.
     */
    _apps() {
        const time = n => n.datetime?.to_unix() ?? 0;
        const apps = new Map();
        for (const source of Main.messageTray.getSources()) {
            if (source.notifications.length === 0)
                continue;
            const app = apps.get(source.title) ?? {title: source.title, sources: [], notes: []};
            app.sources.push(source);
            app.notes.push(...source.notifications);
            apps.set(source.title, app);
        }
        for (const app of apps.values())
            app.notes.sort((a, b) => time(b) - time(a));
        return [...apps.values()].sort((a, b) => time(b.notes[0]) - time(a.notes[0]));
    }

    /**
     * A row of a notification, or of an app with its newest one: the time
     * at the right edge.
     */
    _noteRow(n, source, text) {
        const row = menuRow({
            icon: n.gicon ?? source.icon ?? Gio.ThemedIcon.new('dialog-information-symbolic'),
            iconClass: 'kelp-note-icon',
            title: text,
            detail: ago(n.datetime),
            styleClass: 'kelp-note',
        });
        row.title.x_expand = true;
        row.detail.x_expand = false;
        row.detail.y_align = Clutter.ActorAlign.START;
        return row;
    }

    /**
     * The notifications by app: each group shows its newest one and how
     * many there are. A group of one opens it; a larger group opens as a page.
     */
    _notesGroup() {
        for (const source of Main.messageTray.getSources()) {
            this._watch(source,
                ['notification-added', () => this._soon()],
                ['notification-removed', () => this._soon()]);
        }
        const apps = this._apps();
        if (apps.length === 0)
            return null;
        const group = panelGroup('kelp-panel-list kelp-notes');
        const head = new St.BoxLayout({x_expand: true});
        head.add_child(menuHeading('Notifications'));
        const clear = new St.Button({label: 'Clear All', style_class: 'kelp-heading-button', can_focus: true});
        this._rows.push(this._row({
            actor: clear,
            run: () => {
                for (const app of this._apps())
                    this._clear(app);
            },
        }));
        head.add_child(clear);
        group.add_child(head);
        const shown = this._showAll ? apps : apps.slice(0, GROUPS);
        for (const app of shown) {
            const newest = app.notes[0];
            const count = app.notes.length;
            const row = this._noteRow(newest, newest.source ?? app.sources[0], notificationText(
                newest.title || app.title, count > 1 ? `${app.title} · ${count} notifications` : newest.body));
            group.add_child(row.actor);
            this._rows.push(this._row({
                actor: row.actor,
                run: () => {
                    if (count > 1) {
                        this.push(this._appPage(app.title));
                        return;
                    }
                    this.close();
                    newest.activate();
                },
            }));
        }
        if (shown.length < apps.length) {
            const more = menuRow({title: `Show ${apps.length - shown.length} More`, styleClass: 'kelp-row-more'});
            group.add_child(more.actor);
            this._rows.push(this._row({
                actor: more.actor,
                run: () => {
                    this._showAll = true;
                    this._rebuild();
                },
            }));
        }
        return group;
    }

    _clear(app) {
        for (const n of [...app.notes]) {
            if (!n.resident)
                n.destroy();
        }
    }

    /** The page of one app: each notification, Clear, and whether it may send them. */
    _appPage(title) {
        return {
            title,
            fill: menu => {
                const app = this._apps().find(a => a.title === title) ?? {title, sources: [], notes: []};
                for (const n of app.notes) {
                    menu._add(this._noteRow(n, n.source ?? app.sources[0], notificationText(n.title, n.body)), () => {
                        menu.close();
                        n.activate();
                    });
                }
                if (app.notes.length === 0)
                    menu._list.add_child(label('No notifications', 'kelp-row-empty'));
                menu._list.add_child(menuSeparator());
                if (app.notes.length > 0) {
                    menu._add(menuRow({icon: null, title: 'Clear'}), () => {
                        this._clear(app);
                        menu.pop();
                    });
                }
                // The app's own setting, as Settings › Notifications has it.
                const settings = app.sources.map(source => source.policy?._settings).find(x => x) ?? null;
                if (settings?.settings_schema?.has_key('enable')) {
                    const on = settings.get_boolean('enable');
                    menu._add(menuRow({icon: null, title: 'Allow Notifications', checked: on}), () => {
                        settings.set_boolean('enable', !on);
                        menu._rebuild();
                    });
                }
            },
        };
    }
}
