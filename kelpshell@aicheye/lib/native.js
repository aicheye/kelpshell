// SPDX-License-Identifier: GPL-3.0-or-later

// The native modules of native/, built by dev/build-native.sh into
// native/<shell version>/ of the extension.
//
// They are GIO modules: loading them runs their g_io_module_load(), which
// registers a GObject type of each, and the code here makes an object of
// that type and emits its action signals. A module stays in the shell once
// loaded. Loading the folder again loads the modules that were not loaded
// yet, and a module that was loaded does nothing a second time, so a
// module built during the session is found by the next enable().

import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';

import * as ShellConfig from 'resource:///org/gnome/shell/misc/config.js';

/**
 * Load the modules built for this shell, from the folder of the extension
 * at path. False when module name (native/name.c) was not built for it.
 */
export function loadNative(path, name) {
    const [major] = ShellConfig.PACKAGE_VERSION.split('.');
    const dir = GLib.build_filenamev([path, 'native', major]);
    if (!GLib.file_test(GLib.build_filenamev([dir, `libkelp-${name}.so`]), GLib.FileTest.EXISTS))
        return false;
    try {
        Gio.io_modules_load_all_in_directory(dir);
    } catch {
        // They are loaded. The GJS of GNOME 48 and before cannot make a
        // JavaScript object of the modules that the call returns.
    }
    return true;
}

/** An object of the module type typeName, or null without that module. */
export function nativeObject(typeName) {
    try {
        const type = GObject.type_from_name(typeName);
        return type ? GObject.Object.new(type) : null;
    } catch (e) {
        console.warn(`kelpshell: native module ${typeName}: ${e.message}`);
        return null;
    }
}
