// SPDX-License-Identifier: GPL-3.0-or-later

// Keeps what Kelpshell knows about the user to the user, see PRIVACY.md.

import GLib from 'gi://GLib';

/** Make the folder, and close it to other users. An older version left it open. */
export function privateFolder(path) {
    GLib.mkdir_with_parents(path, 0o700);
    GLib.chmod(path, 0o700);
}

/** What the log may say of an address: its site. The rest can hold a token. */
export function siteOf(url) {
    return /^https?:\/\/(?:[^/?#]*@)?([^/?#@]+)/i.exec(url)?.[1] ?? 'a file';
}

/** The entries of the clipboard history copied less than minutes ago, and all of them for 0. */
export function fresh(entries, minutes, now = Date.now()) {
    return minutes > 0 ? entries.filter(e => now - e.at < minutes * 60000) : entries;
}
