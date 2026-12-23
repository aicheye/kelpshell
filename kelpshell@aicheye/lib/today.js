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

import {onDisable} from './cleanup.js';
import {kept as keptStore} from './kept.js';
import {SideMenu} from './menu.js';
import {SLIDE} from './motion.js';
import {menuRow, menuSeparator, panelGroup, sectionButton, sectionHead} from './ui.js';

const VERTICAL = Clutter.Orientation.VERTICAL;
const DAY_MS = 24 * 60 * 60 * 1000;
// The groups of notifications shown before "Show more".
const GROUPS = 4;
// ms without a change of the events after which a month counts as loaded.
const EVENTS_WAIT_MS = 400;
// ms the Today button of the month takes to open or close beside ‹ and ›.
const BACK_MS = 200;
// ms a month that takes the place of another comes in over, as a page of
// the panel does (lib/menu.js), from SLIDE px to the side it lies on.
const MONTH_MS = 200;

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

/** Whether event is in [begin, end), as the shell has it. */
function overlaps(event, begin, end) {
    if (event.date.getTime() === event.end.getTime())
        return event.date >= begin && event.date < end;
    return event.date < end && event.end > begin;
}

// The events of the months seen, across opens and reloads: {events, months},
// events by id, months the keys (year * 12 + month) of the months loaded.
const seen = keptStore('todayEvents', () => ({events: new Map(), months: new Set()}));
onDisable(() => {
    seen.events.clear();
    seen.months.clear();
});

function monthKey(month) {
    return month.getFullYear() * 12 + month.getMonth();
}

/**
 * The events of the shell's event source, with those of the months it was
 * at before. The source holds the weeks of one month, those the shell's
 * own calendar (not shown) asks it for, and empties itself each time the
 * calendar moves to another month. The events of each month it holds are
 * kept here once they stop changing for EVENTS_WAIT_MS, and the month
 * before and the month after the one shown are loaded too, one after the
 * other, so that ‹ and › show their events at once. The source ends at
 * the month shown, whose changes it keeps giving.
 */
class MonthEvents {
    constructor(dateMenu, onChange) {
        this._dateMenu = dateMenu;
        this._onChange = onChange;
        this._month = null;
        this._queue = [];
        this._wait = 0;
        this._shown = '';
    }

    get _source() {
        return this._dateMenu?._eventSource ?? null;
    }

    get available() {
        return !!this._source;
    }

    /** Follow the source, from month on. */
    start(month) {
        this._source?.connectObject('changed', () => this._settle(), this);
        this._month = null;
        this.want(month);
    }

    stop() {
        this._source?.disconnectObject(this);
        if (this._wait)
            GLib.source_remove(this._wait);
        this._wait = 0;
        this._queue = [];
        this._month = null;
    }

    /** month is shown: load it if it is not kept, and the months beside it. */
    want(month) {
        if (this._month && sameMonth(this._month, month))
            return;
        this._month = month;
        this._shown = this._signature();
        const beside = [-1, 1].map(k => new Date(month.getFullYear(), month.getMonth() + k, 1))
            .filter(m => !seen.months.has(monthKey(m)));
        const kept = seen.months.has(monthKey(month));
        this._queue = kept ? [...beside, month] : [month, ...beside, month];
        this._step();
    }

    /** Move the calendar to the next month to load. */
    _step() {
        const calendar = this._dateMenu?._calendar;
        const next = this._queue[0];
        if (!next || !calendar)
            return;
        if (!sameMonth(calendar._selectedDate, next))
            calendar.setDate(next);
        // Also when the source was there already, and nothing changes.
        this._settle();
    }

    /** The source changed: keep what it holds once it stops changing. */
    _settle() {
        if (this._wait)
            GLib.source_remove(this._wait);
        this._wait = GLib.timeout_add(GLib.PRIORITY_DEFAULT, EVENTS_WAIT_MS, () => {
            this._wait = 0;
            this._keep();
            return GLib.SOURCE_REMOVE;
        });
    }

    _keep() {
        const source = this._source;
        const calendar = this._dateMenu?._calendar;
        const begin = source?._curRequestBegin, end = source?._curRequestEnd;
        if (!source || !begin || !end || !calendar)
            return;
        const loading = this.isLoading;
        for (const [id, event] of seen.events) {
            if (overlaps(event, begin, end))
                seen.events.delete(id);
        }
        const found = source.getEvents(begin, end);
        for (const event of found)
            seen.events.set(event.id, event);
        // A month with no events is loaded again the next time: the
        // source may have been slower than EVENTS_WAIT_MS.
        const month = calendar._selectedDate;
        if (found.length > 0)
            seen.months.add(monthKey(month));
        if (this._queue[0] && sameMonth(this._queue[0], month))
            this._queue.shift();
        const shown = this._signature();
        // A month without events has nothing new to show once it is
        // loaded, but no longer "Loading…".
        if (shown !== this._shown || loading !== this.isLoading) {
            this._shown = shown;
            this._onChange();
        }
        this._step();
    }

