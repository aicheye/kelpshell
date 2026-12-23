// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';

/** A line in the journal, only with KELPSHELL_DEBUG in the shell's environment. */
export function debug(text) {
    if (GLib.getenv('KELPSHELL_DEBUG'))
        console.log(`kelpshell: ${text}`);
}
