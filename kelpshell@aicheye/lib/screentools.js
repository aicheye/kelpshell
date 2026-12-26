// SPDX-License-Identifier: GPL-3.0-or-later

// Two things taken from the screen to the clipboard: the text in an area,
// read by the program tesseract on this computer, and the colour of a
// pixel.
//
// Both work on a still picture of the screen that lies over it (Sheet), so
// what is read is what was seen at the key press. For the text the picture
// is darkened around the area, and the lines that were read are marked
// where they stand. For the colour a round loupe follows beside the pointer
// (Loupe), so that what is under the pointer stays in view. The text that
// was copied is told on a chip next to the place, which stays a moment after
// the picture has gone, and a colour in a notification.

import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Spinner} from 'resource:///org/gnome/shell/ui/animation.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {cancelLater, later} from './cleanup.js';
import {CardCorners} from './corners.js';
import {languagesOf, parseInstalled, parseTable} from './languages.js';
import {Surround} from './privacy.js';

const FADE_MS = 150;
// How long the chip stays with what was copied.
const TOLD_MS = 1100;
// A reading that takes less has no "Reading" chip.
const PATIENCE_MS = 200;
const CHIP_GAP = 10;           // px from the area or the loupe to its chip
const CHIP_MARGIN = 12;        // px that the chip keeps from the monitor's edges

// px of the stage: a smaller area is a click, and nothing is read.
const MIN_AREA = 8;
const AREA_RADIUS = 6;
// tesseract reads letters best at about three times the size they have on a
// monitor at scale 1. Larger pictures only take longer.
const READ_SCALE = 3;
const READ_PIXELS = 6e6;
// tesseract gives each word 0 to 100 for how sure it is: real words 85 and
// more. Icons and pictures are read as one or two letters under SURE_SHORT,
// or as one of MARKS.
const SURE = 50;
const SURE_SHORT = 75;
const MARKS = /^\W*[©®™]\W*$/;
// Heights of the line between two words from which on they have a mark each,
// as the cells of a table.
const APART = 1.6;
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

const LENS = 152;              // px, the diameter of the loupe's picture
const LENS_RING = 5;           // px around it
const LENS_GAP = 20;           // px from the pointer to the loupe, across and down
const TURN_MS = 160;           // to the other side of the pointer
// Pixels of the monitor across the loupe: the scroll wheel's steps. Odd, so
// that one is in the middle.
const ACROSS = [31, 23, 17, 13, 9];
const ACROSS_FIRST = 2;
const FAR_STEP = 10;           // px of an arrow key with Shift

const ARROWS = new Map([
    [Clutter.KEY_Left, [-1, 0]], [Clutter.KEY_Right, [1, 0]],
    [Clutter.KEY_Up, [0, -1]], [Clutter.KEY_Down, [0, 1]],
]);

const sleep = ms => new Promise(resolve => {
    later(ms, resolve);
});

function copy(text) {
    St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
}

function monitorAt(x, y) {
    const {monitors, primaryMonitor} = Main.layoutManager;
    return monitors.find(m => x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height) ??
        primaryMonitor;
}

/**
 * Run a program with bytes as its input, or null: its output as text.
 * Cancelled, it is ended. A pipe for no input ends the shell: GLib asserts
 * that there is something to write to it.
 */
