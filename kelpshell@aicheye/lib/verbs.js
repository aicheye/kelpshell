// SPDX-License-Identifier: GPL-3.0-or-later

// What the launcher does when the query says so: the window that had the
// focus before it opened ("close window", "move to workspace 2"), apps
// ("quit firefox", "kill steam"), the shell's quick settings toggles
// ("wifi off", "toggle dark mode"), the volume and the brightness
// ("volume 40", "brightness 60"), timers ("timer 10m tea"), names of
// workspaces ("name workspace Music", then "music" goes there), the text or
// a colour on the screen ("copy text", "pick colour"), and !bangs, a search
// on a site ("!gh gnome shell").
//
// A typed verb that is whole ranks over every other result. Part of one
// ("vol", "wif") gives a row like an app's, and a row that needs more
// ("Move to Workspace…") puts its start in the search field.
//
// The toggles and the brightness are the shell's own quick settings items,
// as Control Center (lib/control.js) shows them, so the shell does the
// work. The volume is set on the shell's mixer control.
//
// Timers run on when the screen locks, which takes the launcher down: their
// notification comes on the lock screen.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gvc from 'gi://Gvc';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Screenshot from 'resource:///org/gnome/shell/ui/screenshot.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

import {durationSeconds, durationText, parseDuration, secondsText} from './answers.js';
import {kept} from './kept.js';
import {findWorkspace, namedWorkspaces, workspaceName, workspaceTitle} from './wsnames.js';

// The score of a verb typed whole: over arithmetic (200) and apps.
export const EXACT = 205;
// Part of a verb scores as a system action does: matchScore times this.
const PARTIAL = 0.8;

// The bangs that are there without the config, name -> [title, address];
// %s is the search.
const BANGS = {
    'g': ['Google', 'https://www.google.com/search?q=%s'],
    'gi': ['Google Images', 'https://www.google.com/search?tbm=isch&q=%s'],
    'm': ['Google Maps', 'https://www.google.com/maps/search/%s'],
    'maps': ['Google Maps', 'https://www.google.com/maps/search/%s'],
    'tr': ['Google Translate', 'https://translate.google.com/?sl=auto&text=%s'],
    'ddg': ['DuckDuckGo', 'https://duckduckgo.com/?q=%s'],
    'gh': ['GitHub', 'https://github.com/search?q=%s&type=repositories'],
    'yt': ['YouTube', 'https://www.youtube.com/results?search_query=%s'],
    'w': ['Wikipedia', 'https://en.wikipedia.org/wiki/Special:Search?search=%s'],
    'wa': ['Wolfram Alpha', 'https://www.wolframalpha.com/input?i=%s'],
    'r': ['Reddit', 'https://www.reddit.com/search/?q=%s'],
    'a': ['Amazon', 'https://www.amazon.com/s?k=%s'],
    'so': ['Stack Overflow', 'https://stackoverflow.com/search?q=%s'],
    'hn': ['Hacker News', 'https://hn.algolia.com/?q=%s'],
    'x': ['X', 'https://x.com/search?q=%s'],
    'imdb': ['IMDb', 'https://www.imdb.com/find/?q=%s'],
    'mdn': ['MDN', 'https://developer.mozilla.org/search?q=%s'],
    'npm': ['npm', 'https://www.npmjs.com/search?q=%s'],
    'pypi': ['PyPI', 'https://pypi.org/search/?q=%s'],
    'crates': ['crates.io', 'https://crates.io/search?q=%s'],
    'aw': ['ArchWiki', 'https://wiki.archlinux.org/index.php?search=%s'],
    'aur': ['AUR', 'https://aur.archlinux.org/packages?K=%s'],
    'fh': ['Flathub', 'https://flathub.org/apps/search?q=%s'],
    'gnome': ['GNOME GitLab', 'https://gitlab.gnome.org/search?search=%s'],
};

