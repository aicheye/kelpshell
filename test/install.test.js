// SPDX-License-Identifier: GPL-3.0-or-later

// get.sh and install.sh in a temporary home, with a curl that gives releases
// packed by dev/pack.sh, and a systemctl that only answers.

import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
    cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import process from 'node:process';
import {test} from 'node:test';
import {fileURLToPath, URL} from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const UUID = 'kelpshell@aicheye';

function setUp(t) {
    const root = mkdtempSync(join(tmpdir(), 'kelpshell-install-'));
    t.after(() => rmSync(root, {recursive: true, force: true}));
    const [bin, dev, assets] = ['bin', 'dev', 'assets'].map(name => join(root, name));
    const env = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        HOME: root,
        LANG: 'C',
        LANGUAGE: '',
        LC_ALL: '',
        LC_MESSAGES: '',
        XDG_DATA_HOME: join(root, 'data'),
        XDG_CONFIG_HOME: join(root, 'config'),
        XDG_STATE_HOME: join(root, 'state'),
        XDG_CACHE_HOME: join(root, 'cache'),
        // The settings of who runs the tests stay out of it.
        GSETTINGS_BACKEND: 'memory',
        DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent',
        GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
    };
    const run = (command, ...args) =>
        execFileSync(command, args, {cwd: root, env, encoding: 'utf8', stdio: 'pipe'});
    const program = (name, text) => writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`, {mode: 0o755});

    for (const folder of [bin, assets, join(dev, UUID, 'dev'), join(dev, UUID, 'lib'), join(dev, 'dev'), join(dev, 'native')])
        mkdirSync(folder, {recursive: true});
    writeFileSync(env.GIT_CONFIG_GLOBAL, '[user]\nname = test\nemail = test@example.com\n');
    program('systemctl', '');
    // As outside of GNOME.
    program('gnome-extensions', 'exit 1');
    program('gjs', '');
    program('gsettings', 'echo "[]"');
    program('gnome-shell', 'echo GNOME Shell 50.1');
    program('apt-get', 'exit 1');
    program('dpkg-query', 'case "$*" in *ddcutil|*gcc|*tesseract-ocr-*) exit 1;; esac; echo install ok installed');

    for (const file of ['get.sh', 'install.sh', 'uninstall.sh', 'LICENSE', 'config.example.jsonc', 'dev/pack.sh', 'dev/scene.sh', 'extras/wireplumber'])
        cpSync(join(REPO, file), join(dev, file), {recursive: true});
    writeFileSync(join(dev, 'dev/build-native.sh'),
        `#!/bin/sh\nmkdir -p "$(dirname "$0")/../${UUID}/native/50"\n`, {mode: 0o755});
    writeFileSync(join(dev, 'native/heap.c'), '');
    writeFileSync(join(dev, UUID, 'dev/loader.js'), '');
    writeFileSync(join(dev, UUID, 'lib/kelpshell.js'), '');
    cpSync(join(REPO, UUID, 'data/languages.txt'), join(dev, UUID, 'data/languages.txt'));
    run('git', '-C', dev, 'init', '-q');

    const release = version => {
        const metadata = JSON.parse(readFileSync(join(REPO, UUID, 'metadata.json'), 'utf8'));
        metadata['version-name'] = version;
        writeFileSync(join(dev, UUID, 'metadata.json'), JSON.stringify(metadata, null, 2)
            .replace(/"shell-version": \[[^\]]*\]/, all => all.replace(/\s+/g, ' ')));
        run('git', '-C', dev, 'add', '-A');
        run('git', '-C', dev, 'commit', '-qm', version);
        run(join(dev, 'dev/pack.sh'), assets);
        program('curl', `args="$*"; out="\${args##* -o }"; out="\${out%% *}"
            case "$args" in
            *releases/latest) echo https://github.com/aicheye/kelpshell/releases/tag/v${version};;
            *releases/download/v${version}/kelpshell.tar.gz*) cat "${assets}/\${args##*/}" > "$out";;
            *) exit 22;; esac`);
    };
    release('0.1.0');

    return {
        root, dev, assets, env, run, program, release,
        target: join(root, `data/gnome-shell/extensions/${UUID}`),
        kept: join(root, 'data/kelpshell'),
        timer: join(root, 'config/systemd/user/kelpshell-update.timer'),
    };
}

const version = target => readFileSync(join(target, '.release'), 'utf8').trim();

test('get.sh copies the latest release, and updates it', t => {
    const {root, dev, run, program, release, target, kept} = setUp(t);
    const picture = join(root, 'data/kelpshell/airpods/airpods-4.png');
    mkdirSync(join(picture, '..'), {recursive: true});
    writeFileSync(picture, '');

    // Without a terminal the packages that are missing are only named.
    assert.match(run(join(dev, 'get.sh'), '--a2dp-only'),
        /To install them later: sudo apt-get install -y gcc ddcutil\n[^]*2\. Turn Kelpshell on/);
    assert.equal(version(target), 'v0.1.0 50');
    assert.ok(!lstatSync(target).isSymbolicLink());
    assert.ok(existsSync(join(target, 'native/50')));
    assert.ok(existsSync(join(target, 'lib/kelpshell.js')));
    assert.ok(!existsSync(join(target, 'dev')));
    const conf = join(root, 'config/wireplumber/wireplumber.conf.d/51-kelpshell-no-handsfree.conf');
    assert.ok(existsSync(conf));

    // Only the steps that are left.
    program('gsettings', `echo "['${UUID}', 'tiling-assistant@ubuntu.com']"`);
    const again = run(join(dev, 'get.sh'));
    assert.match(again, /Kelpshell 0\.1\.0 is installed/);
    assert.match(again, /1\. Turn off tiling-assistant.*\n.*\n {2}2\. Save your work.*\n.*\n {2}3\. Press Super/);

    const update = () => run(join(dev, 'get.sh'));
    release('0.2.0');
    program('gnome-shell', 'echo GNOME Shell 51.0');
    assert.match(update(), /Downloading Kelpshell v0\.2\.0/);
    assert.equal(version(target), 'v0.2.0 51');
    assert.ok(existsSync(conf));

    // GitHub sends the address on to /releases when there is none.
    program('curl', 'echo https://github.com/aicheye/kelpshell/releases');
    assert.throws(update, /No release found/);
    program('curl', 'exit 22');
    assert.throws(update);
    assert.equal(version(target), 'v0.2.0 51');

    assert.deepEqual(readdirSync(kept).sort(),
        ['51-kelpshell-no-handsfree.conf', 'airpods', 'config.example.jsonc', 'uninstall.sh']);
    run(join(kept, 'uninstall.sh'));
    assert.deepEqual(readdirSync(kept), ['airpods']);
    for (const path of [target, conf])
        assert.ok(!existsSync(path), path);
    assert.ok(existsSync(picture));
});