function run(argv, input, cancellable) {
    const proc = Gio.Subprocess.new(argv, (input ? Gio.SubprocessFlags.STDIN_PIPE : Gio.SubprocessFlags.NONE) |
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    return new Promise((resolve, reject) => {
        proc.communicate_async(input, cancellable, (_p, result) => {
            if (cancellable.is_cancelled())
                proc.force_exit();
            try {
                const [, out, err] = proc.communicate_finish(result);
                const text = bytes => new TextDecoder().decode(bytes?.toArray() ?? new Uint8Array());
                if (proc.get_successful())
                    resolve(text(out));
                else
                    reject(new Error(text(err).trim().split('\n')[0] || 'it failed'));
            } catch (e) {
                reject(e);
            }
        });
    });
}

/** A pixbuf as the bytes of a PNG, written in a thread. */
function toPng(pixbuf) {
    const stream = Gio.MemoryOutputStream.new_resizable();
    return new Promise((resolve, reject) => {
        pixbuf.save_to_streamv_async(stream, 'png', ['compression'], ['1'], null, (_p, result) => {
            try {
                GdkPixbuf.Pixbuf.save_to_stream_finish(result);
                stream.close(null);
                resolve(stream.steal_as_bytes());
            } catch (e) {
                reject(e);
            }
        });
    });
}

function isWord(word, sure) {
    const short = !CJK.test(word) && (word.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 3;
    return sure >= (short ? SURE_SHORT : SURE) && !MARKS.test(word);
}

/**
 * The lines in a table of tesseract: [{text, gap, runs}]. gap: a paragraph
 * ends before the line. runs: where its words are, [{x1, y1, x2, y2}] in px
 * of the picture, one for words that stand close together.
 */
function linesOf(tsv) {
    const lines = [];
    let line = null, place = '', part = '';
    for (const row of tsv.split('\n')) {
        const cells = row.split('\t');
        if (cells[0] !== '5')
            continue;
        const [, , block, paragraph, number] = cells;
        const [x, y, w, h, sure] = cells.slice(6, 11).map(Number);
        const word = cells.slice(11).join('\t').trim();
        if (!word || !isWord(word, sure))
            continue;
        const at = `${block}:${paragraph}`;
        if (`${at}:${number}` === place) {
            const together = CJK.test(line.text.at(-1)) && CJK.test(word[0]);
            line.text += together ? word : ` ${word}`;
            const last = line.runs.at(-1);
            if (x - last.x2 > APART * Math.max(h, last.y2 - last.y1)) {
                line.runs.push({x1: x, y1: y, x2: x + w, y2: y + h});
            } else {
                last.y1 = Math.min(last.y1, y);
                last.x2 = Math.max(last.x2, x + w);
                last.y2 = Math.max(last.y2, y + h);
            }
            continue;
        }
        line = {
            text: word, gap: lines.length > 0 && at !== part,
            runs: [{x1: x, y1: y, x2: x + w, y2: y + h}],
        };
        lines.push(line);
        place = `${at}:${number}`;
        part = at;
    }
    return lines;
}

/**
 * What stays a moment after the picture has gone: the chip, the marks and
 * the loupe. The shell's group for the screenshot tool makes its children
 * fit on the screen, and those of this actor keep their size at its edges.
 */
const Layer = GObject.registerClass(
class KelpScreenLayer extends Clutter.Actor {
    _init() {
        const [width, height] = global.stage.get_size();
        super._init({width, height});
        this._leaveId = 0;
        this.gone = false;
        this.connect('destroy', () => {
            this.gone = true;
            if (this._leaveId)
                GLib.source_remove(this._leaveId);
            this._leaveId = 0;
        });
        Main.layoutManager.screenshotUIGroup.add_child(this);
    }

    /** Fade out in ms from now, and go. */
    leave(ms = 0) {
        if (this.gone)
            return;
        this._leaveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._leaveId = 0;
            this.ease({
                opacity: 0,
                duration: FADE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onStopped: () => this.destroy(),
            });
            return GLib.SOURCE_REMOVE;
        });
    }
});

/** The still picture of the screen, over it, with the keyboard and the pointer. */
const Sheet = GObject.registerClass(
class KelpScreenSheet extends St.Widget {
    _init(content, scale) {
        const [width, height] = global.stage.get_size();
        super._init({reactive: true, can_focus: true, x: 0, y: 0, width, height});
        this.still = content;
        this.scale = scale;    // px of the picture for one of the stage
        this.add_child(new Clutter.Actor({content, width, height}));
        this._grab = null;
        this.connect('destroy', () => this.letGo());
    }

    static async take() {
        const [content, scale] = await new Shell.Screenshot().screenshot_stage_to_content();
        return new Sheet(content, scale);
    }

    /** Whether it could take the keyboard and the pointer. */
    lay() {
        Main.layoutManager.screenshotUIGroup.add_child(this);
        const grab = Main.pushModal(this, {actionMode: Shell.ActionMode.POPUP});
        if (!grab)
            return false;
        this._grab = grab;
        global.compositor.disable_unredirect();
        this.grab_key_focus();
        return true;
    }

    letGo() {
        if (!this._grab)
            return;
        Main.popModal(this._grab);
        this._grab = null;
        global.compositor.enable_unredirect();
    }

    /** The screen is as it was from now on, and the picture fades out. */
    leave() {
        this.letGo();
        this.reactive = false;
        this.ease({
            opacity: 0,
            duration: FADE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => this.destroy(),
        });
    }

    /** A part of the picture, in its own px: a pixbuf. */
    cutOut(x, y, width, height) {
        const stream = Gio.MemoryOutputStream.new_resizable();
        return Shell.Screenshot.composite_to_stream(this.still.get_texture(),
            x, y, width, height, 1, null, 0, 0, 1, stream);
    }
});

