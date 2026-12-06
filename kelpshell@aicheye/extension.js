// SPDX-License-Identifier: GPL-3.0-or-later

// The extension that the shell loads: it starts lib/kelpshell.js, and
// loads that code again on a request from dev/reload.sh, so a change can be
// tried without logging out.
//
// The shell keeps every module it has loaded, by its address, until it
// stops, and a Wayland session cannot restart the shell. A reload therefore
// copies lib/ to a new folder under $XDG_RUNTIME_DIR, imports
// lib/kelpshell.js from there, disables the running Kelpshell, and enables
// the new one with the same metadata. The stylesheet is loaded again too.
// What has to outlive the old modules is in lib/kept.js.
//
// GObject classes are registered by name, and a name can be registered
// once. While the copy is imported, GJS names a class after its folder and
// file as well, and the folder is new for every reload.
//
// This file itself is not reloaded: a change here needs a new login.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import Kelpshell from './lib/kelpshell.js';

const OBJECT_PATH = '/dev/kelpshell';
const IFACE = `<node>
  <interface name="dev.kelpshell.Dev">
    <method name="Reload">
      <arg type="s" direction="out" name="result"/>
    </method>
  </interface>
</node>`;

export default class KelpshellLoader extends Extension {
    enable() {
        this._main ??= new Kelpshell(this.metadata);
        this._main.enable();
        this._dbus = Gio.DBusExportedObject.wrapJSObject(IFACE, this);
        this._dbus.export(Gio.DBus.session, OBJECT_PATH);
    }

    disable() {
        this._dbus?.unexport();
        this._dbus = null;
        this._main?.disable();
    }

    // D-Bus: dev.kelpshell.Dev.Reload, answered once the new code runs or
    // has failed. The answer is "reloaded" or the error.
    ReloadAsync(_params, invocation) {
        this._reload().then(
            () => invocation.return_value(new GLib.Variant('(s)', ['reloaded'])),
            e => {
                console.error(`kelpshell: reload: ${e.message}\n${e.stack}`);
                invocation.return_value(new GLib.Variant('(s)', [`${e.message}\n${e.stack ?? ''}`]));
            });
    }

    async _reload() {
        if (Main.sessionMode.isLocked)
            throw new Error('the screen is locked');
        if (this._reloading)
            throw new Error('a reload is running');
        this._reloading = true;
        try {
            const KelpshellNew = await this._importCopy();
            // Only after the import: a module that does not load leaves the
            // running code as it is.
            const next = new KelpshellNew(this.metadata);
            this._main.disable();
            this._reloadStylesheet();
            try {
                next.enable();
            } catch (e) {
                try {
                    next.disable();
                } catch (e2) {
                    console.error(`kelpshell: reload: ${e2.message}`);
                }
                this._main.enable();
                throw e;
            }
            this._main = next;
        } finally {
            this._reloading = false;
        }
    }

    /** lib/ copied to a new folder, and its Kelpshell class. */
    async _importCopy() {
        const stamp = `${GLib.get_real_time()}`;
        const root = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'kelpshell-reload', `r${stamp}`]);
        // The folder name goes into the GObject type names (see the top).
        const lib = GLib.build_filenamev([root, `lib${stamp}`]);
        GLib.mkdir_with_parents(lib, 0o700);
        const source = this.dir.get_child('lib');
        const files = source.enumerate_children('standard::name,standard::type',
            Gio.FileQueryInfoFlags.NONE, null);
        for (let info = files.next_file(null); info; info = files.next_file(null)) {
            const name = info.get_name();
            if (info.get_file_type() !== Gio.FileType.REGULAR || !name.endsWith('.js'))
                continue;
            source.get_child(name).copy(Gio.File.new_for_path(GLib.build_filenamev([lib, name])),
                Gio.FileCopyFlags.NONE, null, null);
        }
        files.close(null);
        // Modules find their pictures at ../data from their own address.
        Gio.File.new_for_path(GLib.build_filenamev([root, 'data']))
            .make_symbolic_link(this.dir.get_child('data').get_path(), null);

        const before = GObject.gtypeNameBasedOnJSPath;
        GObject.gtypeNameBasedOnJSPath = true;
        try {
            const module = await import(`file://${lib}/kelpshell.js`);
            return module.default;
        } finally {
            GObject.gtypeNameBasedOnJSPath = before;
        }
    }

    _reloadStylesheet() {
        const manager = Main.extensionManager;
        const extension = manager.lookup(this.uuid);
        if (!extension)
            return;
        manager._unloadExtensionStylesheet(extension);
        manager._loadExtensionStylesheet(extension);
    }
}
