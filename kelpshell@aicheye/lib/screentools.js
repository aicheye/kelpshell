// SPDX-License-Identifier: GPL-3.0-or-later

// Two things taken from the screen to the clipboard: the text in an area,
// read by the program tesseract on this computer, and the colour of a
// pixel. The area and the pixel are chosen with the shell's own tools.

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as Screenshot from 'resource:///org/gnome/shell/ui/screenshot.js';

// px of the stage: a smaller area is a click, and nothing is read.
const MIN_AREA = 8;
// tesseract reads letters best at about three times the size they have on a
// monitor at scale 1. Larger pictures only take longer.
const READ_SCALE = 3;
const READ_PIXELS = 6e6;

/** A banner that does not stay in the list. */
function tell(title, body, gicon) {
    const source = MessageTray.getSystemSource();
    source.addNotification(new MessageTray.Notification({source, title, body, gicon, isTransient: true}));
}

function copy(text) {
    St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
}

/** Run a program with bytes as its input: its output as text. */
function run(argv, input) {
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE |
            Gio.SubprocessFlags.STDERR_PIPE,
    });
    const proc = launcher.spawnv(argv);
    return new Promise((resolve, reject) => {
        proc.communicate_async(input, null, (_p, result) => {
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

export class ScreenTools {
    constructor(config) {
        this._config = config;
        this._busy = false;
    }

    /** One tool at a time: each has a grab. */
    async _once(fn) {
        if (this._busy)
            return;
        this._busy = true;
        try {
            await fn();
        } catch (e) {
            Main.notifyError('Kelpshell', e.message);
        } finally {
            this._busy = false;
        }
    }

    /** Choose an area and copy the text in it. */
    copyText() {
        return this._once(async () => {
            if (!GLib.find_program_in_path('tesseract')) {
                Main.notifyError('Copying text needs Tesseract',
                    'Install the package "tesseract", then try again.');
                return;
            }
            const area = await new Screenshot.SelectArea().selectAsync().catch(() => null);
            if (!area || area.width < MIN_AREA || area.height < MIN_AREA)
                return;
            const text = await this._read(await this._capture(area));
            if (!text) {
                tell('No Text Found', 'There was no text to read in the area.',
                    new Gio.ThemedIcon({name: 'edit-find-symbolic'}));
                return;
            }
            copy(text);
            tell('Text Copied', text.replace(/\s+/g, ' ').slice(0, 120),
                new Gio.ThemedIcon({name: 'edit-copy-symbolic'}));
        });
    }

    /** A picture of an area of the stage, enlarged for tesseract: its bytes. */
    async _capture({x, y, width, height}) {
        const stream = Gio.MemoryOutputStream.new_resizable();
        await new Shell.Screenshot().screenshot_area(x, y, width, height, stream);
        stream.close(null);
        const png = stream.steal_as_bytes();
        const pixbuf = GdkPixbuf.Pixbuf.new_from_stream(Gio.MemoryInputStream.new_from_bytes(png), null);
        const [w, h] = [pixbuf.get_width(), pixbuf.get_height()];
        const by = Math.min(READ_SCALE * width / w, Math.sqrt(READ_PIXELS / (w * h)));
        if (by <= 1.1)
            return png;
        const large = pixbuf.scale_simple(Math.round(w * by), Math.round(h * by), GdkPixbuf.InterpType.BILINEAR);
        const [, data] = large.save_to_bufferv('png', ['compression'], ['1']);
        return new GLib.Bytes(data);
    }

    async _read(picture) {
        const languages = String(this._config.values.copyText.languages);
        const args = /^[A-Za-z0-9_/+]+$/.test(languages) ? ['-l', languages] : [];
        const pass = async mode => {
            const out = await run(['tesseract', 'stdin', 'stdout', ...args, '--psm', mode], picture);
            return out.replace(/\f/g, '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
        };
        // 3: find the blocks of text. It finds none in a few short words,
        // which 6 reads as one block.
        return await pass('3') || pass('6');
    }

    /** Choose a pixel and copy its colour, as #rrggbb. */
    pickColour() {
        return this._once(async () => {
            const colour = await new Screenshot.PickPixel(new Shell.Screenshot()).pickAsync().catch(() => null);
            if (!colour)
                return;
            const {red, green, blue} = colour;
            const hex = `#${[red, green, blue].map(v => v.toString(16).padStart(2, '0')).join('')}`;
            copy(hex);
            const swatch = '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48">' +
                `<circle cx="24" cy="24" r="21" fill="${hex}" stroke="#808080" stroke-width="2"/></svg>`;
            tell(`${hex} Copied`, `rgb(${red}, ${green}, ${blue})`,
                new Gio.BytesIcon({bytes: new GLib.Bytes(new TextEncoder().encode(swatch))}));
        });
    }
}
