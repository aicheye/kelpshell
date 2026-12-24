// SPDX-License-Identifier: GPL-3.0-or-later

// What GNOME 49 lacks of GNOME 50, see lib/compat.js.

// In a method given to a class `this` is the object it is called on.
/* eslint-disable no-invalid-this */

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';

import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as WorkspaceAnimation from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';

import {nativeObject} from './native.js';

/** The pointer moves over the actor: motion(controller, null, x, y), in its own px. */
const MotionController = GObject.registerClass({
    Signals: {
        'motion': {param_types: [GObject.Object, GObject.TYPE_DOUBLE, GObject.TYPE_DOUBLE]},
    },
}, class KelpMotionController extends Clutter.Action {
    vfunc_set_actor(actor) {
        this.actor?.disconnectObject(this);
        actor?.connectObject('motion-event', (_a, event) => {
            const [ok, x, y] = actor.transform_stage_point(...event.get_coords());
            if (ok)
                this.emit('motion', null, x, y);
            return Clutter.EVENT_PROPAGATE;
        }, this);
        super.vfunc_set_actor(actor);
    }
});

/** What lies behind the windows of a workspace while it slides: the wallpaper and desktop icons. */
const WorkspaceBackground = GObject.registerClass(
class KelpWorkspaceBackground extends Clutter.Actor {
    _init(_workspace, monitor) {
        super._init({width: monitor.width, height: monitor.height, clip_to_allocation: true});
        const container = new Meta.BackgroundGroup();
        this.add_child(container);
        const manager = new Background.BackgroundManager({
            container, monitorIndex: monitor.index, controlPosition: false,
        });
        this.connect('destroy', () => manager.destroy());
        for (const source of global.get_window_actors()) {
            const win = source.meta_window;
            if (win.get_window_type() !== Meta.WindowType.DESKTOP || win.get_monitor() !== monitor.index)
                continue;
            const clone = new Clutter.Clone({source, x: source.x - monitor.x, y: source.y - monitor.y});
            source.connectObject('destroy', () => clone.destroy(), clone);
            this.add_child(clone);
        }
    }
});

const AXES = 'xyzw';

/**
 * GJS cannot set a uniform of more than one number here: the binding of
 * cogl_pipeline_set_uniform_float() takes a number for the pointer. So a
 * vector is declared as one uniform for each of its numbers, and its name
 * put together from them. native/shapes.c does the same.
 */
function patchUniforms(wrap) {
    const sizes = new Map();   // the name of a vector -> its size
    wrap(Cogl.Snippet, 'new', original => (hook, declarations, code) =>
        original.call(Cogl.Snippet, hook, declarations?.replace(
            /^uniform vec([234]) (kelp_\w+);$/gm, (_all, size, name) => {
                const parts = [...AXES.slice(0, size)].map(axis => `${name}_${axis}`);
                sizes.set(name, Number(size));
                return `${parts.map(part => `uniform float ${part};`).join('\n')}\n` +
                    `#define ${name} vec${size}(${parts.join(', ')})`;
            }), code));
    const proto = Cogl.Pipeline.prototype;
    wrap(proto, 'get_uniform_location', original => function (name) {
        return sizes.has(name)
            ? [...AXES.slice(0, sizes.get(name))].map(axis => original.call(this, `${name}_${axis}`))
            : original.call(this, name);
    });
    wrap(proto, 'set_uniform_float', () => function (location, _size, _count, values) {
        [location].flat().forEach((at, i) => this.set_uniform_1f(at, values[i]));
    });
}

/** The cursor over an actor, which the actors of GNOME 50 have a property for. */
function patchCursors(fill) {
    // The values are the names in Meta.Cursor.
    const edges = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'].map(edge => `${edge}_RESIZE`);
    const names = ['DEFAULT', 'POINTER', 'CROSSHAIR', 'TEXT', ...edges];
    fill(Clutter, {CursorType: Object.fromEntries(names.map(name => [name, name]))});
    const states = new WeakMap();   // actor -> {type, over}
    const show = type => global.display.set_cursor(Meta.Cursor[type] ?? Meta.Cursor.DEFAULT);
    fill(Clutter.Actor.prototype, {
        set_cursor_type(type) {
            const known = states.get(this);
            if (known) {
                known.type = type;
                if (known.over)
                    show(type);
                return;
            }
            const state = {type, over: false};
            states.set(this, state);
            const leave = () => {
                if (state.over)
                    show('DEFAULT');
                state.over = false;
                return Clutter.EVENT_PROPAGATE;
            };
            this.connect('enter-event', () => {
                state.over = true;
                show(state.type);
                return Clutter.EVENT_PROPAGATE;
            });
            this.connect('leave-event', leave);
            this.connect('notify::mapped', () => this.mapped || leave());
            this.connect('destroy', leave);
        },
    });
}