// The shell's quick settings toggles, by the class of the toggle.
const TOGGLES = [
    {names: ['wifi', 'wi-fi', 'wireless'], type: 'NMWirelessToggle', title: 'Wi-Fi'},
    {names: ['bluetooth', 'bt'], type: 'BluetoothToggle', title: 'Bluetooth'},
    {names: ['dark mode', 'dark style', 'dark theme', 'dark'], type: 'DarkModeToggle', title: 'Dark Style'},
    {names: ['light mode', 'light style', 'light theme'], type: 'DarkModeToggle', title: 'Dark Style', inverted: true},
    {names: ['night light', 'night mode'], type: 'NightLightToggle', title: 'Night Light'},
    {names: ['airplane mode', 'airplane', 'flight mode'], type: 'RfkillToggle', title: 'Airplane Mode'},
];
const TOGGLE_RE = /^(?:(toggle|switch) |turn (on|off) |(enable|disable) )?(.+?)(?: (on|off))?$/;

// Verbs on the window that had the focus, with the tiling's own functions,
// which work on the focused window.
const WINDOW_VERBS = [
    {
        title: 'Close Window', words: 'close window', exact: /^close( (the )?window)?$/,
        icon: 'window-close-symbolic', run: (_t, win) => win.delete(global.get_current_time()),
    },
    {
        title: 'Minimize Window', words: 'minimize minimise hide window', exact: /^(minimi[sz]e|hide)( window)?$/,
        icon: 'window-minimize-symbolic', run: t => t.minimizeWindow(),
    },
    {
        title: 'Fullscreen', words: 'fullscreen full screen', exact: /^(toggle )?full ?screen$/,
        icon: 'view-fullscreen-symbolic', run: t => t.toggleFullscreen(),
    },
    {
        title: 'Full Width', words: 'full width maximize maximise', exact: /^(toggle )?(full width|maximi[sz]e)$/,
        icon: 'view-dual-symbolic', run: t => t.maximizeColumn(),
    },
    {
        title: 'Float or Tile', words: 'float tile floating', exact: /^(toggle )?(float|tile|floating)$/,
        icon: 'view-restore-symbolic', run: t => t.toggleFloat(),
    },
    {
        title: 'Center Window', words: 'center centre window', exact: /^cent(er|re)( window)?$/,
        icon: 'zoom-fit-best-symbolic', run: t => t.centerColumn(),
    },
    {
        title: 'Use as Drop-down Window', words: 'drop-down dropdown window', exact: /^(use as )?drop[- ]?down( window)?$/,
        icon: 'go-bottom-symbolic', run: t => t.dropdown?.set(),
    },
];

// Timers that run, kept across a lock: {id, end, label, text}. end is in
// µs of the monotonic clock.
const timerStore = kept('verbs', () => ({timers: []}));

function themed(name) {
    return new Gio.ThemedIcon({name});
}

function capital(text) {
    return text ? `${text[0].toUpperCase()}${text.slice(1)}` : text;
}

function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * The bangs: those above with the config's (launcher.bangs) over them.
 * A bang of the config is an address with %s, or {name, url}.
 */
export function bangs(config) {
    const all = new Map(Object.entries(BANGS));
    for (const [name, value] of Object.entries(config ?? {})) {
        const url = typeof value === 'string' ? value : value?.url;
        if (typeof url === 'string' && url.includes('%s'))
            all.set(name.toLowerCase(), [value?.name ?? name, url]);
    }
    return all;
}

/**
 * A query with a bang: {name, terms}, from "!gh shell" or "shell !gh".
 * name is what follows the "!", which can be part of a bang's name.
 */
export function bangQuery(raw) {
    const m = /^!(\S*)(?:\s+(.*))?$/.exec(raw) ?? /^(?<terms>.*\S)\s+!(?<name>\S+)$/.exec(raw);
    if (!m)
        return null;
    if (m.groups)
        return {name: m.groups.name.toLowerCase(), terms: m.groups.terms.trim()};
    return {name: m[1].toLowerCase(), terms: (m[2] ?? '').trim()};
}

