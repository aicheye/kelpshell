// SPDX-License-Identifier: GPL-3.0-or-later

// The rest of the shell's own floating surfaces in the card material, after
// lib/tweaks.js (calendar and quick settings popups) and lib/dialogs.js
// (prompts):
//
//   - the window menu: a secondary click on a title bar, or Alt+Space
//   - the OSD of volume, brightness and the like
//   - the input source switcher (Super+Space)
//   - the IBus candidate popup, the words offered while typing pinyin
//   - the submenus of quick settings (Wi-Fi, Power Mode, Power Off, ...)
//
// The line: what the shell draws is in kelpshell's look, what an app draws
// (its window, a GTK menu in it) is in the app's. In kelpshell's look a
// surface that floats has the card material, and what is on the material
// has a white fill at a low opacity (black in the light style) or the
// accent colour. There is no opaque grey. The stylesheet gives the fills;
// here each surface gets the material.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SwitcherPopup from 'resource:///org/gnome/shell/ui/switcherPopup.js';
import * as IBusManager from 'resource:///org/gnome/shell/misc/ibusManager.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {ShadowBin} from './backdrop.js';
import {isLight} from './config.js';

// How far quick settings fade towards white behind an open submenu in the
// light style: the shell's DIM_BRIGHTNESS, the other way.
const LIGHT_DIM = 0.4;

export class StockStyle {
    constructor(backdrop) {
        this._backdrop = backdrop;
        this._injections = new InjectionManager();
        // box -> undo(), for every box that was given the material.
        this._wrapped = new Map();
        // Submenus of quick settings that have the material themselves.
        this._attached = new Set();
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
        // a SwitcherPopup too, and its list is a ShadowBin that draws its
        // own material: an underlay for it lay at the top left of the stage.
        this._injections.overrideMethod(SwitcherPopup.SwitcherPopup.prototype, 'show',
            original => function (...args) {
                const shown = original.apply(this, args);
                if (shown && !(this._switcherList instanceof ShadowBin))
                    stock._underlay(this, this._switcherList);
                return shown;
            });
        /* eslint-enable no-invalid-this */

        const candidates = IBusManager.getIBusManager()?._candidatePopup;
        if (candidates)
            this._wrapBoxPointer(candidates.bin?.child, candidates.bin, 'kelp-shadow-popup');

        this._wrapOsds();
        // After the OSD manager, which makes the OSD of a new monitor on
        // the same signal.
        Main.layoutManager.connectObject('monitors-changed', () => this._wrapOsds(), this);

        const qs = Main.panel.statusArea.quickSettings?.menu;
        qs?.connectObject('open-state-changed', (_m, open) => {
            if (open)
                this._attachSubmenus(qs.actor);
        }, this);
        if (qs)
            this._attachSubmenus(qs.actor);
        // Behind an open submenu the shell darkens the popup, which turns the
        // light material grey. In the light style it fades to white.
        /* eslint-disable no-invalid-this */
        if (qs?._setDimmed) {
            this._injections.overrideMethod(qs, '_setDimmed', original => function (dim) {
                if (!isLight()) {
                    original.call(this, dim);
                    return;
                }
                const value = 127 * (1 + (dim ? LIGHT_DIM : 0));
                const color = new Cogl.Color({red: value, green: value, blue: value, alpha: 255});
                this._boxPointer.ease_property('@effects.dim.brightness', color, {
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    duration: 200,
                    onStopped: () => (this._dimEffect.enabled = dim),
                });
                this._dimEffect.enabled = true;
            });
        }
        /* eslint-enable no-invalid-this */
    }

    disable() {
        this._injections.clear();
        Main.layoutManager.disconnectObject(this);
        Main.panel.statusArea.quickSettings?.menu?.disconnectObject(this);
        for (const undo of [...this._wrapped.values()])
            undo();
        this._wrapped.clear();
        for (const actor of this._attached) {
            this._backdrop.detach(actor);
            actor.remove_style_class_name('kelp-menu');
        }
        this._attached.clear();
    }

    /**
     * The content box of a popup menu (a BoxPointer) into a wrapper with
     * the material, in the box pointer's bin, as lib/tweaks.js does it for
     * the calendar popup.
     */
    _wrapBoxPointer(box, bin, shadowClass) {
        if (!box || !bin || this._wrapped.has(box) || bin.child !== box)
            return;
        bin.set_child(null);
        const wrapper = new ShadowBin({style_class: `kelp-shadow ${shadowClass}`, child: box});
        bin.set_child(wrapper);
        wrapper.setMaterial(this._backdrop);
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
            wrapper.setMaterial(this._backdrop);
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
        under.setMaterial(this._backdrop);
        parent.bind_property('opacity', under, 'opacity', GObject.BindingFlags.SYNC_CREATE);
        parent.bind_property('visible', under, 'visible', GObject.BindingFlags.SYNC_CREATE);
        box.add_style_class_name('kelp-menu');
        const undo = () => {
            box.remove_style_class_name('kelp-menu');
            under.destroy();
        };
        parent.connect('destroy', () => {
            this._wrapped.delete(box);
            under.destroy();
        });
        this._wrapped.set(box, undo);
    }

    /**
     * A submenu of quick settings lies over the toggles, which the shell
     * darkens meanwhile: it has the material itself, as a card on a card.
     * It is not in the popup's box but beside it, so it gets the class of
     * the box for its rows too.
     */
    _attachSubmenus(actor) {
        if (actor.has_style_class_name?.('quick-toggle-menu') && !this._attached.has(actor)) {
            this._attached.add(actor);
            actor.add_style_class_name('kelp-menu');
            this._backdrop.attach(actor, 'border-radius: 24px; ');
            actor.connect('destroy', () => this._attached.delete(actor));
        }
        for (const child of actor.get_children())
            this._attachSubmenus(child);
    }

    _remember(box, undo) {
        this._wrapped.set(box, undo);
        box.connect('destroy', () => this._wrapped.delete(box));
    }
}