const ANSWER_MS = 100;    // for a window to take a new size on its own
const PROMPT_MS = 1000;   // for one that does not take it at all

/**
 * A client draws when Mutter tells it that a frame was shown. From 50 on it
 * is told so after each new size as well, also with its window out of view.
 * Before, such a window kept its old size until it came into view. Mutter
 * takes a window for shown when a clone of it is, so one that does not
 * answer gets a clone that nobody sees until it has.
 */
function patchHiddenResize({wrap, onUndo}) {
    const waiting = new Map();   // window -> {width, height, clone, timer}
    const settle = win => {
        const wait = waiting.get(win);
        if (!wait)
            return;
        waiting.delete(win);
        GLib.source_remove(wait.timer);
        wait.clone?.destroy();
        win.disconnectObject(waiting);
    };
    const later = (win, ms, fn) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        fn(win);
        return GLib.SOURCE_REMOVE;
    });
    const prompt = win => {
        const wait = waiting.get(win);
        const source = win.get_compositor_private();
        wait.timer = later(win, PROMPT_MS, settle);
        if (!source)
            return;
        const {x, y} = Main.layoutManager.primaryMonitor ?? {x: 0, y: 0};
        wait.clone = new Clutter.Clone({source, x, y, width: 1, height: 1, opacity: 0});
        Main.layoutManager.uiGroup.insert_child_at_index(wait.clone, 0);
    };
    const answered = win => {
        const {width, height} = win.get_frame_rect();
        const wait = waiting.get(win);
        if (wait && width === wait.width && height === wait.height)
            settle(win);
    };
    wrap(Meta.Window.prototype, 'move_resize_frame', original => function (user, x, y, width, height) {
        original.call(this, user, x, y, width, height);
        const wait = waiting.get(this);
        if (wait) {
            // The time runs on: a size for each frame of an animation is not waited out.
            Object.assign(wait, {width, height});
            answered(this);
            return;
        }
        const now = this.get_frame_rect();
        if (now.width === width && now.height === height)
            return;
        waiting.set(this, {width, height, clone: null, timer: later(this, ANSWER_MS, prompt)});
        this.connectObject('size-changed', answered, 'unmanaging', settle, waiting);
    });
    onUndo(() => [...waiting.keys()].forEach(settle));
}

export function patch({fill, wrap, shell, whenLoaded, onUndo}) {
    patchUniforms(wrap);
    patchCursors(fill);
    patchHiddenResize({wrap, onUndo});
    fill(Clutter, {MotionController});

    // (rect, scale, color state, flags), with no colour state before 50.
    wrap(Clutter.Stage.prototype, 'paint_to_content', original => function (rect, scale, ...rest) {
        return original.call(this, rect, scale, rest.at(-1));
    });

    // The smallest size a window can have, read by native/configure.c.
    let sizes = null;
    fill(Meta.Window.prototype, {
        get_min_size() {
            sizes ??= nativeObject('KelpWindowSizes');
            const packed = sizes?.emit('min-size', this) ?? 0;
            return [packed > 0, Math.floor(packed / 65536), packed % 65536];
        },
    });

    // The wallpaper of a workspace that slides is made by a method of its
    // own in 50, which the core takes the place of.
    shell.WorkspaceBackground = WorkspaceBackground;
    const group = WorkspaceAnimation.WorkspaceGroup.prototype;
    fill(group, {
        _createBackground() {
            this._background = new WorkspaceBackground(this._workspace, this._monitor);
            this.insert_child_at_index(this._background, 0);
        },
    });
    wrap(group, '_init', original => function (workspace, monitor, movingWindow) {
        // With no workspace it makes no wallpaper, and the windows of every
        // workspace, which are not those of this one.
        this._createWindows = () => {};
        original.call(this, null, monitor, movingWindow);
        delete this._createWindows;
        this._workspace = workspace;
        if (workspace)
            this._createBackground();
        this._createWindows();
    });
    wrap(group, '_onDestroy', () => function () {
        this._removeWindows();
    });

    // The rows of the password prompt are in a box of their own in 50.
    whenLoaded('gdm/authPrompt.js', ({AuthPrompt}) => fill(AuthPrompt.prototype, {
        get _inputWell() {
            return this;
        },
    }));
}
