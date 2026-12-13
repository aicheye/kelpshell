// SPDX-License-Identifier: GPL-3.0-or-later

// The extension that the shell loads: it starts lib/kelpshell.js, and
// loads that code again on a request from dev/reload.sh, so a change can be
// tried without logging out.
//
// The shell keeps every module it has loaded, by its address, until it
// stops, and a Wayland session cannot restart the shell. A reload therefore
// copies to a new folder under $XDG_RUNTIME_DIR the files of lib/ that
// changed since they were loaded, and those that import one of them, and
// imports lib/kelpshell.js from there; it disables the running Kelpshell
// and enables the new one with the same metadata. The stylesheet is loaded
// again too. What has to outlive the old modules is in lib/kept.js.
//
// The other files are not loaded again: an import of one of them in a
// copied file names the address it was loaded from. A copy of every file
// at each reload stayed in memory for the rest of the session, about 1.5
// MB and 1.25 ms of each full garbage collection per reload, with its
// pictures; after 90 reloads a collection stopped the shell for 210 ms.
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

// An import of another file of lib/, as written: from './name.js' or
// import('./name.js').
const LOCAL_IMPORT = /(from\s+|import\(\s*)'\.\/([\w-]+\.js)'/g;

export default class KelpshellLoader extends Extension {
    enable() {
        this._main ??= new Kelpshell(this.metadata);
        this._loaded ??= this._readLib(this.dir.get_child('lib').get_uri());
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
            this._loaded = this._next;
        } finally {
            this._reloading = false;
        }
    }

    /**
     * The .js files of lib/ as they are now: name -> {text, url}, url the
     * address of the folder given (with a slash) and the name.
     */
    _readLib(folderUri) {
        const source = this.dir.get_child('lib');
        const out = new Map();
        const files = source.enumerate_children('standard::name,standard::type',
            Gio.FileQueryInfoFlags.NONE, null);
        for (let info = files.next_file(null); info; info = files.next_file(null)) {
            const name = info.get_name();
            if (info.get_file_type() !== Gio.FileType.REGULAR || !name.endsWith('.js'))
                continue;
            const [, bytes] = source.get_child(name).load_contents(null);
            out.set(name, {text: new TextDecoder().decode(bytes), url: `${folderUri}/${name}`});
        }
        files.close(null);
        return out;
    }

    /**
     * The files of lib/ that changed since they were loaded, or are new,
     * and every file that imports one of them, however far down.
     */
    _toLoad(now) {
        const load = new Set([...now].filter(([name, {text}]) =>
            this._loaded.get(name)?.text !== text).map(([name]) => name));
        const imports = new Map([...now].map(([name, {text}]) =>
            [name, [...text.matchAll(LOCAL_IMPORT)].map(m => m[2])]));
        for (let grew = true; grew;) {
            grew = false;
            for (const [name, used] of imports) {
                if (!load.has(name) && used.some(u => load.has(u))) {
                    load.add(name);
                    grew = true;
                }
            }
        }
        return load;
    }

    /**
     * The files of lib/ to load again copied to a new folder, and the
     * Kelpshell class of lib/kelpshell.js, from there if it is one of them.
     * this._next holds what this._loaded becomes once it runs.
     */
    async _importCopy() {
        const stamp = `${GLib.get_real_time()}`;
        const root = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'kelpshell-reload', `r${stamp}`]);
        // The folder name goes into the GObject type names (see the top).
        const lib = GLib.build_filenamev([root, `lib${stamp}`]);
        const folderUri = `file://${lib}`;
        const now = this._readLib(folderUri);
        const load = this._toLoad(now);
        const next = new Map();
        for (const [name, file] of now)
            next.set(name, load.has(name) ? file : {text: file.text, url: this._loaded.get(name).url});
        if (load.size > 0) {
            GLib.mkdir_with_parents(lib, 0o700);
            for (const name of load) {
                const text = now.get(name).text.replace(LOCAL_IMPORT, (all, head, used) =>
                    load.has(used) ? all : `${head}'${next.get(used).url}'`);
                GLib.file_set_contents(GLib.build_filenamev([lib, name]), text);
            }
            // Modules find their pictures at ../data from their own address.
            Gio.File.new_for_path(GLib.build_filenamev([root, 'data']))
                .make_symbolic_link(this.dir.get_child('data').get_path(), null);
        }
        console.log(`kelpshell: reload: ${load.size} of ${now.size} files loaded again`);
        this._next = next;

        const before = GObject.gtypeNameBasedOnJSPath;
        GObject.gtypeNameBasedOnJSPath = true;
        try {
            const module = await import(next.get('kelpshell.js').url);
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