export class Verbs {
    /**
     * launcher: for the window that had the focus (target), the monitor,
     * the tiling and opening addresses. match(query, text): the launcher's
     * matchScore. ext: the extension, for its screen tools.
     */
    constructor(launcher, tiling, match, ext) {
        this._ext = ext;
        this._launcher = launcher;
        this._tiling = tiling;
        this._match = match;
    }

    /** lock: the screen locks, and the timers go on. */
    destroy(lock = false) {
        if (!lock)
            stopTimers();
        this._launcher = this._tiling = this._ext = null;
    }

    /** The rows for the query: [{score, result}]. q is raw in lower case. */
    results(raw, q) {
        const out = [];
        const add = (score, result) => out.push({score, result});
        const t = q.replace(/\s+/g, ' ');
        // A name keeps its capitals.
        this._raw = raw.trim().replace(/\s+/g, ' ');
        for (const fn of [this._window, this._names, this._workspace, this._apps, this._toggles,
            this._volume, this._brightness, this._timer, this._screenshot, this._tools]) {
            try {
                fn.call(this, t, add);
            } catch (e) {
                console.warn(`kelpshell: launcher: ${e.message}`);
            }
        }
        return out;
    }

    /**
     * How well q fits a verb's words: PARTIAL of matchScore, from three
     * letters, and with the letters in a row (a score of 60): letters
     * apart would give a verb for most queries.
     */
    _partial(q, words) {
        if (q.length < 3)
            return 0;
        const score = Math.max(this._match(q, words), ...words.split(' ').map(w => this._match(q, w)));
        return score >= 60 ? score * PARTIAL : 0;
    }

    /** The window that had the focus before the launcher opened, if it is still there. */
    get _target() {
        const win = this._launcher.target;
        return win?.get_compositor_private() && win.get_window_type() === Meta.WindowType.NORMAL ? win : null;
    }

    /** fn on win, with the focus on it. */
    _onWindow(win, fn) {
        return () => {
            if (global.display.focus_window !== win)
                Main.activateWindow(win);
            fn(this._tiling, win);
        };
    }

    _window(q, add) {
        const win = this._target;
        if (!win)
            return;
        const app = Shell.WindowTracker.get_default().get_window_app(win);
        const subtitle = [win.get_title(), app?.get_name()].filter(Boolean).join('  ·  ');
        for (const verb of WINDOW_VERBS) {
            const score = verb.exact.test(q) ? EXACT : this._partial(q, verb.words);
            if (score <= 0)
                continue;
            add(score, {
                gicon: themed(verb.icon),
                title: verb.title,
                subtitle,
                kind: 'Window',
                hint: 'Enter to do it',
                activate: this._onWindow(win, verb.run),
            });
        }
    }