    /** What the month shown has, to tell a change. */
    _signature() {
        if (!this._month)
            return '';
        const begin = new Date(this._month.getFullYear(), this._month.getMonth(), -6);
        const end = new Date(this._month.getFullYear(), this._month.getMonth() + 1, 7);
        return this.getEvents(begin, end).map(e => `${e.id}${e.summary}${e.date.getTime()}${e.end.getTime()}`).join('|');
    }

    /** The events from begin to end, those kept and those of the source, by start. */
    getEvents(begin, end) {
        const all = new Map(seen.events);
        const source = this._source;
        if (source?._curRequestBegin) {
            for (const event of source.getEvents(source._curRequestBegin, source._curRequestEnd))
                all.set(event.id, event);
        }
        return [...all.values()].filter(e => overlaps(e, begin, end)).sort((a, b) => a.date - b.date);
    }

    hasEvents(day) {
        return this.getEvents(startOfDay(day), new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)).length > 0;
    }

    /** Loading the month shown, which has no events kept. */
    get isLoading() {
        return !!this._month && !seen.months.has(monthKey(this._month)) && this._queue.length > 0;
    }
}

export class Today extends SideMenu {
    constructor(sidebar) {
        super(sidebar, 'kelp-control-center kelp-today');
        this._blocksBanners = true;
        // The rows stay from one opening to the next while they show the
        // same day (see SideMenu): the texts that follow the clock are
        // set again as it opens (_clocks).
        this._keepsRows = true;
        this._rehearsalName = 'today';
        this._clocks = [];
        this._filledKey = null;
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
        this._monthEvents = new MonthEvents(this._dateMenu, () => this._soon());
    }

    destroy() {
        this._monthEvents.stop();
        this._unwatch();
        this._unwatchFocus();
        if (this._later)
            GLib.source_remove(this._later);
        this._later = 0;
        super.destroy();
    }

    open(anchor) {
        if (!this.isOpen) {
            this._atToday();
            this._monthEvents.start(this._month);
        }
        super.open(anchor);
    }

    rehearse(anchor) {
        if (this.isOpen)
            return null;
        this._atToday();
        return super.rehearse(anchor);
    }

    /** Each time it opens, at today. */
    _atToday() {
        this._day = startOfDay(new Date());
        this._month = new Date(this._day.getFullYear(), this._day.getMonth(), 1);
        this._showAll = false;
        if (this._filledKey !== this._viewKey()) {
            this._rowsFresh = false;
            this._backShown = null;
            this._shownMonth = null;
        }
    }

    /**
     * What the rows show apart from the texts in _clocks: the day, the
     * month, the events of the day that are over and the one that comes
     * next.
     */
    _viewKey() {
        const now = new Date();
        const list = this._dayEvents();
        const past = list.filter(e => e.end < now).length;
        const next = sameDay(this._day, now) ? list.findIndex(e => e.date > now) : -1;
        return [this._day.getTime(), this._month.getTime(), this._showAll, now.toDateString(),
            list.length, past, next, this._events?.isLoading ?? null].join('|');
    }

    _refreshRows() {
        for (const fn of this._clocks)
            fn();
    }

    close(animate = true) {
        if (!this.isOpen)
            return;
        super.close(animate);
        this._monthEvents.stop();
        // Closed at another day or month: the rows of today are built and
        // drawn again before the next opening.
        const now = startOfDay(new Date());
        if (!sameDay(this._day, now) || !sameMonth(this._month, now) || this._showAll)
            this.markStale();
    }

    get _events() {
        return this._monthEvents.available ? this._monthEvents : null;
    }

