// SPDX-License-Identifier: GPL-3.0-or-later

// install.sh --auto-update, with a repository in a temporary folder in place
// of GitHub, and a systemctl and python3 that only answer.

import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import process from 'node:process';
import {test} from 'node:test';
import {fileURLToPath, URL} from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const UUID = 'kelpshell@aicheye';

test('--auto-update follows the releases and leaves the folder it is run from', t => {
    const root = mkdtempSync(join(tmpdir(), 'kelpshell-install-'));
    t.after(() => rmSync(root, {recursive: true, force: true}));
    const [bin, github, dev] = ['bin', 'github', 'dev'].map(name => join(root, name));
    const releases = join(root, 'data/kelpshell/release');
    const picture = join(root, 'data/kelpshell/airpods/airpods-4.png');
    const link = join(root, `data/gnome-shell/extensions/${UUID}`);
    const timer = join(root, 'config/systemd/user/kelpshell-update.timer');

    const env = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        HOME: root,
        XDG_DATA_HOME: join(root, 'data'),
        XDG_CONFIG_HOME: join(root, 'config'),
        GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
    };
    const run = (cwd, command, ...args) =>
        execFileSync(command, args, {cwd, env, encoding: 'utf8', stdio: 'pipe'});
    const program = (path, text) => writeFileSync(path, `#!/bin/sh\n${text}\n`, {mode: 0o755});
    const release = tag => {
        writeFileSync(join(github, 'VERSION'), tag);
        run(github, 'git', 'add', '-A');
        run(github, 'git', 'commit', '-qm', tag);
        run(github, 'git', 'tag', tag);
        program(join(bin, 'python3'), `echo ${tag}`);
    };
    const version = () => run(releases, 'git', 'describe', '--tags', '--exact-match').trim();

    mkdirSync(bin);
    program(join(bin, 'systemctl'), '');
    program(join(bin, 'gnome-extensions'), '');
    program(join(bin, 'gnome-shell'), 'echo GNOME Shell 50.1');
    writeFileSync(env.GIT_CONFIG_GLOBAL, `[user]
        name = test
        email = test@example.com
    [url "file://${github}"]
        insteadOf = https://github.com/aicheye/kelpshell.git\n`);
    for (const folder of [github, dev]) {
        mkdirSync(join(folder, 'dev'), {recursive: true});
        mkdirSync(join(folder, UUID));
        cpSync(join(REPO, 'install.sh'), join(folder, 'install.sh'));
        cpSync(join(REPO, UUID, 'metadata.json'), join(folder, UUID, 'metadata.json'));
        program(join(folder, 'dev/build-native.sh'), `mkdir -p "$(dirname "$0")/../${UUID}/native/50"`);
    }
    writeFileSync(join(github, '.gitignore'), `/${UUID}/native/\n`);
    run(github, 'git', 'init', '-q');

    mkdirSync(join(picture, '..'), {recursive: true});
    writeFileSync(picture, '');

    release('v0.1.0');
    run(dev, './install.sh', '--auto-update');
    assert.equal(version(), 'v0.1.0');
    assert.equal(realpathSync(link), realpathSync(join(releases, UUID)));
    assert.ok(existsSync(timer));

    // What the timer runs.
    assert.match(run(releases, './install.sh', '--auto-update'), /v0\.1\.0 is the latest/);
    release('v0.2.0');
    assert.match(run(releases, './install.sh', '--auto-update'), /Installing Kelpshell v0\.2\.0/);
    assert.equal(version(), 'v0.2.0');
    assert.ok(existsSync(timer));

    // Without a terminal the packages that are missing are only named.
    program(join(bin, 'apt-get'), 'exit 1');
    program(join(bin, 'dpkg-query'), 'case "$*" in *ddcutil|*iw) exit 1;; esac; echo install ok installed');
    assert.match(run(releases, './install.sh'), /To install them later: sudo apt-get install -y iw ddcutil\n/);

    // GitHub sends the address on to /releases when there is none.
    program(join(bin, 'python3'), 'echo releases');
    assert.throws(() => run(releases, './install.sh', '--auto-update'), /No release found/);
    assert.equal(version(), 'v0.2.0');

    run(dev, './install.sh');
    assert.equal(realpathSync(link), realpathSync(join(dev, UUID)));
    assert.ok(!existsSync(timer));

    run(dev, './install.sh', '--uninstall');
    assert.ok(!existsSync(link));
    assert.ok(!existsSync(releases));
    assert.ok(existsSync(picture));
});
