// SPDX-License-Identifier: GPL-3.0-or-later

// The downloads pile of the sidebar: the newest files of the downloads
// folder lying on each other, the newest on top. It has no card around it.
//
// It follows the downloads stack of the macOS Dock:
//
//   - Under the pointer the pile spreads out upwards: the five newest
//     files lie to the left and to the right in turn, each a little higher
//     than the one before and turned a few degrees, so that they lie
//     partly on each other. The newest is the lowest. The folder stands
//     upright over them, in the middle. The file under the pointer grows,
//     stands upright, and its name is shown next to the sidebar.
//   - A file can be dragged out of the spread pile and dropped on a
//     window, which gets it as a file (lib/dragout.js).
//   - A click on a file opens it. A right or middle click shows it in the
//     file manager.
//   - A click on the folder fans the ten newest files out of the pile, as
//     the Fan view of the stack: a column that rises from the pile next to
//     the sidebar and bends away from it as it goes up, the newest at the
//     bottom, each file with its name beside it. The last of the column
//     opens the folder and counts the files the fan leaves out. The files
//     are dragged and clicked like those of the pile, and chosen with the
//     arrow keys.
//
// With the sidebar collapsed the pile spreads too, into one column straight
// up: the cards are 52 px wide there, which is room for one file. The files
// are smaller (36 px, 46 px under the pointer) and less turned, and
// everything else is the same.
//
// The folder is XDG_DOWNLOAD_DIR, or sidebar.downloadsDir. It is watched,
// and a file that arrives grows in on top of the pile while the whole pile
// jumps once, as the stack in the Dock does: up 16 px (10 px collapsed) and
// down again, landing with small bounces. A spread pile does not jump,
// because the pointer is on one of its files. Files a browser is
// still writing (.part, .crdownload) and hidden files are left out. The
// newest file is the one whose status changed last: a browser renames a
// finished download, which sets that time, and some keep the modification
// time the server reported.
//
// The pile is shown with the cards. After a lock the sidebar is built again,
// and the new pile gets the files the one before it knew (DownloadsCard.state)
// and their decoded pictures, which lib/picture.js keeps: reading the folder
// and decoding the pictures takes 190 to 260 ms with 300 files (measured),
// and the pile would come up that long after the other cards. After a login
// there is nothing to take over, so the pile fades and grows in when the
// folder has been read, and each picture fades in when it is decoded. A pile
// whose last file is gone fades out the same way.
//
// A picture is shown as itself (lib/picture.js). Any other file shows its
// thumbnail from the thumbnail cache the file manager uses, or else the icon
// of its type. A file that has no thumbnail there gets one made, by the
// thumbnailer the system has for its type, as the file manager does it
// (DownloadsCard._thumbnail).
//
// The thumbnail is made here because the file manager makes one only when
// it shows the folder. Left to that, a PDF would show the icon of its type
// from the moment it is downloaded, and nothing changes in the downloads
// folder when the file manager writes the thumbnail, so the pile would not
// be drawn again then either.
//
// The spread pile is not a row or a grid. A row of four files and the
// folder leaves 35 px for each in the 164 px of the sidebar. In two upright
// columns of three with the folder at the top right, files of different
// shapes look uneven and the folder weighs on one side.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {makeFileDraggable} from './dragout.js';
import {picture} from './picture.js';
import {besidePlace} from './apart.js';
import {HOVER_MS, comeOut, goIn} from './motion.js';
import {easeSettled} from './settle.js';

const ATTRIBUTES = 'standard::name,standard::display-name,standard::is-hidden,' +
    'standard::content-type,standard::icon,standard::size,' +
    'time::changed,time::modified,thumbnail::path';
const PARTIAL = /\.(part|crdownload|download|partial|tmp|aria2)$/i;
const PICTURES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp',
    'image/svg+xml', 'image/avif'];
const MAX_PICTURE = 40 * 1024 * 1024;   // bytes: a larger picture shows the icon of its type

const KEPT = 10;            // files in the fan, which has the folder after them
const PILE = 5;             // files in the spread pile, always all of them
// The sizes of the pile, in px before scaling, with the sidebar expanded and
// collapsed.
//   icon:   a file as it is made, the size of the one under the pointer
//   rest:   a file lying in the pile
//   lying:  files that show in the pile. The others only show when it spreads
//   spread: a file of the spread pile
//   x:      a file of the spread pile lies this far left or right of the middle
//   rise:   each file of the spread pile lies this much higher than the one before
//   folder: the folder stands this far over the last file
//   shift:  every time the pile spreads, each file is moved by a random
//           distance of up to this many px across and up or down
//   turn:   the angles of the spread files are multiplied by this
//   hop:    the pile jumps this high when a file arrives
const EXPANDED = {
    icon: 68, rest: 48, lying: 5, spread: 60, x: 27, rise: 34, folder: 60,
    shift: [6, 4], turn: 1, hop: 16,
};
// One column: the cards are 52 px wide (sidebar.collapsedWidth).
const COLLAPSED = {
    icon: 46, rest: 30, lying: 3, spread: 36, x: 0, rise: 40, folder: 42,
    shift: [3, 3], turn: 0.6, hop: 10,
};
// Degrees each file of the spread pile is turned by, from the newest.
const SPREAD_ANGLES = [-7, 6, 4, -8, 5];
// Every time the pile spreads, each file is turned by up to this many
// degrees more or less than its angle above.
const SPREAD_TURN = 5;
const SPREAD_REACH = 10;    // px around the spread pile that the pointer can be in without closing it
const SPREAD_DELAY = 18;    // ms each file starts to rise after the one before
// The fan, in px before scaling.
const FAN_ICON = 52;        // a file
const FAN_STEP = 62;        // from the middle of a file to the middle of the next
const FAN_RADIUS = 1700;    // the column bends along a circle this large
const FAN_HOVER = 1.12;     // the chosen file grows to this
const FAN_FROM = 0.4;       // the size a file leaves the pile at and goes back in at
const FAN_OUT_MS = 260;     // a file on its way out
const FAN_IN_MS = 190;      // and back in
const FAN_OUT_STAGGER = 26; // ms each file leaves after the one before
const FAN_IN_STAGGER = 18;
const DRAG_ICON = 56;       // px, the picture that follows the pointer
const PILE_STEP = 8;        // px between two files of the pile
const PILE_PAD = 6;         // px over and under the pile
// Degrees each file of the pile is turned by, from the top one down.
const PILE_ANGLES = [0, -9, 7, -4, 11];
const FAN_MS = 220;
const ARRIVE_MS = 320;
const HOP_UP_MS = 170;
const HOP_DOWN_MS = 380;
const SHOW_MS = 200;        // the pile fades in or out
const SHOW_SCALE = 0.85;    // the size it grows from and shrinks to
// Clear texels around a picture, which is turned in the pile and the fan
// (lib/picture.js).
const PICTURE_MARGIN = 4;
const PICTURE_MS = 150;     // a picture that had to be decoded fades in
const TIP_MS = 100;
const TIP_GAP = 6;          // px between a file of the pile and its name
const RESCAN_MS = 400;      // after the folder last changed