    /**
     * "name workspace Music", with no name to take it away; "music" or
     * "go to music", and "move to music" for the window.
     */
    _names(q, add) {
        const ws = global.workspace_manager.get_active_workspace();
        const now = workspaceName(ws);
        const m = /^(?:re)?name(?: this)?(?: workspace)(?: (?:to |as )?(.*))?$/i.exec(this._raw);
        if (m?.[1]) {
            add(EXACT, {
                gicon: themed('document-edit-symbolic'),
                title: `Name It “${m[1]}”`,
                subtitle: workspaceTitle(ws),
                kind: 'Workspace',
                hint: 'Enter to name this workspace',
                activate: () => this._tiling.nameWorkspace(ws, m[1]),
            });
            return;
        }
        const naming = m ? EXACT : this._partial(q, 'name rename workspace');
        if (naming > 0) {
            add(naming * (m ? 1 : 0.9), {
                gicon: themed('document-edit-symbolic'),
                title: now ? 'Rename Workspace…' : 'Name Workspace…',
                subtitle: workspaceTitle(ws),
                kind: 'Workspace',
                hint: 'Enter, then the name',
                fill: 'name workspace ',
            });
            if (now) {
                add(naming * 0.85, {
                    gicon: themed('edit-clear-symbolic'),
                    title: 'Remove Workspace Name',
                    subtitle: now,
                    kind: 'Workspace',
                    hint: 'Enter to take the name away',
                    activate: () => this._tiling.nameWorkspace(ws, ''),
                });
            }
        }
        const win = this._target;
        const move = /^(?:move|send|put)(?: (?:the )?window)?(?: to)? (.+)$/.exec(q);
        const to = move && win ? findWorkspace(move[1]) : null;
        if (to) {
            add(EXACT, {
                gicon: themed('go-jump-symbolic'),
                title: `Move to ${workspaceName(to)}`,
                subtitle: win.get_title() ?? '',
                kind: 'Window',
                hint: 'Enter to move the window',
                activate: () => this._tiling.moveToWorkspace(to.index(), win),
            });
        }
        const wanted = q.replace(/^(?:go to|switch to|workspace) /, '');
        for (const {ws: other, name} of namedWorkspaces()) {
            const exact = name.toLowerCase() === wanted;
            const score = exact ? EXACT : this._partial(wanted, name.toLowerCase());
            if (score <= 0 || other === ws)
                continue;
            add(score, {
                gicon: themed('view-paged-symbolic'),
                title: `Go to ${name}`,
                subtitle: `Workspace ${other.index() + 1}`,
                kind: 'Workspace',
                hint: 'Enter to go there',
                activate: () => this._tiling.gotoWorkspace(other.index()),
            });
        }
    }

    _workspace(q, add) {
        const wm = global.workspace_manager;
        const n = wm.get_n_workspaces();
        const win = this._target;
        let m = /^(?:move|send|put)(?: (?:the )?window)?(?: to)?(?: (?:workspace|ws|desktop))? ?(\d+)$/.exec(q);
        if (m && win) {
            const index = Number(m[1]) - 1;
            if (index >= 0 && index < n) {
                add(EXACT, {
                    gicon: themed('go-jump-symbolic'),
                    title: `Move to ${workspaceTitle(wm.get_workspace_by_index(index))}`,
                    subtitle: win.get_title() ?? '',
                    kind: 'Window',
                    hint: 'Enter to move the window',
                    activate: () => this._tiling.moveToWorkspace(index, win),
                });
            }
            return;
        }
        m = /^(?:go to |switch to )?(?:workspace|ws|desktop) ?(\d+)$/.exec(q);
        if (m) {
            const index = Number(m[1]) - 1;
            if (index >= 0 && index < n) {
                add(EXACT, {
                    gicon: themed('view-paged-symbolic'),
                    title: `Go to ${workspaceTitle(wm.get_workspace_by_index(index))}`,
                    subtitle: `${plural(wm.get_workspace_by_index(index).list_windows()
                        .filter(w => !w.is_skip_taskbar()).length, 'window')}`,
                    kind: 'Workspace',
                    hint: 'Enter to go there',
                    activate: () => this._tiling.gotoWorkspace(index),
                });
            }
            return;
        }
        const move = win ? this._partial(q, 'move to workspace send') : 0;
        if (move > 0) {
            add(move, {
                gicon: themed('go-jump-symbolic'),
                title: 'Move to Workspace…',
                subtitle: win.get_title() ?? '',
                kind: 'Window',
                hint: 'Enter, then the number of the workspace',
                fill: 'move to workspace ',
            });
        }
        const go = this._partial(q, 'workspace go to');
        if (go > 0) {
            add(go * 0.95, {
                gicon: themed('view-paged-symbolic'),
                title: 'Go to Workspace…',
                subtitle: `${plural(n, 'workspace')}, this is ${wm.get_active_workspace_index() + 1}`,
                kind: 'Workspace',
                hint: 'Enter, then the number of the workspace',
                fill: 'workspace ',
            });
        }
    }

