// SPDX-License-Identifier: GPL-3.0-or-later

// The browser history the launcher searches: the pages of Firefox's default
// profile that Firefox itself ranks highest (frecency: how often and how
// lately each was visited).
//
// Firefox keeps its database locked while it runs, so it is read as an
// unchanging file (immutable=1). Visits that Firefox has not yet written
// from its log into the database are not read until it does. GJS has no
// SQLite, so Python reads it in a process of its own, out of the shell's
// main loop.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

// Pages read, most visited first.
const LIMIT = 2000;
// ms: the pages are read again on a launcher open this long after the last read.
const STALE_MS = 60000;

const SCRIPT = `
import configparser, json, os, sqlite3, sys
home = os.path.expanduser('~')
roots = [os.path.join(home, p) for p in (
    '.config/mozilla/firefox', '.mozilla/firefox',
    '.var/app/org.mozilla.firefox/config/mozilla/firefox',
    '.var/app/org.mozilla.firefox/.mozilla/firefox')]
def profile(root):
    ini = configparser.ConfigParser()
    ini.read(os.path.join(root, 'installs.ini'))
    for section in ini.sections():
        if ini[section].get('Default'):
            return os.path.join(root, ini[section]['Default'])
    ini = configparser.ConfigParser()
    ini.read(os.path.join(root, 'profiles.ini'))
    for section in ini.sections():
        s = ini[section]
        if s.get('Default') == '1' and s.get('Path'):
            return s['Path'] if s.get('IsRelative') == '0' else os.path.join(root, s['Path'])
    return None
for root in roots:
    path = profile(root) if os.path.isdir(root) else None
    places = path and os.path.join(path, 'places.sqlite')
    if places and os.path.exists(places):
        db = sqlite3.connect('file:' + places + '?immutable=1', uri=True)
        rows = db.execute(
            "select url, coalesce(title, '') from moz_places "
            "where frecency > 0 and hidden = 0 and (url like 'https://%' or url like 'http://%') "
            "order by frecency desc limit ?", (int(sys.argv[1]),)).fetchall()
        json.dump(rows, sys.stdout)
        break
else:
    json.dump([], sys.stdout)
`;

export class History {
    constructor() {
        // [{url, title, host, rank}], most visited first.
        this.pages = [];
        this._readAt = -Infinity;
        this._reading = null;
        this.onRead = null;
    }

    /** Read the pages again when the last read is older than STALE_MS. */
    refresh() {
        if (this._reading || GLib.get_monotonic_time() - this._readAt < STALE_MS * 1000)
            return;
        let proc;
        try {
            proc = Gio.Subprocess.new(['python3', '-I', '-c', SCRIPT, String(LIMIT)],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            console.warn(`kelpshell: browser history: ${e.message}`);
            return;
        }
        const cancellable = new Gio.Cancellable();
        this._reading = cancellable;
        proc.communicate_utf8_async(null, cancellable, (_p, result) => {
            if (this._reading !== cancellable)
                return;
            this._reading = null;
            this._readAt = GLib.get_monotonic_time();
            try {
                const [, out] = proc.communicate_utf8_finish(result);
                this.pages = JSON.parse(out || '[]').map(([url, title], rank) => ({
                    url, title, rank,
                    host: (url.split('/')[2] ?? '').replace(/^www\./, '').toLowerCase(),
                }));
            } catch (e) {
                console.warn(`kelpshell: browser history: ${e.message}`);
                return;
            }
            this.onRead?.();
        });
    }

    /** Drop the pages. The next refresh() reads them again at once. */
    forget() {
        this._reading?.cancel();
        this._reading = null;
        this._readAt = -Infinity;
        this.pages = [];
    }

    destroy() {
        this.forget();
        this.onRead = null;
    }
}
