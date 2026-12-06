// SPDX-License-Identifier: GPL-3.0-or-later

// What outlives a reload of the code (extension.js, dev/reload.sh). A
// reload loads every module again from a new folder, so a module's own
// variables start over. A module that keeps something across disable() and
// enable() (the strips, the clipboard history, the timers) keeps it here,
// in one object of the shell's process.

/** The object kept under name, made by make() the first time. */
export function kept(name, make) {
    const store = globalThis.__kelpshellKept ??= {};
    if (!Object.hasOwn(store, name))
        store[name] = make();
    return store[name];
}