    /** "quit firefox", "kill steam", "force quit code"; "quit" or "kill" alone lists the apps that run. */
    _apps(q, add) {
        const m = /^(quit|close|kill|force quit|force-quit)(?: (.*))?$/.exec(q);
        if (!m || (m[1] === 'close' && !m[2]))
            return;
        const force = !['quit', 'close'].includes(m[1]);
        const name = (m[2] ?? '').trim();
        if (m[1] === 'close' && /^(the )?window$/.test(name))
            return;
        const apps = Shell.AppSystem.get_default().get_running();
        for (const app of apps) {
            const score = name ? this._match(name, (app.get_name() ?? '').toLowerCase()) : 60;
            if (score < 40)
                continue;
            const windows = app.get_windows();
            add(name && score >= 100 ? EXACT : 150 + score / 10, {
                gicon: app.get_icon(),
                title: `${force ? 'Force Quit' : 'Quit'} ${app.get_name()}`,
                subtitle: windows.length > 0 ? plural(windows.length, 'window') : 'No windows',
                kind: 'App',
                hint: force ? 'Enter to end it now, unsaved work is lost' : 'Enter to quit',
                activate: () => {
                    if (!force) {
                        app.request_quit();
                    } else if (windows.length > 0) {
                        windows.forEach(w => w.kill());
                    } else {
                        const pids = app.get_pids().map(String);
                        if (pids.length > 0)
                            Util.spawn(['kill', '-KILL', ...pids]);
                    }
                },
            });
        }
    }

    /** The shell's toggle of a type, if it is shown. */
    _toggle(type) {
        const items = Main.panel.statusArea.quickSettings?.menu?._grid?.get_children() ?? [];
        return items.find(item => item.constructor.name === type && item.visible) ?? null;
    }

    _toggles(q, add) {
        const m = TOGGLE_RE.exec(q);
        const name = m?.[4];
        let on = null;
        if (m?.[2] ?? m?.[5])
            on = (m[2] ?? m[5]) === 'on';
        else if (m?.[3])
            on = m[3] === 'enable';
        for (const spec of TOGGLES) {
            const exact = spec.names.includes(name);
            const score = exact ? EXACT : Math.max(...spec.names.map(n => this._partial(q, n)));
            if (score <= 0)
                continue;
            const toggle = this._toggle(spec.type);
            if (!toggle)
                continue;
            let want = exact && on !== null ? on : !toggle.checked;
            // "light mode" is Dark Style off, "light mode off" on.
            if (exact && spec.inverted)
                want = on === false;
            const state = toggle.checked ? 'on' : 'off';
            const detail = toggle.subtitle && toggle.subtitle !== toggle.title ? `  ·  ${toggle.subtitle}` : '';
            add(score, {
                gicon: toggle.gicon ?? themed(toggle.iconName ?? 'emblem-system-symbolic'),
                title: `Turn ${spec.title} ${want ? 'On' : 'Off'}`,
                subtitle: want === toggle.checked ? `${spec.title} is ${state} already` : `${spec.title} is ${state}${detail}`,
                kind: 'Setting',
                hint: 'Enter to switch',
                activate: () => {
                    if (toggle.checked !== want)
                        toggle.emit('clicked', 1);
                },
            });
        }
    }

    /** The default output, when the mixer is ready. */
    _sink() {
        const control = Volume.getMixerControl();
        return control.get_state() === Gvc.MixerControlState.READY ? control.get_default_sink() : null;
    }

    /** Set the output volume to level, 0 to 1, and show it as the volume keys do. */
    setVolume(level, mute = null) {
        const sink = this._sink();
        if (!sink)
            return;
        if (level !== null) {
            sink.volume = Math.round(level * Volume.getMixerControl().get_vol_max_norm());
            sink.push_volume();
        }
        if (mute !== null)
            sink.change_is_muted(mute);
        else if (sink.is_muted && level > 0)
            sink.change_is_muted(false);
        const shown = mute ? 0 : level ?? sink.volume / Volume.getMixerControl().get_vol_max_norm();
        const step = shown === 0 ? 'muted' : ['low', 'medium', 'high'][Math.min(2, Math.floor(shown * 3))];
        try {
            Main.osdWindowManager.showAll(themed(`audio-volume-${step}-symbolic`), null, shown, 1);
        } catch {
        }
    }

