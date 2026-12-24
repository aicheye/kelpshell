// SPDX-License-Identifier: GPL-3.0-or-later
// A test window for dev/bench.sh: gjs anim.js NAME [static]. It draws a new
// frame on every frame of the monitor, or once with "static". A NAME with a
// dot is the whole app id.
imports.gi.versions.Gtk = '4.0';
const {Gtk, GLib} = imports.gi;

const name = ARGV[0] ?? '';
const app = new Gtk.Application({application_id: name.includes('.') ? name : `dev.kelpshell.Bench${name}`});
app.connect('activate', () => {
    const win = new Gtk.ApplicationWindow({application: app, default_width: 900, default_height: 700, title: 'bench'});
    const area = new Gtk.DrawingArea();
    let t = 0;
    area.set_draw_func((_a, cr, width, height) => {
        cr.setSourceRGB(0.1, 0.1, 0.1);
        cr.paint();
        cr.setSourceRGB(0.9, 0.5, 0.1);
        cr.rectangle((t * 7) % width, height / 2 - 40, 80, 80);
        cr.fill();
    });
    if (ARGV[1] !== 'static') {
        area.add_tick_callback(() => {
            t++;
            area.queue_draw();
            return GLib.SOURCE_CONTINUE;
        });
    }
    win.set_child(area);
    win.present();
});
app.run([]);
