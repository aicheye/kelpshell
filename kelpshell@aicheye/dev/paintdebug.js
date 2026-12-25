// SPDX-License-Identifier: GPL-3.0-or-later

// dev/paint-debug.sh: Clutter's paint debug flags in the running shell,
// without a reload. Shell.Eval is off in a normal session, so the flags
// are read from a file in the runtime directory: its words are the names
// of Clutter.DrawDebugFlag (disable-clipped-redraws, paint-damage-region,
// ...), and an empty or missing file turns every flag off again.
//
// The word trace-text logs each frame in which a text of the shell's own
// actors (not the windows) changed and its old or new paint volume is not
// wholly inside the region that frame repaints. A word topic-NAME logs
// Mutter's debug topic NAME (Meta.DebugTopic), e.g. topic-backend, which
// has the age of each reused buffer.
//
// The word windows logs, once each time the file changes, the frame and
// buffer rectangles of every window, the surfaces in its actor and how
// lib/corners.js cuts it (mask or effect).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const FILE = 'kelpshell-paint-debug';

export class PaintDebug {
    /** tiling() gives the tiling of now, or nothing at a lock. */
    constructor(tiling) {
        this._tiling = tiling;
        this._set = 0;
        this._traceId = 0;
        this._topics = 0;
        this._last = new Map();   // Clutter.Text -> {text, box} at its last paint
        this._file = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_runtime_dir(), FILE]));
        try {
            this._monitor = this._file.monitor_file(Gio.FileMonitorFlags.NONE, null);
            this._monitor.connectObject('changed', (_m, _f, _o, event) => {
                if (event === Gio.FileMonitorEvent.CHANGES_DONE_HINT ||
                    event === Gio.FileMonitorEvent.CREATED ||
                    event === Gio.FileMonitorEvent.DELETED)
                    this._read();
            }, this);
        } catch (e) {
            console.warn(`kelpshell: paint debug: ${e.message}`);
        }
        this._read();
    }

    _read() {
        let words = [];
        try {
            const [, bytes] = this._file.load_contents(null);
            words = new TextDecoder().decode(bytes).trim().split(/\s+/).filter(w => w);
        } catch {
            // No file: no flags.
        }
        let flags = 0;
        this._trace(words.includes('trace-text'));
        if (words.includes('windows'))
            this._logWindows();
        let topics = 0;
        for (const word of words.filter(w => w.startsWith('topic-'))) {
            const topic = Meta.DebugTopic[word.slice(6).toUpperCase().replace(/-/g, '_')];
            if (topic === undefined)
                console.warn(`kelpshell: paint debug: no topic ${word}`);
            else
                topics |= topic;
        }
        this._setTopics(topics);
        for (const word of words.filter(w => w !== 'trace-text' && w !== 'windows' && !w.startsWith('topic-'))) {
            const flag = Clutter.DrawDebugFlag[word.toUpperCase().replace(/-/g, '_')];
            if (flag === undefined)
                console.warn(`kelpshell: paint debug: no flag ${word}`);
            else
                flags |= flag;
        }
        this._apply(flags);
    }

    _logWindows() {
        const rect = r => `${r.x},${r.y} ${r.width}x${r.height}`;
        const surfaces = actor => {
            const out = [];
            const walk = (a, depth) => {
                if (a.constructor.name.includes('Surface')) {
                    const effect = a.get_effect('kelp-corners') ? ' effect' : '';
                    out.push(`${'>'.repeat(depth)}${a.constructor.name} ${a.x},${a.y} ${a.width}x${a.height}${effect}`);
                }
                for (const c of a.get_children())
                    walk(c, depth + 1);
            };
            walk(actor, 0);
            return out.join('; ');
        };
        for (const actor of global.get_window_actors()) {
            const win = actor.meta_window;
            console.log(`kelpshell: window "${win.get_wm_class()}" "${win.get_title()}" ` +
                `type ${win.get_window_type()} client ${win.get_client_type()} ` +
                `frame ${rect(win.get_frame_rect())} buffer ${rect(win.get_buffer_rect())} ` +
                `actor ${actor.x},${actor.y} ${actor.width}x${actor.height} ` +
                `children ${actor.get_children().map(c => c.constructor.name).join(',')} | ${surfaces(actor)}` +
                ` | ${this._cutOf(win, actor)}`);
        }
    }

    /** How lib/corners.js cuts the window: its shape, its mask and the clip of its actor. */
    _cutOf(win, actor) {
        const masked = this._tiling()?.corners?._masked?.get(win);
        const clip = actor.has_clip ? `clip ${actor.get_clip().join(',')}` : 'no clip';
        const surface = masked?._surface;
        if (!masked)
            return `not masked, ${clip}`;
        return `shape ${masked._shapeKey} mask ${masked._maskKey} cut ${masked._cut} ` +
            `opacity ${surface?.opacity} ${clip}`;
    }

    _apply(flags) {
        if (flags === this._set)
            return;
        if (this._set)
            Clutter.remove_debug_flags(0, this._set, 0);
        if (flags)
            Clutter.add_debug_flags(0, flags, 0);
        this._set = flags;
        console.log(`kelpshell: paint debug flags ${flags}`);
        global.stage.queue_redraw();
    }

    _setTopics(topics) {
        if (topics === this._topics)
            return;
        for (const topic of Object.values(Meta.DebugTopic)) {
            // VERBOSE is -1, every topic: only the single ones are set.
            if (typeof topic !== 'number' || topic <= 0 || (topic & (topic - 1)) !== 0)
                continue;
            if ((this._topics & topic) && !(topics & topic))
                Meta.remove_verbose_topic(topic);
            if ((topics & topic) && !(this._topics & topic))
                Meta.add_verbose_topic(topic);
        }
        this._topics = topics;
        console.log(`kelpshell: paint debug topics ${topics}`);
    }

    _trace(on) {
        if (on === !!this._traceId)
            return;
        this._last.clear();
        if (!on) {
            global.stage.disconnect(this._traceId);
            this._traceId = 0;
            console.log('kelpshell: paint debug trace off');
            return;
        }
        // A Rectangle of the region is not read: GJS cannot take the struct
        // that mtk_region_get_rectangle() returns, and the shell aborts.
        const inside = (region, box) => region.contains_rectangle(new Mtk.Rectangle(
            {x: box[0], y: box[1], width: box[2], height: box[3]})) === Mtk.RegionOverlap.IN;
        const boxOf = actor => {
            const v = actor.get_transformed_paint_volume(global.stage);
            if (!v)
                return null;
            const o = v.get_origin();
            const x = Math.floor(o.x), y = Math.floor(o.y);
            return [x, y, Math.ceil(o.x + v.get_width()) - x, Math.ceil(o.y + v.get_height()) - y];
        };
        const texts = [];
        const walk = actor => {
            if (actor === global.window_group || !actor.mapped)
                return;
            if (actor instanceof Clutter.Text)
                texts.push(actor);
            for (const child of actor.get_children())
                walk(child);
        };
        this._traceId = global.stage.connect('paint-view', (_stage, _view, region) => {
            texts.length = 0;
            walk(Main.uiGroup);
            const seen = new Map();
            for (const text of texts) {
                const now = {text: text.text, box: boxOf(text)};
                seen.set(text, now);
                const was = this._last.get(text);
                if (!was || (was.text === now.text && `${was.box}` === `${now.box}`))
                    continue;
                if (!region) {
                    console.log(`kelpshell: paint trace "${now.text}" full redraw`);
                    continue;
                }
                const newIn = !now.box || inside(region, now.box);
                const oldIn = !was.box || inside(region, was.box);
                console.log(`kelpshell: paint trace "${was.text}" -> "${now.text}" ` +
                    `${was.box} -> ${now.box}, ${region.num_rectangles()} rects` +
                    `${newIn ? '' : ', NEW OUTSIDE'}${oldIn ? '' : ', OLD OUTSIDE'}`);
            }
            this._last = seen;
        });
        console.log('kelpshell: paint debug trace on');
    }

    destroy() {
        this._monitor?.disconnectObject(this);
        this._monitor?.cancel();
        this._monitor = null;
        this._trace(false);
        this._setTopics(0);
        this._apply(0);
    }
}
