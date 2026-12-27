// SPDX-License-Identifier: GPL-3.0-or-later

// Asks GitHub once a day for the latest release, and shows a notification
// when it is newer. Nothing is installed until it is clicked, which
// runs the installer again in a terminal: it can ask for a password there,
// for packages that the new release needs.
//
// Only a copy from get.sh has the file .release, with its version and the
// version of GNOME its native modules are for. A linked folder has none.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import * as ShellConfig from 'resource:///org/gnome/shell/misc/config.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {privateFolder} from './private.js';

const LATEST = 'https://github.com/aicheye/kelpshell/releases/latest';
const INSTALL = `curl -fsSL ${LATEST}/download/get.sh | bash`;
const DAY = 24 * 60 * 60;
// Seconds from the start to the first look, and between looks at the clock:
// a timer of a day would stand still while the computer sleeps.
const FIRST = 60;
const EVERY = 60 * 60;

/** Whether version a, such as v0.10.0, is newer than b. */
export function isNewer(a, b) {
    const [x, y] = [a, b].map(version => version.replace(/^v/, '').split('.').map(Number));
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
        if ((x[i] ?? 0) !== (y[i] ?? 0))
            return (x[i] ?? 0) > (y[i] ?? 0);
    }
    return false;
}

/** The arguments that run a shell command in the terminal with this command line. */
export function inTerminal(terminal, command) {
    const [program] = terminal.split(' ');
    const flag = /(^|\/)(ptyxis|kgx|gnome-terminal)$/.test(program) ? '--' : '-e';
    return [...terminal.split(' '), flag, 'bash', '-c', command];
}

export class Updates {
    /** path: the folder of the extension. terminal(): the command of the terminal. */
    constructor(path, terminal) {
        this._release = GLib.build_filenamev([path, '.release']);
        this._terminal = terminal;
        this._dir = GLib.build_filenamev([GLib.get_user_state_dir(), 'kelpshell']);
        this._file = GLib.build_filenamev([this._dir, 'update-check']);
    }

    enable() {
        if (!GLib.file_test(this._release, GLib.FileTest.EXISTS))
            return;
        this._cancellable = new Gio.Cancellable();
        this._wait(FIRST);
    }

    disable() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this._cancellable?.cancel();
        this._cancellable = null;
        this._session?.abort();
        this._session = null;
    }

    _wait(seconds) {
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, seconds, () => {
            this._wait(EVERY);
            this._look().catch(e => {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.log(`kelpshell: looking for a new release: ${e.message}`);
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _read(path) {
        try {
            return new TextDecoder().decode(GLib.file_get_contents(path)[1]).trim();
        } catch {
            return '';
        }
    }

    async _look() {
        const now = Math.floor(GLib.get_real_time() / 1e6);
        const since = now - Number(this._read(this._file));
        if (since >= 0 && since < DAY)
            return;
        const latest = await this._latest();
        privateFolder(this._dir);
        GLib.file_set_contents(this._file, `${now}`);

        // Read now: the installer can have run since the login.
        const [version, gnome] = this._read(this._release).split(' ');
        const [major] = ShellConfig.PACKAGE_VERSION.split('.');
        if (latest && isNewer(latest, version))
            this._notify(`Kelpshell ${latest.slice(1)} is out`, 'Click to update in a terminal.', 'Update');
        else if (gnome && gnome !== major)
            this._notify(`Set up Kelpshell for GNOME ${major}`, 'Drawing is less smooth until then.', 'Set Up');
    }

    /** The tag of the latest release: GitHub sends the address on to its page. */
    _latest() {
        this._session ??= new Soup.Session({timeout: 15, user_agent: 'kelpshell'});
        const message = Soup.Message.new('HEAD', LATEST);
        message.add_flags(Soup.MessageFlags.NO_REDIRECT);
        return new Promise((resolve, reject) => {
            this._session.send_and_read_async(message, GLib.PRIORITY_LOW, this._cancellable, (session, result) => {
                try {
                    session.send_and_read_finish(result);
                    const page = message.get_response_headers().get_one('Location') ?? '';
                    resolve(page.match(/\/tag\/(v\d+(?:\.\d+)+)$/)?.[1] ?? null);
                } catch (e) {
                    reject(e);
                }
            });
        });
    }

    _notify(title, body, button) {
        const source = MessageTray.getSystemSource();
        const notification = new MessageTray.Notification({
            source, title, body, iconName: 'software-update-available-symbolic',
        });
        notification.addAction(button, () => this._install());
        notification.connect('activated', () => this._install());
        source.addNotification(notification);
    }

    _install() {
        const command = `${INSTALL}; echo; read -rp 'Press Enter to close. '`;
        try {
            Gio.Subprocess.new(inTerminal(this._terminal(), command), Gio.SubprocessFlags.NONE);
        } catch (e) {
            console.warn(`kelpshell: could not open a terminal for the update: ${e.message}`);
        }
    }
}
