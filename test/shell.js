// SPDX-License-Identifier: GPL-3.0-or-later

// Lets Node load the modules of the extension, for npm test: an import of
// gi:// or resource:// gives a stand-in. The tests are for the code that
// works without the shell; dev/smoke.sh runs the rest in one.

import {readFileSync, readdirSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {URL} from 'node:url';

/** An object that has every property, and can be called, made and extended. */
globalThis.__anything = () => new Proxy(class {}, {
    get: (target, key) => key in target || typeof key === 'symbol' ? target[key] : globalThis.__anything(),
    apply: () => globalThis.__anything(),
});

const LIB = new URL('../kelpshell@aicheye/lib/', import.meta.url);

/** The names any file of lib/ imports from a module of the shell. */
function namesOf(specifier) {
    const names = new Set();
    for (const file of readdirSync(LIB)) {
        const text = readFileSync(new URL(file, LIB), 'utf8');
        for (const [, list, from] of text.matchAll(/import \{([^}]*)\} from '([^']*)'/g)) {
            if (from === specifier)
                list.split(',').map(n => n.trim().split(' as ')[0]).filter(Boolean).forEach(n => names.add(n));
        }
    }
    return [...names];
}

registerHooks({
    resolve(specifier, context, next) {
        return /^(gi|resource):/.test(specifier)
            ? {url: specifier, shortCircuit: true} : next(specifier, context);
    },
    load(url, context, next) {
        if (!/^(gi|resource):/.test(url))
            return next(url, context);
        const source = ['export default globalThis.__anything();',
            ...namesOf(url).map(name => `export const ${name} = globalThis.__anything();`)].join('\n');
        return {format: 'module', source, shortCircuit: true};
    },
});
