// SPDX-License-Identifier: GPL-3.0-or-later
// A window for dev/smoke-parity.sh: gjs dev/fakes/window.js NAME LOG [maximized] [WIDTHxHEIGHT]
// It writes the width of everything it draws to the file LOG, a line each, and
// has the last as its smallest size.
imports.gi.versions.Gtk = '4.0';
const {Gio, Gtk} = imports.gi;

const [name, log, ...rest] = ARGV;
const least = rest.map(arg => arg.match(/^(\d+)x(\d+)$/)).find(Boolean);
const out = Gio.File.new_for_path(log).replace(null, false, Gio.FileCreateFlags.NONE, null);
const app = new Gtk.Application({application_id: `dev.kelpshell.${name}`});
app.connect('activate', () => {
    const win = new Gtk.ApplicationWindow({application: app, default_width: 500, default_height: 400, title: name});
    const area = new Gtk.DrawingArea();
    if (least)
        area.set_size_request(Number(least[1]), Number(least[2]));
    area.set_draw_func((_area, _cr, width) => out.write_all(`${width}\n`, null));
    win.set_child(area);
    if (rest.includes('maximized'))
        win.maximize();
    win.present();
});
app.run([]);