test('get.sh installs nothing when the checksum is wrong or not there', t => {
    const {dev, assets, run, release, target, kept} = setUp(t);
    const get = () => run(join(dev, 'get.sh'));
    get();
    release('0.2.0');
    const [archive, sum] = ['kelpshell.tar.gz', 'kelpshell.tar.gz.sha256'].map(name => join(assets, name));
    const [bytes, line] = [readFileSync(archive), readFileSync(sum, 'utf8')];

    // An archive that opens, but is another one.
    run('sh', '-c', `cd ${dev} && tar -czf ${archive} --transform 's,^,kelpshell/,' install.sh`);
    assert.throws(get, /does not match its checksum/);
    writeFileSync(archive, bytes);
    writeFileSync(sum, '');
    assert.throws(get, /does not match its checksum/);
    rmSync(sum);
    assert.throws(get, /Could not download kelpshell\.tar\.gz\.sha256/);
    assert.equal(version(target), 'v0.1.0 50');
    assert.ok(!readdirSync(kept).some(name => name.startsWith('.')));

    writeFileSync(sum, line);
    get();
    assert.equal(version(target), 'v0.2.0 50');
});

test('install.sh links its folder, in place of a copy', t => {
    const {dev, run, target} = setUp(t);
    run(join(dev, 'get.sh'));
    run(join(dev, 'install.sh'));
    assert.equal(realpathSync(target), realpathSync(join(dev, UUID)));

    // The link goes, and not what it leads to.
    run(join(dev, 'get.sh'));
    assert.equal(version(target), 'v0.1.0 50');
    assert.ok(existsSync(join(dev, UUID, 'dev/loader.js')));
    run(join(dev, 'install.sh'));
    run(join(dev, 'uninstall.sh'));
    assert.ok(!existsSync(target));
    assert.ok(existsSync(join(dev, UUID, 'dev/loader.js')));
});

test('an extension from another install stays', t => {
    const {dev, run, target} = setUp(t);
    mkdirSync(target, {recursive: true});
    writeFileSync(join(target, 'mine.js'), '');
    for (const script of ['get.sh', 'install.sh'])
        assert.throws(() => run(join(dev, script)), /is from another install/);
    run(join(dev, 'uninstall.sh'));
    assert.ok(existsSync(join(target, 'mine.js')));
});

test('the timer of v0.1.0-beta.2 leaves a copy, and goes', t => {
    // It linked a clone, and ran install.sh --auto-update there.
    for (const args of [[], ['--auto-update']]) {
        const {dev, run, target, kept, timer} = setUp(t);
        const folder = join(kept, 'release');
        for (const path of [folder, target, timer])
            mkdirSync(join(path, '..'), {recursive: true});
        run('git', 'clone', '-q', dev, folder);
        symlinkSync(join(folder, UUID), target);
        writeFileSync(timer, '');
        run(join(folder, 'install.sh'), ...args);
        assert.equal(version(target), 'v0.1.0 50');
        assert.ok(!lstatSync(target).isSymbolicLink());
        assert.ok(!existsSync(folder));
        assert.ok(!existsSync(timer));
    }
});

test('the languages of the session are installed for tesseract', t => {
    const {dev, env, run} = setUp(t);
    const packages = locale => {
        for (const name of ['LANG', 'LANGUAGE', 'LC_ALL', 'LC_MESSAGES'])
            delete env[name];
        Object.assign(env, locale);
        return run(join(dev, 'install.sh')).match(/tesseract-ocr-[\w-]+/g) ?? [];
    };
    assert.deepEqual(packages({LANG: 'en_CA.UTF-8', LANGUAGE: 'en_CA:en'}), []);
    assert.deepEqual(packages({LANG: 'C.UTF-8'}), []);
    assert.deepEqual(packages({}), []);
    assert.deepEqual(packages({LANG: 'fr_CA.UTF-8'}), ['tesseract-ocr-fra']);
    assert.deepEqual(packages({LANG: 'en_CA.UTF-8', LANGUAGE: 'de_AT:fr:en'}), ['tesseract-ocr-deu', 'tesseract-ocr-fra']);
    assert.deepEqual(packages({LANG: 'zh_TW.UTF-8', LANGUAGE: 'zh_TW:zh'}), ['tesseract-ocr-chi-tra']);
    assert.deepEqual(packages({LANG: 'sr_RS.UTF-8@latin'}), ['tesseract-ocr-srp-latn']);
});
