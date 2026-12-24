// SPDX-License-Identifier: GPL-3.0-or-later

// One core for GNOME 46 to 51.
//
// Everything in lib/ is written for the newest GNOME. What an older one does
// not have, or has under another name, is in a small file for each version:
// lib/gnome50.js brings GNOME 50 to what 51 has, lib/gnome49.js brings 49 to
// what 50 has, and so on down to lib/gnome46.js. A shell gets the files from
// 50 down to its own version, the newest first, and the newest GNOME none.
//
// A patch puts what is missing where the core looks for it: a method on the
// class of Mutter or St, a value in an enum. All of it is taken off again
// when the extension is disabled. An ES module of the shell cannot be added
// to. What the core needs from one is in `shell` below: from the shell's own
// module where it has it, and else from a patch.
//
// To support a new GNOME: change the core to it, write what the version
// before it lacks in a new file, and add that to PATCHES.

import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';

import {PACKAGE_VERSION} from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Mpris from 'resource:///org/gnome/shell/ui/mpris.js';
import * as WorkspaceAnimation from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';

import * as gnome50 from './gnome50.js';
import * as gnome49 from './gnome49.js';
import * as gnome48 from './gnome48.js';
import * as gnome47 from './gnome47.js';
import * as gnome46 from './gnome46.js';

const PATCHES = [[50, gnome50], [49, gnome49], [48, gnome48], [47, gnome47], [46, gnome46]];

/** The major version of the running shell. */
export const GNOME = parseInt(PACKAGE_VERSION);

/** A colour: {red, green, blue, alpha}, each 0 to 255. */
export const Color = gnome46.Color ?? Cogl.Color;

/** What the core uses of the shell's modules and an older shell may lack. */
export const shell = {};

let undo = null;

/** Set a property. The object has what it had before once undo has run. */
function define(object, name, descriptor) {
    const before = Object.getOwnPropertyDescriptor(object, name);
    if (before && !before.configurable) {
        // A function of GJS, which can be written over and not defined anew.
        object[name] = descriptor.value;
        undo.push(() => (object[name] = before.value));
        return;
    }
    Object.defineProperty(object, name, {configurable: true, enumerable: true, ...descriptor});
    undo.push(() => {
        if (before)
            Object.defineProperty(object, name, before);
        else
            delete object[name];
    });
}

const tools = {
    define,
    shell,

    /** Give the object what it does not have of members. Getters stay getters. */
    fill(object, members) {
        for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(members))) {
            if (!(name in object)) {
                define(object, name, 'value' in descriptor
                    ? {value: descriptor.value, writable: true} : descriptor);
            }
        }
    },

    /** Put make(original) in the place of a method. */
    wrap(object, name, make) {
        define(object, name, {value: make(object[name]), writable: true});
    },

    /** fn() when the extension is disabled. */
    onUndo(fn) {
        undo.push(fn);
    },

    /** change(module) once a module of the shell is loaded, unless disabled by then. */
    whenLoaded(path, change) {
        const mine = undo;
        import(`resource:///org/gnome/shell/${path}`).then(module => {
            if (undo === mine)
                change(module);
        }).catch(e => console.error(`kelpshell: GNOME ${GNOME}, ${path}`, e));
    },
};

/**
 * GNOME's own icons where the session has others: Ubuntu's has Yaru's in
 * place of the shell's. The resource registered last is the one used.
 */
function useStockIcons() {
    if (!Main.sessionMode.iconsResourceName ||
        Main.sessionMode.iconsResourceName === 'gnome-shell-icons.gresource')
        return;
    try {
        const icons = Gio.Resource.load(`${global.datadir}/gnome-shell-icons.gresource`);
        icons._register();
        undo.push(() => icons._unregister());
    } catch (e) {
        console.warn(`kelpshell: GNOME's icons: ${e.message}`);
    }
}

/** Before anything else of the extension. path: the folder of the extension. */
export function enableCompat(path) {
    disableCompat();
    undo = [];
    Object.assign(shell, {
        brightnessManager: Main.brightnessManager ?? null,
        MprisSource: Mpris.MprisSource,
        WorkspaceBackground: WorkspaceAnimation.WorkspaceBackground,
        login: null,   // see gnome50.js
    });
    useStockIcons();
    if (GNOME > 50) {
        tools.whenLoaded('gdm/authServices.js', ({AuthServices}) =>
            tools.whenLoaded('gdm/userVerifier.js', ({MessageType}) => {
                shell.login = {
                    MessageType,
                    services: AuthServices.prototype,
                    named: hook => hook,
                    completes: prompt => prompt,
                    methodsOf: dialog => dialog._authIndicatorButton?._iconsBox ?? null,
                };
            }));
    }
    for (const [version, {patch}] of PATCHES) {
        if (GNOME <= version)
            patch({...tools, path});
    }
}

/** After everything else of the extension. */
export function disableCompat() {
    const steps = undo ?? [];
    undo = null;
    for (const step of steps.reverse()) {
        try {
            step();
        } catch (e) {
            console.error(`kelpshell: GNOME ${GNOME}`, e);
        }
    }
}
