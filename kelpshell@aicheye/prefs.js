// SPDX-License-Identifier: GPL-3.0-or-later

// The settings window, which GNOME's Extensions app opens. It runs in a
// process of its own and shares only the config file with the shell: a
// change is written there, and the running Kelpshell reads the file again.

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {DEFAULTS} from './lib/defaults.js';
import {PAGES} from './prefs/options.js';
import {optionRow} from './prefs/rows.js';
import {Store} from './prefs/store.js';

function fileRow(window, store) {
    const row = new Adw.ActionRow({title: 'Config file', subtitle_selectable: true, use_markup: false});
    const button = new Gtk.Button({label: 'Open', valign: Gtk.Align.CENTER});
    button.connect('clicked', () => {
        store.flush();
        new Gtk.FileLauncher({file: store.file}).launch(window, null, (launcher, result) => {
            try {
                launcher.launch_finish(result);
            } catch (e) {
                window.add_toast(new Adw.Toast({title: e.message, use_markup: false}));
            }
        });
    });
    row.add_suffix(button);
    return row;
}

export default class KelpshellPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const store = new Store();
        const syncs = [];
        window.set_default_size(820, 760);
        window.search_enabled = true;

        for (const {title, icon, groups} of PAGES) {
            const page = new Adw.PreferencesPage({title, icon_name: icon});

            const failed = new Adw.PreferencesGroup({title: 'The config file has an error'});
            const failedRow = fileRow(window, store);
            failed.add(failedRow);
            page.add(failed);
            syncs.push(() => {
                failed.visible = !!store.error;
                failedRow.subtitle = store.error ?? '';
            });

            for (const {title: name, rows} of groups) {
                const group = new Adw.PreferencesGroup({title: name});
                for (const option of rows) {
                    const initial = option[0].split('.').reduce((v, key) => v[key], DEFAULTS);
                    const {row, sync} = optionRow(store, initial, option);
                    group.add(row);
                    syncs.push(sync);
                }
                syncs.push(() => {
                    group.sensitive = !store.error;
                });
                page.add(group);
            }

            if (title === PAGES[0].title) {
                const group = new Adw.PreferencesGroup();
                const row = fileRow(window, store);
                row.subtitle = store.file.get_path();
                group.add(row);
                page.add(group);
                syncs.push(() => {
                    group.visible = !store.error;
                });
            }
            window.add(page);
        }

        const sync = () => syncs.forEach(fn => fn());
        store.onChanged(sync);
        sync();
        window.connect('close-request', () => {
            store.destroy();
            return false;
        });
    }
}