function scaleFactor() {
    return St.ThemeContext.get_for_stage(global.stage).scale_factor;
}

/** What to show for a file: {file, info, time}. size in px before scaling. */
function iconOf(item, size, styleClass) {
    const typeIcon = () => new St.Icon({
        gicon: item.info.get_icon(),
        fallback_icon_name: 'text-x-generic',
        icon_size: size,
        style_class: styleClass,
    });
    const type = item.info.get_content_type() ?? '';
    const thumbnail = item.info.get_attribute_byte_string('thumbnail::path');
    let file = null;
    if (PICTURES.includes(type) && item.info.get_size() <= MAX_PICTURE)
        file = item.file;
    else if (thumbnail)
        file = Gio.File.new_for_path(thumbnail);
    if (!file)
        return typeIcon();
    const px = size * scaleFactor();
    // A shadow around the picture, once there is one. Where the windows
    // under the sidebar are not darkened (theme.shade lessens towards the
    // work area) a white page lies on the blur of a white window with
    // nothing between them. A line was drawn there before: turned, it had
    // no anti-aliasing and showed as a jagged dark edge.
    const frame = new St.Bin({
        x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
    });
    const framed = () => frame.add_style_class_name('kelp-file-thumb');
    const shown = picture({
        key: `${file.get_uri()} ${item.time} ${item.info.get_size()}`,
        file, width: px, height: px, hug: true, margin: PICTURE_MARGIN,
        fallback: actor => actor.add_child(typeIcon()),
        // Its place was empty until now, so it fades in with its line.
        loaded: () => {
            framed();
            frame.opacity = 0;
            easeSettled(frame, {
                opacity: 255,
                duration: PICTURE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        },
    });
    frame.child = shown;
    // A picture that was kept is shown at once, and `loaded` is not called.
    if (shown.content || shown.get_first_child()?.content)
        framed();
    return new St.Bin({width: px, height: px, child: frame});
}

/**
 * Make the thumbnail of a file and write it to the thumbnail cache. True
 * when it is there. mtime: when the file was modified, in seconds.
 */
async function makeThumbnail(factory, uri, type, mtime) {
    const call = (start, finish) => new Promise((resolve, reject) => {
        start((_factory, result) => {
            try {
                resolve(finish(result));
            } catch (e) {
                reject(e);
            }
        });
    });
    let pixbuf = null;
    try {
        pixbuf = await call(
            done => factory.generate_thumbnail_async(uri, type, null, done),
            result => factory.generate_thumbnail_finish(result));
    } catch {
        // No thumbnail of this file: an encrypted PDF, a broken video.
    }
    if (!pixbuf) {
        await call(
            done => factory.create_failed_thumbnail_async(uri, mtime, null, done),
            result => factory.create_failed_thumbnail_finish(result));
        return false;
    }
    await call(
        done => factory.save_thumbnail_async(pixbuf, uri, mtime, null, done),
        result => factory.save_thumbnail_finish(result));
    return true;
}

function folderIcon(size, styleClass) {
    return new St.Icon({
        gicon: new Gio.ThemedIcon({names: ['folder-download', 'folder']}),
        icon_size: size,
        style_class: styleClass,
    });
}

// The files of the pile, each a button in the middle of the widget. Where a
// file is drawn is its translation, rotation and scale, so the pile can
// spread out and close again without a new layout. The spread pile is drawn
// over what is above it.
const Pile = GObject.registerClass(
class KelpPile extends St.Widget {
    _init() {
        super._init({x_expand: true, reactive: true, track_hover: true});
        this._layout = EXPANDED;
        this._spread = false;
        this._buttons = [];   // the files, newest first, then the folder if it is there
        this._hovered = null;
        this._leaving = false;   // fading out with the files it had, see leave()
        // The files are in the middle of the pile's box.
        this.set_pivot_point(0.5, 0.5);
        // For each file of the spread pile, from the newest: {x, y, angle}
        // on top of its place and its angle. Drawn again at every spread.
        this._jitter = Array.from({length: PILE}, () => ({x: 0, y: 0, angle: 0}));
        // Files that spread, from the newest.
        this._count = PILE;
        // The room around the spread files. Without it the pointer leaves
        // the pile between two files, and the pile closes.
        this._reach = new Clutter.Actor({reactive: false});
        this.add_child(this._reach);
        // Called when the files of a pile that spreads are in their places.
        this.onLanded = null;
        this._landId = 0;
        this.connect('destroy', () => this._land(0));
    }

    get buttons() {
        return this._buttons;
    }

    /** The folder of the spread pile, or null. */
    get folder() {
        return this._folder ?? null;
    }

    get spread() {
        return this._spread;
    }

    /** The pile fades out, see leave(). Its files take no pointer then. */
    get leaving() {
        return this._leaving;
    }

    /**
     * The pile has just been shown under cards that are on the screen: it
     * fades and grows in, in place. Not when it is shown with them.
     */
    enter() {
        if (!this.get_parent()?.mapped || !St.Settings.get().enable_animations)
            return;
        this.opacity = 0;
        this.set_scale(SHOW_SCALE, SHOW_SCALE);
        // Once the first frame is drawn, see settle.js.
        easeSettled(this, {
            opacity: 255, scale_x: 1, scale_y: 1,
            duration: SHOW_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    /**
     * The last file is gone: the pile fades and shrinks in place with the
     * files it had, is hidden, and done() is called. False when the pile is
     * not on the screen: nothing is done then, and done() is not called.
     * setButtons() with new files in that time brings the pile back.
     */
    leave(done) {
        if (this._leaving)
            return true;
        if (!this.mapped || this._buttons.length === 0 ||
            !St.Settings.get().enable_animations)
            return false;
        this._leaving = true;
        this._land(0);
        for (const button of this._buttons)
            button.reactive = false;
        this.ease({
            opacity: 0, scale_x: SHOW_SCALE, scale_y: SHOW_SCALE,
            duration: SHOW_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                this._leaving = false;
                this.hide();
                this.opacity = 255;
                this.set_scale(1, 1);
                done();
            },
        });
        return true;
    }

    /**
     * The pile is spreading and its files are on the way to their places.
     * They pass under the pointer on that way, see Downloads._syncHover.
     */
    get flying() {
        return this._landId !== 0;
    }

    /** The files are in their places after ms. 0: they are there now. */
    _land(ms) {
        if (this._landId)
            GLib.source_remove(this._landId);
        this._landId = 0;
        if (ms <= 0)
            return;
        this._landId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._landId = 0;
            this.onLanded?.();
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Whether a stage point is on the pile, or on the room around the spread files. */
    holds(x, y) {
        const within = actor => {
            const [ax, ay] = actor.get_transformed_position();
            const box = actor.get_allocation_box();
            return x >= ax && x < ax + box.get_width() && y >= ay && y < ay + box.get_height();
        };
        return within(this) || (this._spread && within(this._reach));
    }

    /**
     * buttons: actors of layout.icon px, the files newest first and then,
     * with hasFolder, the folder, which is only shown in the spread pile.
     * layout: EXPANDED or COLLAPSED. arrived: those that are new.
     */
    setButtons(buttons, layout, hasFolder, arrived = []) {
        for (const button of this._buttons)
            button.destroy();
        this._buttons = buttons;
        this._layout = layout;
        this._folder = hasFolder ? buttons[buttons.length - 1] : null;
        this._hovered = null;
        for (const button of buttons)
            button.set_pivot_point(0.5, 0.5);
        if (this._leaving) {
            // Files have come while the pile faded out: it comes back from
            // where it is.
            this._leaving = false;
            this.ease({
                opacity: 255, scale_x: 1, scale_y: 1,
                duration: SHOW_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }
        this._restack();
        this._apply(false);
        for (const button of arrived) {
            // A file that does not show in the pile stays hidden.
            const scale = button.scale_x, opacity = button.opacity;
            button.set_scale(0.3 * scale, 0.3 * scale);
            button.opacity = 0;
            button.ease({
                scale_x: scale, scale_y: scale,
                duration: ARRIVE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_BACK,
            });
            // Not with EASE_OUT_BACK: that goes past 255, which the opacity
            // takes as a small number, and the file is gone for 150 ms in
            // the middle of growing in (measured).
            button.ease({
                opacity,
                duration: ARRIVE_MS / 2,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }
        this.queue_relayout();
    }

    /** The newest is drawn last, on top. */
    _restack() {
        for (const button of [...this._buttons].reverse()) {
            if (button.get_parent() !== this)
                this.add_child(button);
            this.set_child_above_sibling(button, null);
        }
    }

    setSpread(spread) {
        if (spread === this._spread)
            return;
        this._spread = spread;
        this._reach.reactive = spread;
        if (spread) {
            const within = limit => (Math.random() * 2 - 1) * limit;
            const [across, up] = this._layout.shift;
            this._jitter = this._jitter.map(() => ({
                x: within(across), y: within(up), angle: within(SPREAD_TURN),
            }));
            // The pile is in its place under the pointer.
            this.remove_transition('translation-y');
            this.translation_y = 0;
        }
        // Out of the pile the newest first; back in the highest first, so
        // that each lands on the ones under it.
        this._apply(true, spread ? 1 : -1);
        // The last file starts after the others and takes FAN_MS.
        const flight = spread && St.Settings.get().enable_animations
            ? FAN_MS + SPREAD_DELAY * Math.max(0, this._buttons.length - 1) : 0;
        this._land(flight);
        if (spread && flight === 0)
            this.onLanded?.();
    }

    /**
     * Jump once: a file has arrived. Up, then down with the bounces of
     * EASE_OUT_BOUNCE, which starts like a fall.
     */
    hop() {
        this.remove_transition('translation-y');
        this.translation_y = 0;
        this.ease({
            translation_y: -Math.round(this._layout.hop * scaleFactor()),
            duration: HOP_UP_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => this.ease({
                translation_y: 0,
                duration: HOP_DOWN_MS,
                mode: Clutter.AnimationMode.EASE_OUT_BOUNCE,
            }),
        });
    }

    /** The file under the pointer, or null: it is drawn larger, over the others. */
    setHovered(button) {
        if (button === this._hovered)
            return;
        this._hovered = button;
        this._restack();
        if (button)
            this.set_child_above_sibling(button, null);
        this._apply(true);
    }

    /**
     * px of room the spread pile takes over the pile's own box: up to the
     * top of the folder, which is the highest and has its full size under
     * the pointer. 0 without a folder, when the pile does not spread.
     */
    spreadRoom(count = this._count) {
        if (!this._folder)
            return 0;
        const s = scaleFactor();
        const own = (this._layout.rest + 2 * PILE_PAD) * s;
        return Math.ceil((this._rise(count) + this._layout.icon / 2) * s - own / 2);
    }

    /** Files that show in the spread pile. */
    spreadFiles() {
        return this._files();
    }

    /** Files that show in the pile at rest. */
    get lying() {
        const total = this._folder ? this._buttons.length - 1 : this._buttons.length;
        return Math.min(total, this._layout.lying);
    }

    /** Files of the spread pile, without the folder. */
    _files(count = this._count) {
        const files = this._folder ? this._buttons.length - 1 : this._buttons.length;
        return Math.min(files, count);
    }

    /** How far the top of the spread pile is over the pile, in px before scaling. */
    _rise(count = this._count) {
        const files = this._files(count);
        return Math.max(0, files - 1) * this._layout.rise + (this._folder ? this._layout.folder : 0);
    }

    /** Where the file `button`, the i-th from the newest, comes to rest. */
    _target(button, i) {
        const s = scaleFactor();
        const l = this._layout;
        const folder = button === this._folder;
        const files = this._files();
        if (this._spread && (folder || i < files)) {
            const hovered = button === this._hovered;
            const scale = hovered ? 1 : l.spread / l.icon;
            const side = k => k % 2 ? 1 : -1;
            let x, y, angle;
            if (folder) {
                // A little to the side the last file is not on. In one
                // column it is in the middle.
                x = files > 1 && l.x > 0 ? -8 * side(files - 1) : 0;
                y = this._rise();
                angle = 0;
            } else {
                // One file alone is in the middle, under the folder.
                const jitter = this._jitter[i % this._jitter.length];
                x = (files > 1 ? side(i) * l.x : 0) + jitter.x;
                y = i * l.rise + jitter.y;
                angle = hovered ? 0
                    : (SPREAD_ANGLES[i % SPREAD_ANGLES.length] + jitter.angle) * l.turn;
            }
            return {
                translation_x: Math.round(x * s),
                translation_y: -Math.round(y * s),
                rotation_angle_z: angle,
                scale_x: scale, scale_y: scale,
                opacity: 255,
            };
        }
        // The folder is part of the spread pile only. The files past the
        // ones that show in the pile lie under the last of those, covered
        // by it, so that they come out of the pile when it spreads and go
        // back under it, in place of fading in and out.
        const total = this._folder ? this._buttons.length - 1 : this._buttons.length;
        const lying = Math.min(total, l.lying);
        const at = Math.min(i, lying - 1);
        return {
            translation_x: folder ? 0 : Math.round((at - (lying - 1) / 2) * PILE_STEP * s),
            translation_y: 0,
            rotation_angle_z: folder ? 0 : PILE_ANGLES[at % PILE_ANGLES.length],
            scale_x: l.rest / l.icon, scale_y: l.rest / l.icon,
            opacity: folder ? 0 : 255,
        };
    }

    /**
     * order: 1, each file starts after the newer one; -1, after the older
     * one; 0, all at once.
     */
    _apply(animate, order = 0) {
        animate &&= St.Settings.get().enable_animations;
        const last = this._buttons.length - 1;
        const step = i => {
            if (order > 0)
                return i;
            return order < 0 ? last - i : 0;
        };
        this._buttons.forEach((button, i) => {
            const to = this._target(button, i);
            const covered = !this._spread && button !== this._folder && i >= this._layout.lying;
            button.reactive = to.opacity > 0 && !covered && !this._leaving;
            for (const name of ['translation-x', 'translation-y', 'rotation-angle-z',
                'scale-x', 'scale-y', 'opacity'])
                button.remove_transition(name);
            if (animate) {
                button.ease({
                    ...to,
                    delay: step(i) * SPREAD_DELAY,
                    duration: FAN_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            } else {
                button.set(to);
            }
        });
    }

    /**
     * Where the file `button` is drawn on the stage, or with rest, where
     * it comes to rest: {x, y} of its middle, size, angle and opacity.
     */
    face(button, rest = false) {
        const [px, py] = this.get_transformed_position();
        const box = this.get_allocation_box();
        const t = rest ? this._target(button, this._buttons.indexOf(button)) : button;
        return {
            x: px + box.get_width() / 2 + t.translation_x,
            y: py + box.get_height() / 2 + t.translation_y,
            size: this._layout.icon * scaleFactor() * t.scale_x,
            angle: t.rotation_angle_z,
            opacity: t.opacity,
        };
    }

    /**
     * Where a file is on the stage once it has come to rest:
     * {x, y, width, height}. Its own box is on the way there while the
     * pile spreads and while the file grows.
     */
    restBox(button) {
        const to = this._target(button, this._buttons.indexOf(button));
        const [x, y] = this.get_transformed_position();
        // Not this.width: that is the natural width while a layout is
        // waited for, and putting a file over the others asks for one.
        const box = this.get_allocation_box();
        const size = this._layout.icon * scaleFactor() * to.scale_x;
        return {
            x: x + box.get_width() / 2 + to.translation_x - size / 2,
            y: y + box.get_height() / 2 + to.translation_y - size / 2,
            width: size, height: size,
        };
    }

    // The pile has no padding or border of its own, so its theme node is
    // not asked: St warns when that is done before the widget is on the
    // stage.
    vfunc_get_preferred_width() {
        const size = this._layout.rest * scaleFactor();
        return [size, size];
    }

    vfunc_get_preferred_height() {
        const size = Math.round((this._layout.rest + 2 * PILE_PAD) * scaleFactor());
        return [size, size];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const s = scaleFactor();
        const size = this._layout.icon * s;
        const x = Math.round((box.get_width() - size) / 2);
        const y = Math.round((box.get_height() - size) / 2);
        for (const button of this._buttons)
            button.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + size, y2: y + size}));
        // From the folder down to the pile, which is reactive itself.
        const reach = SPREAD_REACH * s;
        const top = y - Math.round(this._rise() * s) - reach;
        const half = Math.round((this._layout.x + this._layout.shift[0]) * s);
        this._reach.allocate(new Clutter.ActorBox({
            x1: x - half - reach, y1: Math.min(top, 0), x2: x + size + half + reach, y2: 0,
        }));
    }
});

/** The name of the file under the pointer. */
class Tip {
    constructor(sidebar) {
        this._sidebar = sidebar;
        this.actor = new St.Label({style_class: 'kelp-tip', visible: false, opacity: 0});
        this.actor.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
        // In the group of the shell's own actors, but not tracked as
        // chrome: the name takes no clicks from the window under it.
        Main.uiGroup.add_child(this.actor);
    }

    /**
     * box: the file on the stage, {x, y, width, height}. The name is to its
     * right, TIP_GAP from it, level with its middle. It is not moved up or
     * down to cover less of the file beside it: it has to stay level with
     * its own file.
     */
    show(text, box) {
        const monitor = this._sidebar.monitor;
        if (!monitor)
            return;
        const s = scaleFactor();
        this.actor.text = text;
        this.actor.set_width(-1);
        // Shown before it is measured. A label that has never been shown
        // has no style yet and is measured in the font of the shell: the
        // first name after a login is then 135 x 33 px where it is
        // 110 x 25 (measured), and would be placed for a size it does not
        // have. It is see-through until the fade below.
        this.actor.show();
        const [, width] = this.actor.get_preferred_width(-1);
        const [, height] = this.actor.get_preferred_height(-1);
        let x = box.x + box.width + TIP_GAP * s;
        x = Math.max(monitor.x + 6 * s, Math.min(x, monitor.x + monitor.width - width - 6 * s));
        let y = box.y + box.height / 2 - height / 2;
        y = Math.max(monitor.y + 6 * s, y);
        this.actor.set_position(Math.round(x), Math.round(y));
        this.actor.remove_all_transitions();
        this.actor.ease({opacity: 255, duration: TIP_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    hide() {
        if (!this.actor.visible)
            return;
        this.actor.remove_all_transitions();
        this.actor.ease({
            opacity: 0,
            duration: TIP_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => this.actor.hide(),
        });
    }

    destroy() {
        this.actor.destroy();
    }
}

/**
 * The newest files fanned out of the pile, as the Fan view of the downloads
 * stack in the macOS Dock.
 *
 * The files stand in a column next to the sidebar. The newest is level with
 * the pile, and each one after it is FAN_STEP higher and a little further
 * right, along a circle of FAN_RADIUS, so the column bends away from the
 * sidebar as it rises. The last of the column is the folder. A file is not
 * turned, and its name is on its right, level with its middle, as the names
 * of the Dock's fan are beside their files. A name never moves to keep clear
 * of another: the column is FAN_STEP apart, which is more than a name is
 * high.
 *
 * On opening the files leave the pile one after the other, the newest
 * first: each flies from the middle of the pile to its place and grows
 * there with a small overshoot, and its name comes out beside it as the
 * floating cards come out of the sidebar (lib/motion.js) once it is there.
 * On closing they fly back into the pile, the last one first.
 *
 * As many files are shown as fit between the pile and the top of the
 * monitor, up to KEPT.
 */
class Fan {
    constructor(card) {
        this._card = card;
        this._sidebar = card._sidebar;
        this._selected = -1;
        this._items = [];       // {actor, icon, name, run}, from the pile up
        this._origin = null;    // the middle of the pile on the stage, {x, y}
        this._serial = 0;       // the opening or closing that runs now
        this.isOpen = false;

        // A press outside the files closes the fan, as one outside a popup
        // of lib/launcher.js: the focus goes to what was pressed, and the
        // event is not stopped.
        // A Clutter.Actor and not an St.Widget: an St.Widget takes
        // :insensitive when it stops being reactive and :focus with the key
        // focus, and either change computes the styles of every actor in
        // it again (9 and 8 ms for Control Center).
        this._overlay = new Clutter.Actor({reactive: true, visible: false});
        this._overlay.connect('button-press-event', (_a, event) => {
            const target = global.stage.get_event_actor(event);
            if (!this._items.some(item => item.actor.contains(target))) {
                const [x, y] = event.get_coords();
                // Closed, the fan takes no events, so the focus goes to
                // what is under it.
                this.close();
                this._sidebar.tiling.focusAt(x, y);
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._overlay.connect('key-press-event', (_a, event) => this._onKey(event));
        Main.layoutManager.addTopChrome(this._overlay);
    }

    destroy() {
        this.close(false);
        Main.layoutManager.removeChrome(this._overlay);
        this._overlay.destroy();
        this._overlay = null;
        this._items = [];
    }

    toggle() {
        if (this.isOpen)
            this.close();
        else
            this.open();
    }

    open() {
        const monitor = this._sidebar.monitor;
        if (this.isOpen || !monitor)
            return;
        // The middle of the pile, taken before the grab, which closes the
        // spread pile.
        this._origin = this._card.origin();
        // Where the files of the pile are drawn now: the files of the fan
        // start there, so the pile's own files go into the column.
        this._faces = this._card.pileFaces();
        this.isOpen = true;
        const grab = Main.pushModal(this._overlay, {actionMode: Shell.ActionMode.POPUP});
        if (!grab) {
            this.isOpen = false;
            this._card.released();
            return;
        }
        this._grab = grab;
        this._card.grabbed();

        this._overlay.set_position(monitor.x, monitor.y);
        this._overlay.set_size(monitor.width, monitor.height);
        this._overlay.reactive = true;
        this._overlay.show();
        this.rebuild(true);
        this._overlay.grab_key_focus();
    }

    close(animate = true) {
        if (!this.isOpen)
            return;
        this.isOpen = false;
        const serial = ++this._serial;
        Main.popModal(this._grab);
        this._grab = null;
        // The pointer is over what is under the fan again at once, and not
        // only when the files are back in the pile.
        this._overlay.reactive = false;
        this._card.released();
        const items = this._items;
        const hidden = () => {
            if (serial !== this._serial)
                return;
            this._overlay.hide();
            this._card.setPileShown(true);
        };
        if (!animate || !St.Settings.get().enable_animations || items.length === 0) {
            for (const item of items)
                item.actor.remove_all_transitions();
            hidden();
            return;
        }
        // Each file goes back to its place in the pile, as it lies there,
        // and the pile is drawn again once the newest is in it.
        const faces = this._card.pileFaces(true);
        const last = items.length - 1;
        items.forEach((item, i) => {
            const {actor, icon, name} = item;
            actor.reactive = false;
            actor.remove_all_transitions();
            icon.remove_all_transitions();
            goIn(name);
            const face = this._faceOf(faces, i, last);
            const delay = (last - i) * FAN_IN_STAGGER;
            const mode = Clutter.AnimationMode.EASE_IN_OUT_CUBIC;
            actor.ease({
                translation_x: Math.round(face.x - item.midX),
                translation_y: Math.round(face.y - item.midY),
                delay, duration: FAN_IN_MS, mode,
                // The newest goes in last.
                onComplete: i === 0 ? hidden : undefined,
            });
            const scale = face.size / item.size;
            icon.ease({
                scale_x: scale, scale_y: scale, rotation_angle_z: face.angle,
                delay, duration: FAN_IN_MS, mode,
            });
            if (face.opacity < 255) {
                actor.ease({
                    opacity: face.opacity,
                    delay: delay + FAN_IN_MS / 2, duration: FAN_IN_MS / 2,
                    mode: Clutter.AnimationMode.EASE_IN_QUAD,
                });
            }
        });
        // The chosen name goes in drawn as the others.
        this._select(-1);
    }

    /**
     * Fill the fan from the card's files and place them. fanOut: they come
     * out of the pile; otherwise they are in their places at once, as when
     * a file arrives while the fan is open.
     */
    rebuild(fanOut = false) {
        if (!this.isOpen)
            return;
        ++this._serial;
        for (const item of this._items)
            item.actor.destroy();
        this._items = [];
        this._selected = -1;

        const monitor = this._sidebar.monitor;
        const s = scaleFactor();
        const size = FAN_ICON * s, step = FAN_STEP * s, radius = FAN_RADIUS * s;
        const origin = this._origin;
        const margin = this._sidebar.config.values.sidebar.margin * s;
        // As many as fit over the pile, the folder always among them.
        const room = origin.y + size / 2 - (monitor.y + margin);
        const fit = Math.max(1, Math.floor((room - size) / step) + 1);
        const files = this._card.items.slice(0, Math.min(KEPT, fit - 1));
        const count = files.length + 1;
        const bend = h => radius - Math.sqrt(radius * radius - h * h);
        // The column's box, its bottom level with the pile, placed next to
        // the sidebar as the floating cards are.
        const height = (count - 1) * step + size;
        const width = size + bend((count - 1) * step);
        const {x, y} = besidePlace(this._sidebar, width, height,
            {y: origin.y + size / 2 - height, height});

        for (const item of files) {
            this._add(iconOf(item, FAN_ICON, 'kelp-pile-icon'), item.info.get_display_name(),
                reveal => reveal ? this._card.reveal(item.file) : this._card.open(item.file),
                item);
        }
        const dir = this._card.dir;
        const folder = dir.get_basename() ?? 'Downloads';
        const more = this._card.total - files.length;
        this._add(folderIcon(FAN_ICON, 'kelp-pile-icon'),
            more > 0 ? `${more} more in ${folder}` : `Open ${folder}`,
            () => this._card.open(dir));

        // The newest is drawn over the others, as in the pile.
        for (const item of [...this._items].reverse())
            this._overlay.add_child(item.actor);

        const animate = fanOut && St.Settings.get().enable_animations;
        this._items.forEach((item, i) => {
            const {actor, icon, name} = item;
            const left = x + bend(i * step);
            const top = y + height - size - i * step;
            actor.set_position(Math.round(left - monitor.x), Math.round(top - monitor.y));
            // The middle of the file's icon in the column, on the stage.
            item.midX = left + size / 2;
            item.midY = top + size / 2;
            item.size = size;
            if (!animate) {
                actor.reactive = true;
                return;
            }
            // It starts where its file of the pile is drawn, at its size
            // and angle, and the pile is hidden: the file comes out of it.
            const face = this._faceOf(this._faces, i, this._items.length - 1);
            actor.reactive = false;
            actor.set_translation(Math.round(face.x - item.midX), Math.round(face.y - item.midY), 0);
            actor.opacity = face.opacity;
            icon.set_scale(face.size / size, face.size / size);
            icon.rotation_angle_z = face.angle;
            name.opacity = 0;
            const delay = i * FAN_OUT_STAGGER;
            // The file takes the pointer once it is in its place: on its
            // way it passes under a pointer that is still on the pile.
            const landed = () => {
                actor.reactive = true;
                comeOut(name);
                actor.sync_hover();
            };
            easeSettled(actor, {
                translation_x: 0, translation_y: 0,
                delay, duration: FAN_OUT_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: landed,
            });
            easeSettled(actor, {
                opacity: 255,
                delay, duration: FAN_OUT_MS / 2,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            // The overshoot of EASE_OUT_BACK is a spring at the end. Not on
            // the way there: that is up to 600 px, 10 % past it is too far.
            easeSettled(icon, {
                scale_x: 1, scale_y: 1,
                delay, duration: FAN_OUT_MS,
                mode: Clutter.AnimationMode.EASE_OUT_BACK,
            });
            easeSettled(icon, {
                rotation_angle_z: 0,
                delay, duration: FAN_OUT_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        });
        if (animate)
            this._card.setPileShown(false);
    }

    /**
     * The face in the pile (Card.pileFaces()) of the i-th item of the fan,
     * whose last is the folder. Files the pile shows no face for come out
     * of its last file seen and go back into it, see-through there, so
     * that they fade in on the way out and out on the way back. With no
     * faces, the middle of the pile.
     */
    _faceOf(faces, i, last) {
        const files = faces?.files ?? [];
        let face;
        if (i === last)
            face = faces?.folder ?? files[0];
        else if (i < files.length)
            face = files[i];
        else if (files.length > 0)
            face = {...files[files.length - 1], opacity: 0};
        return face ?? {...this._origin, size: FAN_ICON * scaleFactor() * FAN_FROM, angle: 0, opacity: 0};
    }

    /** One file of the fan, or the folder: icon, then its name. */
    _add(icon, text, run, item = null) {
        icon.set_pivot_point(0.5, 0.5);
        const name = new St.Label({
            text, style_class: 'kelp-fan-name', y_align: Clutter.ActorAlign.CENTER,
        });
        name.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
        const row = new St.BoxLayout({style_class: 'kelp-fan-row'});
        row.add_child(icon);
        row.add_child(name);
        const actor = new St.Button({
            style_class: 'kelp-fan-file',
            child: row,
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.MIDDLE | St.ButtonMask.SECONDARY,
        });
        const index = this._items.length;
        actor.connect('clicked', (_b, button) => {
            this.close();
            run(button !== 1);
        });
        actor.connect('notify::hover', () => {
            if (actor.hover)
                this._select(index);
            else if (this._selected === index)
                this._select(-1);
        });
        if (item) {
            // The fan covers the monitor and would be what the file is
            // dragged over, so it closes when a drag starts. The picture
            // starts over the file's icon, which has its size.
            makeFileDraggable(actor, {
                file: item.file,
                source: icon,
                picture: () => iconOf(item, DRAG_ICON, 'kelp-pile-icon'),
                begin: () => this.close(false),
            });
        }
        this._items.push({actor, icon, name, run});
    }

    /** The chosen file grows and its name is drawn as chosen. -1: none. */
    _select(index) {
        this._selected = index;
        this._items.forEach((item, i) => {
            const chosen = i === index;
            if (chosen)
                item.name.add_style_pseudo_class('selected');
            else
                item.name.remove_style_pseudo_class('selected');
            // Not while it grows in: its own ease brings it to 1.
            if (!item.actor.reactive)
                return;
            const scale = chosen ? FAN_HOVER : 1;
            item.icon.ease({
                scale_x: scale, scale_y: scale,
                duration: HOVER_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        });
    }

    /** Up goes away from the pile, down back towards it. */
    _onKey(event) {
        const at = this._selected;
        const last = this._items.length - 1;
        switch (event.get_key_symbol()) {
        case Clutter.KEY_Escape:
            this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Up:
        case Clutter.KEY_Right:
        case Clutter.KEY_Tab:
            this._select(Math.min(last, at + 1));
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down:
        case Clutter.KEY_Left:
        case Clutter.KEY_ISO_Left_Tab:
            this._select(Math.max(0, at - 1));
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Home:
            this._select(0);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_End:
            this._select(last);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
        case Clutter.KEY_Menu: {
            // The menu key shows the file in the file manager, as a right
            // click does.
            const item = this._items[at];
            if (item) {
                this.close();
                item.run(event.get_key_symbol() === Clutter.KEY_Menu);
            }
            return Clutter.EVENT_STOP;
        }
        default:
            return Clutter.EVENT_PROPAGATE;
        }
    }
}

export class DownloadsCard {
    /** kept: the state of the card before a lock, or null. */
    constructor(sidebar, kept = null) {
        this._sidebar = sidebar;
        this._kept = kept;      // until the first _watch()
        this._collapsed = false;
        this._enabled = false;
        this._watched = undefined;   // the path that is watched, null for none
        this._serial = 0;
        this._scanId = 0;
        this._dragging = false;
        this._known = null;     // URIs seen by the last scan, null before the first
        this._tried = new Set();    // "uri mtime" of the files a thumbnail was asked for
        this._making = Promise.resolve();   // ends when the last of them is made
        this.items = [];        // {file, info, time}, newest first
        this.total = 0;         // files in the folder
        this.dir = null;

        this._pile = new Pile();
        this._pile.add_style_class_name('kelp-downloads');
        this._pile.visible = false;
        this._pile.connect('notify::hover', () => this._syncSpread());
        this._pile.onLanded = () => this._syncLanded();
        this.actor = this._pile;
        this._tip = new Tip(sidebar);
        this._fan = new Fan(this);
        this.sync();
    }

    /**
     * What the constructor takes after a lock, so that the pile is shown
     * with the cards and not when the folder has been read again.
     */
    get state() {
        return {path: this._watched, items: this.items, total: this.total, known: this._known};
    }

    destroy() {
        // Thumbnails, drags and D-Bus calls can still end after this.
        this._destroyed = true;
        this._unwatch();
        this._fan.destroy();
        this._tip.destroy();
    }

    setCollapsed(collapsed) {
        this._collapsed = collapsed;
        this._show([]);
    }

    /** After a change of configuration. */
    sync() {
        this._enabled = this._sidebar.config.values.sidebar.downloads !== false;
        const path = this._enabled ? this._path() : null;
        if (path !== this._watched)
            this._watch(path);
        this._syncVisible();
    }

    _path() {
        const set = this._sidebar.config.values.sidebar.downloadsDir;
        if (typeof set === 'string' && set.trim()) {
            const path = set.trim();
            return path === '~' || path.startsWith('~/')
                ? GLib.get_home_dir() + path.slice(1) : path;
        }
        const path = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD);
        // Without a downloads folder the entry names the home folder.
        return path && path !== GLib.get_home_dir() ? path : null;
    }

    _watch(path) {
        this._unwatch();
        this._watched = path;
        this.dir = path ? Gio.File.new_for_path(path) : null;
        this._known = null;
        this._tried.clear();
        this.items = [];
        this.total = 0;
        const kept = this._kept;
        this._kept = null;
        if (this.dir) {
            // The files as they were before the lock, until the scan
            // below has read the folder. A file that came while the
            // screen was locked arrives then.
            if (kept?.path === path) {
                this.items = kept.items;
                this.total = kept.total ?? kept.items.length;
                this._known = kept.known;
            }
            try {
                this._monitor = this.dir.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
                this._monitor.connectObject('changed', () => this._scanSoon(), this);
            } catch (e) {
                console.warn(`kelpshell: downloads: ${e.message}`);
            }
            this._scan().catch(console.error);
        }
        this._show([]);
    }

    _unwatch() {
        this._serial++;
        if (this._scanId)
            GLib.source_remove(this._scanId);
        this._scanId = 0;
        this._monitor?.disconnectObject(this);
        this._monitor?.cancel();
        this._monitor = null;
    }

    _scanSoon() {
        if (this._destroyed)
            return;
        if (this._scanId)
            GLib.source_remove(this._scanId);
        this._scanId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RESCAN_MS, () => {
            this._scanId = 0;
            this._scan().catch(console.error);
            return GLib.SOURCE_REMOVE;
        });
    }

    async _scan() {
        const serial = ++this._serial;
        const dir = this.dir;
        const found = [];
        try {
            const children = await new Promise((resolve, reject) => {
                dir.enumerate_children_async(ATTRIBUTES, Gio.FileQueryInfoFlags.NONE,
                    GLib.PRIORITY_LOW, null, (_f, result) => {
                        try {
                            resolve(dir.enumerate_children_finish(result));
                        } catch (e) {
                            reject(e);
                        }
                    });
            });
            for (;;) {
                // eslint-disable-next-line no-await-in-loop
                const infos = await new Promise((resolve, reject) => {
                    children.next_files_async(100, GLib.PRIORITY_LOW, null, (_e, result) => {
                        try {
                            resolve(children.next_files_finish(result));
                        } catch (e) {
                            reject(e);
                        }
                    });
                });
                if (serial !== this._serial)
                    return;
                if (infos.length === 0)
                    break;
                for (const info of infos) {
                    const name = info.get_name();
                    if (info.get_is_hidden() || PARTIAL.test(name))
                        continue;
                    found.push({
                        file: dir.get_child(name),
                        info,
                        time: Math.max(
                            info.get_attribute_uint64('time::changed'),
                            info.get_attribute_uint64('time::modified')),
                    });
                }
            }
            children.close_async(GLib.PRIORITY_LOW, null, null);
        } catch (e) {
            // The folder does not exist yet: the pile stays hidden.
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                console.warn(`kelpshell: downloads: ${e.message}`);
        }
        if (serial !== this._serial)
            return;
        found.sort((a, b) => b.time - a.time || a.info.get_name().localeCompare(b.info.get_name()));
        const known = this._known;
        this._known = new Set(found.map(item => item.file.get_uri()));
        this.items = found.slice(0, KEPT);
        this.total = found.length;
        // A file is not taken from under a drag: the pile is drawn again
        // when the drag has ended.
        if (this._dragging) {
            this._stale = true;
            return;
        }
        // Nothing has arrived on the first scan.
        this._show(known ? this.items.filter(item => !known.has(item.file.get_uri())) : []);
        this._fan.rebuild();
        this._thumbnail(this.items);
    }

    /**
     * Have a thumbnail made for each of these files that has none, one
     * after the other, and scan the folder again when one is there: the
     * scan then finds it as the file's "thumbnail::path".
     *
     * The thumbnailer of the file's type runs as its own process, in the
     * sandbox libgnome-desktop puts it in, and the thumbnail goes to
     * ~/.cache/thumbnails/large, where the file manager finds it too. A
     * file is asked for once for each time it was modified. When no
     * thumbnail can be made of it, that is written to the cache, as the
     * file manager does, and it is not tried again.
     */
    _thumbnail(items) {
        for (const item of items) {
            const type = item.info.get_content_type();
            if (!type || PICTURES.includes(type) ||
                item.info.get_attribute_byte_string('thumbnail::path'))
                continue;
            const uri = item.file.get_uri();
            const mtime = item.info.get_attribute_uint64('time::modified');
            const key = `${uri} ${mtime}`;
            if (this._tried.has(key))
                continue;
            this._tried.add(key);
            this._factory ??= GnomeDesktop.DesktopThumbnailFactory.new(
                GnomeDesktop.DesktopThumbnailSize.LARGE);
            const factory = this._factory;
            if (!factory.can_thumbnail(uri, type, mtime))
                continue;
            const dir = this.dir;
            this._making = this._making
                .then(() => makeThumbnail(factory, uri, type, mtime))
                .then(made => {
                    if (made && this.dir === dir)
                        this._scanSoon();
                })
                .catch(e => console.warn(`kelpshell: downloads: thumbnail: ${e.message}`));
        }
    }

    /** One file of the pile: a button that opens it and can be dragged out. */
    _fileButton(item, size) {
        const button = new St.Button({
            style_class: 'kelp-pile-file',
            child: iconOf(item, size, 'kelp-pile-icon'),
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.MIDDLE | St.ButtonMask.SECONDARY,
        });
        button.connect('clicked', (_b, which) => {
            this._tip.hide();
            if (which === 1)
                this.open(item.file);
            else
                this.reveal(item.file);
        });
        this._name(button, item.info.get_display_name());
        makeFileDraggable(button, {
            file: item.file,
            picture: () => iconOf(item, DRAG_ICON, 'kelp-pile-icon'),
            begin: () => {
                this._dragging = true;
                // The pile closes under the file that is carried away.
                this._dropHover();
            },
            end: () => {
                this._dragging = false;
                if (this._destroyed)
                    return;
                if (this._stale) {
                    this._stale = false;
                    this._show([]);
                }
                this._pile.sync_hover();
                this._syncSpread();
            },
        });
        return button;
    }

    /** Draw the pile. arrived: the files that grow in. */
    _show(arrived) {
        const layout = this._collapsed ? COLLAPSED : EXPANDED;
        const size = layout.icon;
        const shown = this.items.slice(0, PILE);
        this._tip.hide();
        // The last file is gone. The pile fades out with the files it
        // had, and is drawn again after that, empty and hidden.
        const left = () => {
            if (!this._destroyed)
                this._show([]);
        };
        if (shown.length === 0 && this._pile.leave(left))
            return;
        const buttons = shown.map(item => this._fileButton(item, size));
        const fresh = buttons.filter((_button, i) => arrived.includes(shown[i]));
        // The folder is the last of the spread pile.
        const hasFolder = shown.length > 0;
        if (hasFolder) {
            const folder = new St.Button({
                style_class: 'kelp-pile-file',
                child: folderIcon(size, 'kelp-pile-icon'),
            });
            folder.connect('clicked', () => {
                this._tip.hide();
                this._fan.toggle();
            });
            this._name(folder, this.dir.get_basename() ?? 'Downloads');
            buttons.push(folder);
        }
        // Shown before it gets its files: Clutter starts no transition on
        // an actor that is not on the screen, and the first file of an
        // empty folder would not grow in.
        this._syncVisible(fresh.length > 0);
        this._pile.setButtons(buttons, layout, hasFolder, fresh);
        this._syncSpread();
        if (fresh.length > 0 && !this._pile.spread)
            this._pile.hop();
    }

    /**
     * The pile is spread while the pointer is over it and nothing is
     * dragged. It closes while the fan is open: the fan is its files, come
     * out of it.
     */
    _syncSpread() {
        // The pile reports the end of its hover when the sidebar is taken
        // off the stage, after destroy().
        if (this._destroyed)
            return;
        // The files of a pile that fades out stay where they are.
        if (this._pile.leaving)
            return;
        const spread = !this._fan?.isOpen && this._pile.hover && !this._dragging;
        this._pile.setSpread(spread);
        if (!spread) {
            this._pile.setHovered(null);
            this._tip.hide();
        }
    }

    /** Where the fan comes out of and goes back into: the middle of the pile, {x, y} on the stage. */
    origin() {
        const [x, y] = this._pile.get_transformed_position();
        const box = this._pile.get_allocation_box();
        return {x: x + box.get_width() / 2, y: y + box.get_height() / 2};
    }

    /**
     * Where the files of the pile that show are drawn, or with rest where
     * they come to rest, see Pile.face(): {files, newest first, folder or
     * null}. The files under the last of them, covered by it, are left
     * out: the fan's files past these come out from the last one seen.
     */
    pileFaces(rest = false) {
        const pile = this._pile;
        const folder = pile.folder;
        const files = pile.buttons.filter(b => b !== folder);
        const shown = pile.spread ? pile.spreadFiles() : Math.min(files.length, pile.lying);
        return {
            files: files.slice(0, Math.max(1, shown)).map(b => pile.face(b, rest)),
            folder: folder ? pile.face(folder, rest) : null,
        };
    }

    /**
     * The pile is hidden while its files are in the fan: the files of the
     * fan are them, out of the pile, and the pile is not drawn twice.
     */
    setPileShown(shown) {
        this._pile.remove_transition('opacity');
        this._pile.opacity = shown ? 255 : 0;
    }

    /**
     * The fan has taken the pointer. The pile and its files are sent no
     * leave event, so their hover is cleared here, and the pile closes.
     */
    grabbed() {
        for (const button of this._pile.buttons)
            button.set_hover(false);
        this._pile.set_hover(false);
        this._tip.hide();
        this._syncSpread();
    }

    /**
     * The fan has closed. The pile spreads again if the pointer is on it:
     * St only sets the hover when the pointer next moves.
     */
    released() {
        const [x, y] = global.get_pointer();
        this._pile.setHovered(null);
        this._pile.set_hover(!this._dragging && this._pile.holds(x, y));
        this._syncSpread();
    }

    /**
     * Something else has taken the pointer with a grab: a drag. The pile and its files are sent no leave event then, and their
     * hover stays set until the pointer has been over them again. St sets
     * it again by itself when the pointer comes back.
     */
    _dropHover() {
        for (const button of this._pile.buttons)
            button.set_hover(false);
        this._pile.set_hover(false);
        this._pile.setHovered(null);
        this._pile.setSpread(false);
        this._tip.hide();
    }

    /** name: what is shown beside button while the pointer is on it. */
    _name(button, name) {
        button._kelpName = name;
        button.connect('notify::hover', () => this._syncHover(button));
    }

    /**
     * The files of the pile that spreads are in their places: the one the
     * pointer is on now is the one that is named.
     */
    _syncLanded() {
        if (this._dragging || !this._pile.spread)
            return;
        // What the pointer is on now, whatever moved under it.
        for (const button of this._pile.buttons)
            button.sync_hover();
        const button = this._pile.buttons.find(b => b.hover);
        if (button)
            this._syncHover(button);
    }

    /**
     * The file under the pointer is drawn larger and named.
     *
     * Not while the pile spreads. The files leave the pile one after the
     * other and cross what is over it on the way, so a pointer that comes
     * to the pile is on a file that is passing: its name would come up at
     * the place it is going to, up to 166 px from the pointer, for 30 to
     * 100 ms, and then the name of the next one (measured). A file that is
     * not shown in the lying pile is among them: it becomes reactive at
     * the start, in the middle of the pile. The file the pointer is on
     * once they are in their places is named then, see _syncLanded().
     *
     * A file can report the pointer before the pile does, because the
     * event goes to the file first. The pile is not spread at that moment
     * and spreads right after, so that file waits the same way.
     */
    _syncHover(button) {
        if (this._dragging || !this._pile.spread || this._pile.flying)
            return;
        const name = button._kelpName ?? '';
        if (!button.hover) {
            // The pointer went to another file, which shows its own name,
            // or off the pile, which closes it.
            return;
        }
        // Next to the file, and not next to the sidebar, where it would
        // never lie on a file of the other side: that is up to 83px from a
        // file on the left, and reads as belonging to nothing.
        this._pile.setHovered(button);
        const s = scaleFactor();
        const file = this._pile.restBox(button);
        // The picture can be narrower than its place. A framed picture
        // knows its width. A themed icon has about 4px of nothing on each
        // side at this size.
        const drawn = button.child?.child?.width;
        const inset = Math.max(0, Math.min(file.width / 2,
            drawn > 0 ? (file.width - drawn) / 2 : 4 * s));
        this._tip.show(name, {
            x: file.x + inset, y: file.y, width: file.width - 2 * inset, height: file.height,
        });
    }

    /** arrived: the pile is shown for a file that grows in by itself. */
    _syncVisible(arrived = false) {
        // It is hidden when it has faded out, see _show().
        if (this._pile.leaving)
            return;
        const was = this.actor.visible;
        this.actor.visible = this._enabled && this.items.length > 0;
        if (this.actor.visible && !was && !arrived)
            this._pile.enter();
        if (!this.actor.visible) {
            this._fan.close(false);
            this._tip.hide();
        }
        // The room the pile needs has changed with the number of files.
        this._sidebar.syncRoom?.();
    }

    /** px of room over the pile that the spread pile takes, 0 when it does not spread. */
    spreadRoom(count = undefined) {
        return this.actor.visible ? this._pile.spreadRoom(count) : 0;
    }

    /** Whether the spread pile, all PILE files, fits in room px over the pile. */
    fitSpread(room) {
        return this.spreadRoom(PILE) <= room;
    }

    /** Open a file, or the folder, with the program for its type. */
    open(file) {
        try {
            this._sidebar.tiling.expectWindow(this._sidebar.tiling.activeMonitor);
            Gio.AppInfo.launch_default_for_uri(
                file.get_uri(), global.create_app_launch_context(0, -1));
        } catch (e) {
            Main.notifyError('Kelpshell', e.message);
        }
    }

    /** Show a file in the file manager. */
    reveal(file) {
        this._sidebar.tiling.expectWindow(this._sidebar.tiling.activeMonitor);
        Gio.DBus.session.call(
            'org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
            'org.freedesktop.FileManager1', 'ShowItems',
            new GLib.Variant('(ass)', [[file.get_uri()], '']),
            null, Gio.DBusCallFlags.NONE, -1, null, (bus, result) => {
                try {
                    bus.call_finish(result);
                } catch {
                    // No file manager answers: open the folder.
                    if (!this._destroyed)
                        this.open(file.get_parent() ?? this.dir);
                }
            });
    }
}
