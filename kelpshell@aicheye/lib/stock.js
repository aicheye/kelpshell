// SPDX-License-Identifier: GPL-3.0-or-later

// The shell's own floating surfaces in the card material, after
// lib/dialogs.js (prompts). Its calendar and quick settings popups are not
// shown: lib/today.js and lib/control.js are in their place.
//
//   - the window menu: a secondary click on a title bar, or Alt+Space
//   - the OSD of volume, brightness and the like
//   - the input source switcher (Super+Space)
//   - the IBus candidate popup, the words offered while typing pinyin
//
// The line: what the shell draws is in kelpshell's look, what an app draws
// (its window, a GTK menu in it) is in the app's. In kelpshell's look a
// surface that floats has the card material, and what is on the material
// has a white fill at a low opacity (black in the light style) or the
// accent colour. There is no opaque grey. The stylesheet gives the fills;
// here each surface gets the material.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SwitcherPopup from 'resource:///org/gnome/shell/ui/switcherPopup.js';
import * as IBusManager from 'resource:///org/gnome/shell/misc/ibusManager.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {ShadowBin} from './backdrop.js';

export class StockStyle {
    constructor(backdrop) {
        this._backdrop = backdrop;
        this._injections = new InjectionManager();
        // box -> undo(), for every box that was given the material.
        this._wrapped = new Map();
    }

    enable() {
        const stock = this;
        /* eslint-disable no-invalid-this */
        // The shell makes a new window menu for every opening, and opens it
        // in the same call: it is wrapped before it is first drawn.
        const windowMenus = Main.wm._windowMenuManager;
        if (windowMenus) {
            this._injections.overrideMethod(windowMenus, 'showWindowMenuForWindow',
                original => function (...args) {
                    original.apply(this, args);
                    const menu = this._manager.activeMenu;
                    if (menu)
                        stock._wrapBoxPointer(menu.box, menu._boxPointer?.bin, 'kelp-shadow-popup');
                });
        }
        // A switcher popup adds its list to itself in show(). The input
        // source switcher is one. The window switcher of lib/switcher.js is
        // a SwitcherPopup too, and it draws its own material (ownMaterial):
        // an underlay for it lay at the top left of the stage.
        this._injections.overrideMethod(SwitcherPopup.SwitcherPopup.prototype, 'show',
            original => function (...args) {
                const shown = original.apply(this, args);
                if (shown && !this._switcherList.ownMaterial)
                    stock._underlay(this, this._switcherList);
                return shown;
            });
        // The desktop's menu opens at the pointer on the sidebar too: the
        // shell keeps it in the work area, which is beside the sidebar.
        this._injections.overrideMethod(BoxPointer.BoxPointer.prototype, '_reposition',
            original => function (...args) {
                const layout = Main.layoutManager;
                if (this.has_style_class_name('background-menu'))
                    layout.getWorkAreaForMonitor = index => layout.monitors[index];
                try {
                    original.apply(this, args);
                } finally {
                    delete layout.getWorkAreaForMonitor;
                }
            });
        /* eslint-enable no-invalid-this */

        const candidates = IBusManager.getIBusManager()?._candidatePopup;
        if (candidates)
            this._wrapBoxPointer(candidates.bin?.child, candidates.bin, 'kelp-shadow-popup');

        this._wrapOsds();
        // After the OSD manager, which makes the OSD of a new monitor on
        // the same signal.
        Main.layoutManager.connectObject('monitors-changed', () => this._wrapOsds(), this);
    }

    disable() {
        this._injections.clear();
        Main.layoutManager.disconnectObject(this);
        for (const [box, undo] of [...this._wrapped]) {
            box.disconnectObject(this);
            undo();
        }
        this._wrapped.clear();
    }

    /**
     * The content box of a popup menu (a BoxPointer) into a wrapper with
     * the material, in the box pointer's bin.
     */
    _wrapBoxPointer(box, bin, shadowClass) {
        if (!box || !bin || this._wrapped.has(box) || bin.child !== box)
            return;
        bin.set_child(null);
        const wrapper = new ShadowBin({style_class: `kelp-shadow ${shadowClass}`, child: box});
        bin.set_child(wrapper);
        this._backdrop.fill(wrapper);
        box.add_style_class_name('kelp-menu');
        this._remember(box, () => {
            box.remove_style_class_name('kelp-menu');
            wrapper.set_child(null);
            bin.set_child(box);
            wrapper.destroy();
        });
    }

    /** The OSD box of every monitor into a wrapper in its place. */
    _wrapOsds() {
        for (const osd of Main.osdWindowManager._osdWindows ?? []) {
            const box = osd?._hbox;
            if (!box || this._wrapped.has(box) || box.get_parent() !== osd)
                continue;
            const wrapper = new ShadowBin({style_class: 'kelp-shadow kelp-shadow-osd'});
            osd.remove_child(box);
            wrapper.set_child(box);
            osd.add_child(wrapper);
            this._backdrop.fill(wrapper);
            box.add_style_class_name('kelp-osd');
            this._remember(box, () => {
                box.remove_style_class_name('kelp-osd');
                wrapper.set_child(null);
                wrapper.destroy();
                osd.add_child(box);
            });
        }
    }

    /**
     * The material under a box that its parent places itself: the parent's
     * allocate() knows only the box, so the material is a sibling of the
     * parent, kept on the box's place, and goes with the parent.
     */
    _underlay(parent, box) {
        if (!box || this._wrapped.has(box) || !parent.get_parent())
            return;
        const under = new ShadowBin({style_class: 'kelp-shadow kelp-shadow-switcher'});
        under.add_constraint(new Clutter.BindConstraint({
            source: box, coordinate: Clutter.BindCoordinate.ALL,
        }));
        parent.get_parent().insert_child_below(under, parent);
        this._backdrop.fill(under);
        parent.bind_property('opacity', under, 'opacity', GObject.BindingFlags.SYNC_CREATE);
        parent.bind_property('visible', under, 'visible', GObject.BindingFlags.SYNC_CREATE);
        box.add_style_class_name('kelp-menu');
        const undo = () => {
            box.remove_style_class_name('kelp-menu');
            under.destroy();
        };
        box.connectObject('destroy', () => {
            this._wrapped.delete(box);
            under.destroy();
        }, this);
        this._wrapped.set(box, undo);
    }

    _remember(box, undo) {
        this._wrapped.set(box, undo);
        box.connectObject('destroy', () => this._wrapped.delete(box), this);
    }
}
