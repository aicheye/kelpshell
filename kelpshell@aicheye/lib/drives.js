// SPDX-License-Identifier: GPL-3.0-or-later

// The drives that are plugged in and mounted: USB sticks, memory cards,
// external disks, phones and cameras. Internal disks and network shares
// are left out. For the controls card (lib/sidebar.js), with the same
// interface as lib/bgapps.js.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ShellMountOperation} from 'resource:///org/gnome/shell/ui/shellMountOperation.js';

// gvfs mounts of a phone or a camera, which have no drive.
const DEVICE_SCHEMES = new Set(['mtp', 'gphoto2', 'afc']);

/** Whether a mount is one of a drive that can be taken out. */
function removable(mount) {
    if (mount.is_shadowed())
        return false;
    const root = mount.get_root();
    // A mount in a hidden directory is not one to show, as for the shell's
    // autorun.
    if (root.is_native() && (root.get_path() ?? '').includes('/.'))
        return false;
    if (DEVICE_SCHEMES.has(root.get_uri_scheme()))
        return true;
    const drive = mount.get_drive();
    if (drive)
        return drive.is_removable() || drive.can_eject();
    return mount.can_eject() || !!mount.get_volume()?.can_eject();
}

// How long the shell's autorun may offer to open a drive mounted here, as
// for one the shell mounted itself (AUTORUN_EXPIRE_TIMEOUT_SECS there).
const AUTORUN_S = 10;

/**
 * Whether a volume that has just appeared is one to mount here. The shell
 * mounts a volume whose should_automount() is true. A udev rule of
 * e2fsprogs gives every ext2, ext3 and ext4 file system UDISKS_AUTO=0, so
 * the shell leaves those alone, also on a USB disk: a disk made to break
 * the kernel's ext4 code would be read as soon as it is plugged in, also
 * while the screen is locked. Here such a volume of a removable drive is
 * mounted only when it appears while the session is unlocked, that is,
 * while the user is at the computer.
 */
function toMount(volume) {
    if (volume.get_mount() || !volume.can_mount() || volume.should_automount())
        return false;
    const drive = volume.get_drive();
    return !!drive && (drive.is_removable() || drive.can_eject());
}

export class Drives {
    constructor() {
        this._listeners = [];
        // {id, mount, name, message, gicon}, by name.
        this.items = [];
        // id -> the free space as text, filled in when the disk answers.
        this._free = new Map();
        this._key = '[]';
        this._cancellable = new Gio.Cancellable();
        this._monitor = Gio.VolumeMonitor.get();
        this._media = new Gio.Settings({schema_id: 'org.gnome.desktop.media-handling'});
        // The list is built again at every unlock: a volume that appeared
        // while the screen was locked is there before it, and is not mounted.
        this._monitor.connectObject(
            'volume-added', (_m, volume) => this._onVolumeAdded(volume),
            'mount-added', () => this._sync(),
            'mount-removed', () => this._sync(),
            'mount-changed', () => this._sync(), this);
        this._sync(false);
    }

    destroy() {
        this._cancellable.cancel();
        this._monitor.disconnectObject(this);
        this._listeners = [];
    }

    _onVolumeAdded(volume) {
        if (Main.sessionMode.isLocked || !this._media.get_boolean('automount') ||
            !toMount(volume))
            return;
        const operation = new ShellMountOperation(volume);
        volume.allowAutorun = true;
        volume.mount(Gio.MountMountFlags.NONE, operation.mountOp, this._cancellable, (source, result) => {
            operation.close();
            try {
                source.mount_finish(result);
            } catch (e) {
                if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.FAILED_HANDLED) &&
                    !e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.warn(`kelpshell: could not mount ${volume.get_name()}: ${e.message}`);
            }
            GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, AUTORUN_S, () => {
                volume.allowAutorun = false;
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    /** fn(seen) when the list has changed, as in lib/bgapps.js. */
    onChanged(fn) {
        this._listeners.push(fn);
    }

    _sync(notify = true) {
        const items = this._monitor.get_mounts().filter(removable).map(mount => {
            const id = mount.get_root().get_uri();
            if (!this._free.has(id))
                this._readFree(id, mount);
            return {
                id, mount,
                name: mount.get_name(),
                message: this._free.get(id) ?? '',
                // The full colour icon of a disk in Adwaita is a pale box
                // with no detail, which reads as a blank square at the
                // size of the tray. The symbolic one is drawn in the
                // colour of the text, as the other icons of the row are.
                gicon: mount.get_symbolic_icon() ?? mount.get_icon(),
            };
        }).sort((a, b) => a.name.localeCompare(b.name));
        const ids = new Set(items.map(item => item.id));
        for (const id of this._free.keys()) {
            if (!ids.has(id))
                this._free.delete(id);
        }
        const key = JSON.stringify(items.map(item => [item.id, item.name, item.message]));
        if (key === this._key)
            return;
        this._key = key;
        this.items = items;
        if (notify) {
            for (const fn of this._listeners)
                fn(true);
        }
    }

    /** The free space of a mount, read without waiting on the disk. */
    _readFree(id, mount) {
        this._free.set(id, '');
        mount.get_root().query_filesystem_info_async(
            'filesystem::free,filesystem::size', GLib.PRIORITY_DEFAULT, this._cancellable,
            (root, result) => {
                let text = '';
                try {
                    const info = root.query_filesystem_info_finish(result);
                    const size = info.get_attribute_uint64('filesystem::size');
                    const free = info.get_attribute_uint64('filesystem::free');
                    if (size > 0)
                        text = `${GLib.format_size(free)} free of ${GLib.format_size(size)}`;
                } catch {
                    // A phone answers no free space, the extension was disabled.
                    return;
                }
                if (!this._free.has(id))
                    return;
                this._free.set(id, text);
                this._sync();
            });
    }

    /** Open the drive in the file manager. */
    activate(id) {
        try {
            Gio.AppInfo.launch_default_for_uri(id, global.create_app_launch_context(0, -1));
        } catch (e) {
            console.warn(`kelpshell: could not open ${id}: ${e.message}`);
        }
    }

    /**
     * Eject the drive, or unmount it when it cannot be ejected. The shell's
     * mount operation asks about programs that still use it. failed() when
     * it was not done.
     */
    end(id, failed) {
        const mount = this.items.find(item => item.id === id)?.mount;
        if (!mount) {
            failed();
            return;
        }
        const operation = new ShellMountOperation(mount);
        const eject = mount.can_eject();
        const done = (source, result) => {
            operation.close();
            try {
                if (eject)
                    source.eject_with_operation_finish(result);
                else
                    source.unmount_with_operation_finish(result);
            } catch (e) {
                if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.FAILED_HANDLED))
                    console.warn(`kelpshell: could not eject ${mount.get_name()}: ${e.message}`);
                failed();
            }
        };
        if (eject)
            mount.eject_with_operation(Gio.MountUnmountFlags.NONE, operation.mountOp, null, done);
        else
            mount.unmount_with_operation(Gio.MountUnmountFlags.NONE, operation.mountOp, null, done);
    }
}