    /**
     * Fill again a little later, once. wait: ms; the events come in
     * several replies after the source empties itself, and the panel
     * fills once for all of them.
     */
    _soon(wait = 0) {
        if (!this.isOpen) {
            this.markStale();
            return;
        }
        if (this._later)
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
        this._clocks = [];
        this._filledKey = this._viewKey();

        // The events of the month shown, see MonthEvents. The shell's own
        // calendar, which is not shown, asks its event source for the
        // weeks of the month it is at each time the events change, so it
        // is moved from month to month: a range of this panel's own would
        // be swapped for its range at once, and each swap loads the events
        // again, without end.
        if (this.isOpen)
            this._monthEvents.want(this._month);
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
        const name = GLib.DateTime.new_local(this._month.getFullYear(), this._month.getMonth() + 1, 1, 0, 0, 0)
            .format(this._month.getFullYear() === new Date().getFullYear() ? '%B' : '%B %Y');
        const head = sectionHead(name, {strong: true});
        const step = (iconName, months, accessibleName) => {
            const button = new St.Button({
                style_class: 'kelp-month-step',
                y_align: Clutter.ActorAlign.CENTER,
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
        const wanted = !sameDay(this._day, now) || !sameMonth(this._month, now);
        const back = sectionButton('Today');
        if (wanted) {
            this._rows.push(this._row({
                actor: back,
                run: () => {
                    this._day = now;
                    this._month = new Date(now.getFullYear(), now.getMonth(), 1);
                    this._rebuild();
                },
            }));
        }
        head.add_child(back);
        this._showBack(head, back, this._backShown ?? wanted, wanted);
        this._backShown = wanted;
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
        // Another month than the one shown before comes in from its side.
        const shown = this._shownMonth;
        this._shownMonth = this._month;
        if (shown && !sameMonth(shown, this._month)) {
            const side = this._month > shown ? 1 : -1;
            for (const actor of [head.get_first_child(), days]) {
                actor.opacity = 0;
                actor.translation_x = side * SLIDE * St.ThemeContext.get_for_stage(global.stage).scale_factor;
                // Once on the stage: before, an ease ends at once.
                const id = actor.connect('notify::mapped', () => {
                    actor.disconnect(id);
                    actor.ease({
                        opacity: 255,
                        translation_x: 0,
                        duration: MONTH_MS,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    });
                });
            }
        }
        return group;
    }

    /**
     * The Today button of the month head, shown at first as was and then
     * as wanted. When they differ it opens or closes over BACK_MS: its
     * width grows from 0, or shrinks to it, as it fades, and ‹ and › move
     * aside with it. A closed one takes no room, the spacing of the head
     * beside it included, which a margin of minus that spacing cancels.
     */
    _showBack(head, back, was, wanted) {
        if (!was && !wanted) {
            back.visible = false;
            return;
        }
        if (was && wanted)
            return;
        back.opacity = was ? 255 : 0;
        // Measured once it is on the stage, with its style.
        const id = back.connect('notify::mapped', () => {
            back.disconnect(id);
            const [, width] = back.get_preferred_width(-1);
            const spacing = head.get_theme_node().get_length('spacing');
            const shut = {width: 0, margin_left: -spacing, opacity: 0};
            const open = {width, margin_left: 0, opacity: 255};
            // Cut at its edge while it is narrow, not shortened to "To…".
            back.clip_to_allocation = true;
            back.child.ellipsize = Pango.EllipsizeMode.NONE;
            back.reactive = wanted;
            Object.assign(back, was ? open : shut);
            back.ease({
                ...wanted ? open : shut,
                duration: BACK_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onStopped: () => {
                    if (wanted)
                        back.width = -1;
                    else
                        back.visible = false;
                },
            });
        });
    }

    /**
     * The events of the day chosen, each with its time; today the next one
     * says how long until it starts. Its row opens the calendar app.
     */
    /** The events of the day shown, the first first. */
    _dayEvents() {
        const day = this._day;
        const end = new Date(day.getTime() + DAY_MS);
        return (this._events?.getEvents(day, end) ?? [])
            .filter(e => e.end > day && e.date < end)
            .sort((a, b) => a.date - b.date);
    }

    _eventsGroup() {
        const group = panelGroup('kelp-panel-list');
        const day = this._day;
        const today = sameDay(day, new Date());
        const title = today ? 'Today'
            : GLib.DateTime.new_local(day.getFullYear(), day.getMonth() + 1, day.getDate(), 0, 0, 0).format('%A, %B %-d');
        group.add_child(sectionHead(title));
        const end = new Date(day.getTime() + DAY_MS);
        const list = this._dayEvents();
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
            if (row.detail) {
                row.detail.x_expand = false;
                const detail = row.detail;
                this._clocks.push(() => (detail.text = until(event.date)));
            }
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
        for (const {location} of this._dateMenu?._clocksItem?._locations ?? []) {
            const tz = location.get_timezone();
            if (!tz)
                continue;
            const zone = GLib.TimeZone.new_identifier(tz.get_identifier()) ?? GLib.TimeZone.new_utc();
            const detail = () => {
                const now = GLib.DateTime.new_now_local();
                const there = now.to_timezone(zone);
                const diff = Math.round((there.get_utc_offset() - now.get_utc_offset()) / 3600e6);
                const sameDate = there.get_day_of_year() === now.get_day_of_year();
                const time = there.format('%-l:%M %p');
                if (sameDate)
                    return time;
                return `${time}${there.compare(now) > 0 || diff > 0 ? ', tomorrow' : ', yesterday'}`;
            };
            rows.push(menuRow({
                icon: Gio.ThemedIcon.new('preferences-system-time-symbolic'),
                title: location.get_city_name() || location.get_name(),
                detail: detail(),
            }));
            const shown = rows.at(-1).detail;
            if (shown)
                this._clocks.push(() => (shown.text = detail()));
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
     * A notification as a card, laid out as the banners are (see
     * style/_notification-banners.scss): a line with the app's icon, its
     * name, the time and a button that clears it, then the picture of the
     * notification beside its title and text. count: more than one shows
     * the edges of the cards under it, as a stack on macOS.
     */
    _noteCard(n, app, {count = 1, wrap = false, onClose}) {
        const source = n.source ?? app.sources[0];
        const card = new St.BoxLayout({style_class: 'kelp-note-card', orientation: VERTICAL, x_expand: true});

        const picture = n.gicon ?? null;
        // With no picture there is no column to centre the icon in: the
        // icon starts the line, level with the title, and the name follows it.
        const head = new St.BoxLayout({
            style_class: picture ? 'kelp-note-head' : 'kelp-note-head kelp-note-head-plain',
            x_expand: true,
        });
        head.add_child(new St.Icon({
            gicon: source?.icon ?? Gio.ThemedIcon.new('dialog-information-symbolic'),
            style_class: 'kelp-note-app-icon', y_align: Clutter.ActorAlign.CENTER,
        }));
        const name = count > 1 ? `${app.title} · ${count}` : app.title;
        const appLabel = label(name, 'kelp-note-app', {x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        appLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        head.add_child(appLabel);
        const time = label(ago(n.datetime), 'kelp-note-time', {y_align: Clutter.ActorAlign.CENTER});
        this._clocks.push(() => (time.text = ago(n.datetime)));
        head.add_child(time);
        const close = new St.Button({
            style_class: 'kelp-note-close', can_focus: true, accessible_name: 'Clear',
            child: new St.Icon({icon_name: 'window-close-symbolic', style_class: 'kelp-note-close-glyph'}),
        });
        close.connect('clicked', () => onClose());
        head.add_child(close);
        card.add_child(head);

        const box = new St.BoxLayout({style_class: 'kelp-note-box', x_expand: true});
        if (picture) {
            const themed = picture instanceof Gio.ThemedIcon && picture.get_names()[0]?.endsWith('-symbolic');
            box.add_child(new St.Icon({
                gicon: picture,
                style_class: themed ? 'kelp-note-picture kelp-note-picture-themed' : 'kelp-note-picture',
                y_align: Clutter.ActorAlign.START,
            }));
        }
        const text = new St.BoxLayout({orientation: VERTICAL, x_expand: true, style_class: 'kelp-note-text'});
        const title = label(n.title || app.title, 'kelp-note-title');
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        text.add_child(title);
        if (n.body) {
            const body = label(wrap ? n.body : n.body.replace(/\s+/g, ' '), 'kelp-note-body');
            if (wrap)
                body.clutter_text.line_wrap = true;
            else
                body.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            text.add_child(body);
        }
        box.add_child(text);
        card.add_child(box);

        const button = new St.Button({style_class: 'kelp-note', child: card, x_expand: true, can_focus: true});
        if (count <= 1)
            return button;
        // The edges of the next two cards under this one.
        const stack = new St.BoxLayout({orientation: VERTICAL, x_expand: true});
        stack.add_child(button);
        for (let i = 1; i <= Math.min(2, count - 1); i++)
            stack.add_child(new St.Widget({style_class: `kelp-note-under kelp-note-under-${i}`, x_expand: true}));
        stack._button = button;
        return stack;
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
        const head = sectionHead('Notifications');
        const clear = sectionButton('Clear All');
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
            const card = this._noteCard(newest, app, {count, onClose: () => this._clear(app)});
            group.add_child(card);
            this._rows.push(this._row({
                actor: card._button ?? card,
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
                    const card = this._noteCard(n, app, {wrap: true, onClose: () => n.destroy()});
                    menu._add({actor: card}, () => {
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