/** A few words next to a place on the screen. */
const Chip = GObject.registerClass(
class KelpScreenChip extends St.BoxLayout {
    _init() {
        super._init({style_class: 'kelp-screen-chip', opacity: 0});
        this._mark = new St.Bin({y_align: Clutter.ActorAlign.CENTER});
        this._label = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        this.add_child(this._mark);
        this.add_child(this._label);
    }

    /** mark: an actor, or the name of an icon. */
    say(text, mark) {
        const child = typeof mark === 'string'
            ? new St.Icon({icon_name: mark, style_class: 'kelp-screen-chip-icon'}) : mark;
        if (this._mark.child !== child) {
            this._mark.child?.destroy();
            this._mark.child = child;
        }
        this._label.text = text;
        if (this._place)
            this.beside(this._place, this._over);
    }

    /** Under the middle of rect, or over it with over or where there is no room. */
    beside(rect, over = false) {
        this._place = rect;
        this._over = over;
        const monitor = monitorAt(rect.x + rect.width / 2, rect.y + rect.height / 2);
        const [, , w, h] = this.get_preferred_size();
        const least = monitor.y + CHIP_MARGIN;
        const most = monitor.y + monitor.height - CHIP_MARGIN - h;
        let y = rect.y + rect.height + CHIP_GAP;
        if (over || y > most)
            y = rect.y - CHIP_GAP - h;
        // An area as high as the monitor has it inside.
        if (y < least)
            y = most;
        const x = rect.x + (rect.width - w) / 2;
        this.set_position(
            Math.round(Math.max(monitor.x + CHIP_MARGIN, Math.min(x, monitor.x + monitor.width - CHIP_MARGIN - w))),
            Math.round(y));
    }

    appear() {
        this.ease({opacity: 255, duration: FADE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }
});

/** The pixels around the pointer, enlarged, beside it. The one under it is in a square. */
const Loupe = GObject.registerClass(
class KelpLoupe extends St.Widget {
    _init(sheet, chip) {
        const size = LENS + 2 * LENS_RING;
        super._init({style_class: 'kelp-loupe', width: size, height: size});
        this._across = ACROSS_FIRST;
        this._chip = chip;
        this._side = null;     // [1 or -1, 1 or -1]: right or left, under or over
        this._lens = new Clutter.Actor({
            x: LENS_RING, y: LENS_RING, width: LENS, height: LENS, clip_to_allocation: true,
        });
        this._picture = new Clutter.Actor({
            content: sheet.still, width: sheet.width, height: sheet.height,
        });
        this._picture.set_content_scaling_filters(Clutter.ScalingFilter.LINEAR, Clutter.ScalingFilter.NEAREST);
        this._picture.set_pivot_point(0, 0);
        this._lens.add_child(this._picture);
        this._grid = new St.DrawingArea({width: LENS, height: LENS});
        this._grid.connect('repaint', () => this._drawGrid());
        this._lens.add_child(this._grid);
        const round = new CardCorners();
        round.setShape([0, 0, LENS, LENS], LENS / 2);
        this._lens.add_effect(round);
        this.add_child(this._lens);
        this.set_pivot_point(0.5, 0.5);
    }

    /** by: steps of the wheel, up is closer. */
    zoom(by) {
        const across = Math.max(0, Math.min(ACROSS.length - 1, this._across + by));
        if (across === this._across)
            return;
        this._across = across;
        this._grid.queue_repaint();
        this.show_(this._at);
    }

    /** at: {x, y, unit}, the middle of a pixel on the stage and its size there. */
    show_(at) {
        this._at = at;
        const k = LENS / ACROSS[this._across] / at.unit;
        this._picture.set_scale(k, k);
        this._picture.set_position(LENS / 2 - at.x * k, LENS / 2 - at.y * k);
        this._stand(at);
    }

    /** Beside the pointer with the chip, on the same side for as long as there is room. */
    _stand({x, y}) {
        const monitor = monitorAt(x, y);
        const [, , , chipHeight] = this._chip.get_preferred_size();
        const across = LENS_GAP + this.width + CHIP_MARGIN;
        const down = LENS_GAP + this.height + CHIP_GAP + chipHeight + CHIP_MARGIN;
        const choose = (side, before, after, need) => {
            if ((side > 0 ? after : before) >= need)
                return side;
            return after >= before ? 1 : -1;
        };
        const was = this._side;
        const [right, under] = this._side = [
            choose(was?.[0] ?? 1, x - monitor.x, monitor.x + monitor.width - x, across),
            choose(was?.[1] ?? 1, y - monitor.y, monitor.y + monitor.height - y, down),
        ];
        const turned = was && (was[0] !== right || was[1] !== under);
        const from = [this, this._chip].map(actor => [actor.x, actor.y]);
        const rect = {
            x: Math.round(right > 0 ? x + LENS_GAP : x - LENS_GAP - this.width),
            y: Math.round(under > 0 ? y + LENS_GAP : y - LENS_GAP - this.height),
            width: this.width, height: this.height,
        };
        this.set_position(rect.x, rect.y);
        this._chip.beside(rect, under < 0);
        if (!turned)
            return;
        [this, this._chip].forEach((actor, i) => {
            const [dx, dy] = [actor.translation_x, actor.translation_y];
            actor.remove_transition('translation-x');
            actor.remove_transition('translation-y');
            actor.translation_x = dx + from[i][0] - actor.x;
            actor.translation_y = dy + from[i][1] - actor.y;
            actor.ease({
                translation_x: 0, translation_y: 0,
                duration: TURN_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        });
    }

    _drawGrid() {
        const cr = this._grid.get_context();
        const count = ACROSS[this._across];
        const cell = LENS / count;
        cr.setLineWidth(0.5);
        cr.setSourceRGBA(0.5, 0.5, 0.5, 0.25);
        for (let i = 1; i < count; i++) {
            cr.moveTo(i * cell, 0);
            cr.lineTo(i * cell, LENS);
            cr.moveTo(0, i * cell);
            cr.lineTo(LENS, i * cell);
        }
        cr.stroke();
        // White in black: it shows on every colour.
        const at = (LENS - cell) / 2;
        for (const [out, width, v] of [[1.5, 3, 0], [1.25, 1.5, 1]]) {
            cr.setSourceRGBA(v, v, v, v ? 1 : 0.55);
            cr.setLineWidth(width);
            cr.rectangle(at - out, at - out, cell + 2 * out, cell + 2 * out);
            cr.stroke();
        }
        cr.$dispose();
    }

    leave() {
        this.ease({
            opacity: 0, scale_x: 0.85, scale_y: 0.85,
            duration: FADE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => this.destroy(),
        });
    }
});

export class ScreenTools {
    constructor(config) {
        this._config = config;
        this._busy = false;
        this._stops = 0;       // calls of disable()
        this._cancel = null;   // ends the choice of a place without one
        this._reading = null;  // Gio.Cancellable of the program that reads text
        this._layer = null;    // the Layer of the last use, until it has faded out
        this._note = null;     // the notification of the last colour, while it is there
    }

    /** Also in the middle of a use, which then ends without a result. */
    disable() {
        this._stops++;
        this._cancel?.();
        this._reading?.cancel();
        this._forget();
        this._note?.destroy();
    }

    _forget() {
        this._layer?.remove_all_transitions();
        this._layer?.destroy();
        this._layer = null;
    }

    /**
     * One tool at a time, over a picture of the screen. wait: ms until what
     * is on its way out, the launcher, is not on the picture. fn(sheet,
     * layer): whether there is something to read on the layer at the end.
     */
    async _over(wait, fn) {
        if (this._busy)
            return;
        this._busy = true;
        this._forget();
        const stops = this._stops;
        let sheet = null;
        try {
            if (wait > 0)
                await sleep(wait);
            sheet = await Sheet.take();
            // The screen was locked while the picture was made.
            if (stops !== this._stops) {
                sheet.destroy();
                return;
            }
            let there = true;
            sheet.connect('destroy', () => (there = false));
            if (sheet.lay()) {
                const layer = this._layer = new Layer();
                layer.connect('destroy', () => {
                    if (this._layer === layer)
                        this._layer = null;
                });
                layer.leave(await fn(sheet, layer) ? TOLD_MS : 0);
            }
            if (there)
                sheet.leave();
        } catch (e) {
            sheet?.destroy();
            this._forget();
            if (stops === this._stops)
                Main.notifyError('Kelpshell', e.message);
        } finally {
            this._busy = false;
        }
    }

    // ---- text ----

    /** Choose an area and copy the text in it. */
    copyText(wait = 0) {
        if (!GLib.find_program_in_path('tesseract')) {
            Main.notifyError('Copying text needs Tesseract',
                'Install the package "tesseract", then try again.');
            return null;
        }
        return this._over(wait, async (sheet, layer) => {
            const shade = new Surround();
            shade.setPlace({x: 0, y: 0, width: 0, height: 0});
            shade.opacity = 0;
            shade.ease({opacity: 255, duration: FADE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            sheet.add_child(shade);
            const line = new St.Widget({style_class: 'kelp-screen-area', visible: false});
            sheet.add_child(line);

            const area = await this._chooseArea(sheet, rect => {
                shade.setPlace(rect, Math.min(AREA_RADIUS, rect.width / 2, rect.height / 2));
                line.set_position(rect.x - 1, rect.y - 1);
                line.set_size(rect.width + 2, rect.height + 2);
                line.visible = rect.width > 1 && rect.height > 1;
            });
            if (!area)
                return false;
            sheet.set_cursor_type(Clutter.CursorType.DEFAULT);

            // Escape gives up on the reading too.
            let given = false;
            this._cancel = () => (given = true);
            const chip = new Chip();
            layer.add_child(chip);
            const patience = later(PATIENCE_MS, () => {
                if (layer.gone)
                    return;
                const spinner = new Spinner(14);
                spinner.play();
                chip.say('Reading', spinner);
                chip.beside(area);
                chip.appear();
            });
            let lines;
            try {
                lines = await this._read(sheet, area);
            } finally {
                this._cancel = null;
                cancelLater(patience);
            }
            if (given || layer.gone)
                return false;
            if (lines.length === 0) {
                chip.say('No text here', 'edit-find-symbolic');
                chip.beside(area);
                chip.appear();
                return true;
            }
            copy(lines.map(({text, gap}) => (gap ? '\n' : '') + text).join('\n'));
            const words = lines.reduce((n, {text}) => n + text.split(' ').length, 0);
            chip.say(`Copied ${words} ${words === 1 ? 'word' : 'words'}`, 'object-select-symbolic');
            chip.beside(area);
            chip.appear();
            for (const {x, y, width, height} of lines.flatMap(({runs}) => runs)) {
                const mark = new St.Widget({
                    style_class: 'kelp-screen-line', opacity: 0,
                    x: x - 3, y: y - 2, width: width + 6, height: height + 4,
                });
                layer.insert_child_below(mark, chip);
                mark.ease({opacity: 255, duration: FADE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            }
            return true;
        });
    }

    /** Drag over the sheet: the area, null after Escape. moved(area) as it goes. */
    _chooseArea(sheet, moved) {
        sheet.set_cursor_type(Clutter.CursorType.CROSSHAIR);
        return new Promise(resolve => {
            let from = null, area = null;
            const drag = new Clutter.PanGesture();
            const end = result => {
                this._cancel = null;
                drag.enabled = false;
                resolve(result);
            };
            this._cancel = () => end(null);
            drag.set_begin_threshold(0);
            drag.connect('recognize', () => {
                const {x, y} = drag.get_centroid_abs();
                from = [Math.floor(x), Math.floor(y)];
            });
            drag.connect('pan-update', () => {
                const at = drag.get_centroid_abs();
                const [x, y] = [Math.floor(at.x), Math.floor(at.y)];
                area = {
                    x: Math.min(from[0], x), y: Math.min(from[1], y),
                    width: Math.abs(x - from[0]) + 1, height: Math.abs(y - from[1]) + 1,
                };
                moved(area);
            });
            drag.connect('end', () => {
                if (area && area.width >= MIN_AREA && area.height >= MIN_AREA) {
                    end(area);
                    return;
                }
                // A click: another try.
                area = null;
                moved({x: 0, y: 0, width: 0, height: 0});
            });
            sheet.add_action(drag);
            sheet.connect('key-press-event', (_a, event) => {
                if (event.get_key_symbol() === Clutter.KEY_Escape)
                    this._cancel?.();
                return Clutter.EVENT_STOP;
            });
        });
    }

    /** The languages of the session that tesseract has, as it takes them: "fra+eng". */
    async _sessionLanguages(cancellable) {
        const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
            .get_child('data').get_child('languages.txt');
        const [, bytes] = GLib.file_get_contents(file.get_path());
        const installed = parseInstalled(await run(['tesseract', '--list-langs'], null, cancellable));
        return languagesOf(GLib.get_language_names(), parseTable(new TextDecoder().decode(bytes)))
            .filter(name => installed.includes(name)).join('+');
    }

    /** The lines of text in an area, the runs as {x, y, width, height} on the stage. */
    async _read(sheet, area) {
        const by = [area.x, area.y, area.width, area.height].map(v => Math.round(v * sheet.scale));
        let picture = await sheet.cutOut(...by);
        const [w, h] = [picture.get_width(), picture.get_height()];
        const larger = Math.min(READ_SCALE / sheet.scale, Math.sqrt(READ_PIXELS / (w * h)));
        if (larger > 1.1) {
            picture = picture.scale_simple(Math.round(w * larger), Math.round(h * larger),
                GdkPixbuf.InterpType.BILINEAR);
        }
        const png = await toPng(picture);
        const reading = this._reading = new Gio.Cancellable();
        const chosen = String(this._config.values.copyText.languages).trim();
        const languages = chosen || await this._sessionLanguages(reading);
        const args = /^[A-Za-z0-9_/+]+$/.test(languages) ? ['-l', languages] : [];
        const pass = async mode => linesOf(
            await run(['tesseract', 'stdin', 'stdout', ...args, '--psm', mode, 'tsv'], png, reading));
        // 3: find the blocks of text. It finds none in a few short words,
        // which 6 reads as one block.
        let lines = await pass('3');
        if (lines.length === 0)
            lines = await pass('6');
        const k = area.width / picture.get_width();
        return lines.map(({text, gap, runs}) => ({
            text, gap,
            runs: runs.map(({x1, y1, x2, y2}) => ({
                x: Math.round(area.x + x1 * k), y: Math.round(area.y + y1 * k),
                width: Math.round((x2 - x1) * k), height: Math.round((y2 - y1) * k),
            })),
        }));
    }

    // ---- colour ----

    /** Choose a pixel and copy its colour, as #rrggbb. */
    pickColour(wait = 0) {
        return this._over(wait, async (sheet, layer) => {
            const swatch = new St.Widget({style_class: 'kelp-screen-swatch'});
            const chip = new Chip();
            const loupe = new Loupe(sheet, chip);
            layer.add_child(loupe);
            layer.add_child(chip);
            let hex = '';
            const show = colour => {
                hex = colour;
                swatch.style = `background-color: ${hex};`;
                chip.say(hex, swatch);
            };
            chip.appear();
            const picked = await this._choosePixel(sheet, loupe, show, () => layer.gone);
            if (layer.gone)
                return false;
            loupe.leave();
            if (picked) {
                copy(hex);
                this._tellColour(hex);
            }
            // The chip goes with the loupe.
            return false;
        });
    }

    /** A notification with the colour as its icon, in place of the last one. */
    _tellColour(hex) {
        this._note?.destroy();
        const disc = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">' +
            `<circle cx="32" cy="32" r="30" fill="${hex}" stroke="#808080" stroke-opacity="0.5" stroke-width="2"/></svg>`;
        const source = MessageTray.getSystemSource();
        const note = this._note = new MessageTray.Notification({
            source,
            title: `Copied ${hex}`,
            gicon: Gio.BytesIcon.new(new TextEncoder().encode(disc)),
            isTransient: true,
            // Also over a fullscreen window.
            forFeedback: true,
        });
        note.connect('destroy', () => {
            if (this._note === note)
                this._note = null;
        });
        source.addNotification(note);
    }

    /** Move the loupe until a click or Return (true) or Escape (false). */
    _choosePixel(sheet, loupe, show, gone) {
        sheet.set_cursor_type(Clutter.CursorType.CROSSHAIR);
        return new Promise((resolve, reject) => {
            let at = null, reading = null, again = false, warped = null, over = false;
            const read = async () => {
                do {
                    again = false;
                    const [x, y] = [at.x, at.y].map(v => Math.floor(v * sheet.scale));
                    // One at a time: the last place counts.
                    // eslint-disable-next-line no-await-in-loop
                    const pixel = await sheet.cutOut(x, y, 1, 1);
                    if (!gone()) {
                        show(`#${[...pixel.get_pixels().slice(0, 3)]
                            .map(v => v.toString(16).padStart(2, '0')).join('')}`);
                    }
                } while (again);
                reading = null;
            };
            /** To the pixel of the monitor that x, y of the stage is on. */
            const go = (x, y) => {
                const [width, height] = global.stage.get_size();
                x = Math.max(0, Math.min(x, width - 0.01));
                y = Math.max(0, Math.min(y, height - 0.01));
                const monitor = monitorAt(x, y);
                const unit = 1 / global.display.get_monitor_scale(monitor.index);
                const middle = (v, from) => from + (Math.floor((v - from) / unit) + 0.5) * unit;
                at = {x: middle(x, monitor.x), y: middle(y, monitor.y), unit};
                loupe.show_(at);
                again = true;
                reading ??= read().catch(reject);
            };
            const end = async result => {
                if (over)
                    return;
                over = true;
                this._cancel = null;
                if (result)
                    await reading;
                resolve(result);
            };
            this._cancel = () => end(false);

            const motion = new Clutter.MotionController();
            motion.connect('motion', (_c, _sprite, x, y) => {
                // The pointer that an arrow key brought along.
                if (over || (warped && Math.abs(x - warped[0]) <= 1 && Math.abs(y - warped[1]) <= 1))
                    return;
                warped = null;
                go(x, y);
            });
            sheet.add_action(motion);
            const click = new Clutter.ClickGesture();
            click.connect('recognize', () => {
                const {x, y} = click.get_coords_abs();
                if (!warped)
                    go(x, y);
                end(true);
            });
            sheet.add_action(click);
            sheet.connect('scroll-event', (_a, event) => {
                const way = {
                    [Clutter.ScrollDirection.UP]: 1, [Clutter.ScrollDirection.DOWN]: -1,
                }[event.get_scroll_direction()] ?? 0;
                if (way && !over)
                    loupe.zoom(way);
                return Clutter.EVENT_STOP;
            });
            sheet.connect('key-press-event', (_a, event) => {
                const key = event.get_key_symbol();
                const arrow = ARROWS.get(key);
                if (key === Clutter.KEY_Escape) {
                    end(false);
                } else if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(key)) {
                    end(true);
                } else if (arrow && !over) {
                    const far = event.get_state() & Clutter.ModifierType.SHIFT_MASK ? FAR_STEP : 1;
                    go(at.x + arrow[0] * far * at.unit, at.y + arrow[1] * far * at.unit);
                    warped = [Math.floor(at.x), Math.floor(at.y)];
                    global.stage.context.get_backend().get_default_seat().warp_pointer(...warped);
                }
                return Clutter.EVENT_STOP;
            });

            go(...global.get_pointer());
        });
    }
}