    _volume(q, add) {
        const sink = this._sink();
        const max = Volume.getMixerControl().get_vol_max_norm();
        const now = sink ? Math.round(sink.volume / max * 100) : null;
        const subtitle = sink ? `${sink.description ?? 'Output'}  ·  now ${sink.is_muted ? 'muted' : `${now}%`}` : 'No sound output';
        const row = (title, level, mute = null) => ({
            gicon: themed(mute || level === 0 ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic'),
            title,
            subtitle,
            kind: 'Sound',
            hint: 'Enter to set',
            activate: () => this.setVolume(level, mute),
        });
        let m = /^(?:volume|vol|sound)(?: to)? (\d{1,3}) ?%?$/.exec(q);
        if (m) {
            const level = Math.min(100, Number(m[1]));
            add(EXACT, row(`Volume ${level}%`, level / 100));
            return;
        }
        m = /^(?:volume|vol|sound) (up|down)$/.exec(q);
        if (m && now !== null) {
            const level = Math.max(0, Math.min(100, now + (m[1] === 'up' ? 10 : -10)));
            add(EXACT, row(`Volume ${level}%`, level / 100));
            return;
        }
        if (q === 'mute' || q === 'unmute') {
            add(EXACT, row(q === 'mute' ? 'Mute' : 'Unmute', null, q === 'mute'));
            return;
        }
        const score = this._partial(q, 'volume sound mute');
        if (score > 0) {
            add(score, {
                ...row('Volume…', null),
                hint: 'Enter, then a level from 0 to 100',
                fill: 'volume ',
                activate: undefined,
            });
        }
    }

    /** The shell's brightness slider, if it is shown. */
    _brightnessItem() {
        const items = Main.panel.statusArea.quickSettings?.menu?._grid?.get_children() ?? [];
        return items.find(item => item.constructor.name === 'BrightnessItem' && item.visible) ?? null;
    }

    _brightness(q, add) {
        const item = this._brightnessItem();
        if (!item)
            return;
        const subtitle = `Now ${Math.round(item.slider.value * 100)}%`;
        const m = /^(?:brightness|bright|screen brightness|display brightness)(?: to)? (\d{1,3}) ?%?$/.exec(q);
        if (m) {
            const level = Math.max(1, Math.min(100, Number(m[1])));
            add(EXACT, {
                gicon: themed('display-brightness-symbolic'),
                title: `Brightness ${level}%`,
                subtitle,
                kind: 'Display',
                hint: 'Enter to set',
                activate: () => {
                    item.slider.value = level / 100;
                },
            });
            return;
        }
        const score = this._partial(q, 'brightness display screen');
        if (score > 0) {
            add(score, {
                gicon: themed('display-brightness-symbolic'),
                title: 'Brightness…',
                subtitle,
                kind: 'Display',
                hint: 'Enter, then a level from 0 to 100',
                fill: 'brightness ',
            });
        }
    }

    _timer(q, add) {
        const m = /^(?:timer|timers|countdown|remind me in)(?: (.*))?$/.exec(q);
        if (m?.[1]) {
            // The longest start that is a duration, and the rest a label.
            const words = m[1].split(' ');
            for (let n = words.length; n > 0; n--) {
                const parts = parseDuration(words.slice(0, n).join(' '));
                if (!parts)
                    continue;
                const seconds = durationSeconds(parts);
                if (seconds < 1 || seconds > 7 * 86400)
                    return;
                const label = capital(words.slice(n).join(' '));
                const end = GLib.DateTime.new_now_local().add_seconds(seconds);
                const at = end.format(seconds > 86400 ? '%a %H:%M' : '%H:%M');
                add(EXACT, {
                    gicon: themed('alarm-symbolic'),
                    title: `Timer for ${durationText(parts)}`,
                    subtitle: `${label ? `${label}  ·  ` : ''}a notification at ${at}`,
                    kind: 'Timer',
                    hint: 'Enter to start',
                    activate: () => startTimer(seconds, label, durationText(parts)),
                });
                return;
            }
            return;
        }
        if (m) {
            const now = GLib.get_monotonic_time();
            for (const timer of timerStore.timers) {
                add(EXACT - 1, {
                    gicon: themed('alarm-symbolic'),
                    title: `${secondsText((timer.end - now) / 1e6)} left`,
                    subtitle: timer.label || `Timer for ${timer.text}`,
                    kind: 'Timer',
                    hint: 'Enter to cancel the timer',
                    activate: () => stopTimers(timer),
                });
            }
        }
        const score = this._partial(q, 'timer countdown');
        if (score > 0) {
            add(m ? EXACT : score, {
                gicon: themed('alarm-symbolic'),
                title: 'Timer…',
                subtitle: timerStore.timers.length > 0 ? `${plural(timerStore.timers.length, 'timer')} running` : 'A notification when the time is up',
                kind: 'Timer',
                hint: 'Enter, then a time: 10m, 1h 30m, 90s tea',
                fill: 'timer ',
            });
        }
    }

    _screenshot(q, add) {
        const score = /^(take a )?screenshot$|^screen ?shot$|^record( the)? screen$/.test(q)
            ? EXACT : this._partial(q, 'screenshot record screen');
        if (score <= 0)
            return;
        add(score, {
            gicon: themed('screenshot-recorded-symbolic'),
            title: 'Screenshot or Recording',
            subtitle: 'System',
            kind: 'Action',
            hint: 'Enter to open the screenshot tool',
            activate: () => Screenshot.showScreenshotUI(),
        });
    }

    /** The text in an area and the colour of a pixel, see lib/screentools.js. */
    _tools(q, add) {
        const tools = this._ext.screenTools;
        for (const {exact, words, ...row} of [
            {
                exact: /^((copy|grab|read) text( (from|on)( the)? screen)?|ocr)$/,
                words: 'copy text screen ocr',
                gicon: themed('edit-copy-symbolic'),
                title: 'Copy Text from Screen',
                hint: 'Enter, then select an area',
                activate: () => tools.copyText(),
            },
            {
                exact: /^((pick|copy|get)( a)? colou?r|colou?r( picker)?)$/,
                words: 'pick colour color picker',
                gicon: themed('color-select-symbolic'),
                title: 'Pick a Colour',
                hint: 'Enter, then click a pixel to copy its colour',
                activate: () => tools.pickColour(),
            },
        ]) {
            const score = exact.test(q) ? EXACT : this._partial(q, words);
            if (score > 0)
                add(score, {...row, subtitle: 'Screen', kind: 'Action'});
        }
    }
}

/** Start a timer of seconds; label: what it is for, or ''. */
function startTimer(seconds, label, text) {
    const timer = {id: 0, end: GLib.get_monotonic_time() + seconds * 1e6, label, text};
    timer.id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.round(seconds * 1000), () => {
        timer.id = 0;
        timerStore.timers = timerStore.timers.filter(t => t !== timer);
        const title = label || 'Timer';
        Main.notify(title, `${capital(text)} ${/^1 [a-z]+$/.test(text) ? 'is' : 'are'} up`);
        try {
            global.display.get_sound_player().play_from_theme('alarm-clock-elapsed', title, null);
        } catch {
        }
        return GLib.SOURCE_REMOVE;
    });
    timerStore.timers = [...timerStore.timers, timer].sort((a, b) => a.end - b.end);
}

/** Stop one timer, or all of them. */
function stopTimers(which = null) {
    for (const timer of timerStore.timers) {
        if (which && timer !== which)
            continue;
        if (timer.id)
            GLib.source_remove(timer.id);
        timer.id = 0;
    }
    timerStore.timers = which ? timerStore.timers.filter(t => t !== which) : [];
}
