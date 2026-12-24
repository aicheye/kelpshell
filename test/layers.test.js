// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {setLayer} from '../kelpshell@aicheye/lib/layers.js';

/** Actors in a group, as Clutter has them: the last child is on top. */
class Group {
    children = [];

    add(name) {
        const actor = {
            name, get_parent: () => this,
            connect: (_signal, fn) => (actor.destroy = () => {
                this.children.splice(this.children.indexOf(actor), 1);
                fn();
            }),
        };
        this.children.push(actor);
        return actor;
    }

    get_children() {
        return [...this.children];
    }

    _move(actor, sibling, above) {
        this.children.splice(this.children.indexOf(actor), 1);
        const end = above ? this.children.length : 0;
        const at = sibling ? this.children.indexOf(sibling) + above : end;
        this.children.splice(at, 0, actor);
    }

    set_child_above_sibling(actor, sibling) {
        this._move(actor, sibling, 1);
    }

    set_child_below_sibling(actor, sibling) {
        this._move(actor, sibling, 0);
    }

    get names() {
        return this.children.map(actor => actor.name).join(' ');
    }
}

test('actors go next to the layer they belong to, and leave the rest alone', () => {
    const ui = new Group();
    const shell = ui.add('banner');
    const sidebar = ui.add('sidebar');
    ui.add('panel');
    setLayer(sidebar, 'sidebar');
    setLayer(ui.add('overview'), 'overview');
    setLayer(ui.add('card'), 'beside-sidebar');
    setLayer(ui.add('wallpaper'), 'overview-wallpaper');
    assert.equal(ui.names, 'banner wallpaper overview card sidebar panel');
    setLayer(shell, 'lock-screen');
    assert.equal(ui.names, 'wallpaper overview card sidebar banner panel');
});

test('a sidebar made again after a lock is over what stayed', () => {
    const ui = new Group();
    const old = ui.add('sidebar');
    setLayer(old, 'sidebar');
    setLayer(ui.add('overview'), 'overview');
    old.destroy();
    ui.add('launcher');
    setLayer(ui.children[0], 'overview');
    ui.children.reverse();         // the overview is on top now
    const sidebar = ui.add('sidebar');
    ui.set_child_below_sibling(sidebar, null);
    setLayer(sidebar, 'sidebar');
    assert.equal(ui.names, 'overview sidebar launcher');
});

test('an actor changes its layer', () => {
    const ui = new Group();
    setLayer(ui.add('sidebar'), 'sidebar');
    setLayer(ui.add('overview'), 'overview');
    const blur = ui.add('blur');
    setLayer(blur, 'overview-blur');
    assert.equal(ui.names, 'blur overview sidebar');
    setLayer(blur, 'overview-closing-blur');
    assert.equal(ui.names, 'overview blur sidebar');
});

test('the top stays the top', () => {
    const ui = new Group();
    setLayer(ui.add('blank'), 'blank-screen');
    setLayer(ui.add('mark'), 'drop-mark');
    setLayer(ui.add('icon'), 'dragged');
    assert.equal(ui.names, 'icon mark blank');
});

test('whatever the order they come in, the list is kept', () => {
    const names = ['blur', 'darkening', 'overview-wallpaper', 'overview', 'overview-closing-blur',
        'beside-sidebar', 'sidebar', 'lock-screen', 'dragged', 'drop-mark', 'blank-screen'];
    let seed = 7;
    const random = n => (seed = seed * 48271 % 2147483647) % n;
    for (let round = 0; round < 300; round++) {
        const ui = new Group();
        const left = [...names];
        while (left.length > 0) {
            ui.add('other');
            const [name] = left.splice(random(left.length), 1);
            const actor = ui.add(name);
            ui.set_child_below_sibling(actor, ui.children[random(ui.children.length - 1)]);
            setLayer(actor, name);
        }
        assert.equal(ui.children.filter(a => a.name !== 'other').map(a => a.name).join(), names.join());
        ui.children.slice().forEach(actor => actor.destroy?.());
    }
});
