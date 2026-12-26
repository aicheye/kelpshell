# Contributing to Kelpshell

Bug reports, ideas and pull requests are all welcome.

- **Bugs and features:** open an [issue](https://github.com/aicheye/kelpshell/issues/new/choose).
- **Security problems:** report them [in private](https://github.com/aicheye/kelpshell/security/advisories/new).
- **Big changes:** ask in an issue first, so that your work is not for nothing.

## Development setup

You need GNOME 46 to 51, Node.js and npm.

```sh
git clone https://github.com/aicheye/kelpshell.git
cd kelpshell
./install.sh                        # run Kelpshell from this folder
npm ci
dev/headless.sh start               # run your version in a separate, hidden shell
dev/headless.sh shot /tmp/kelp.png  # take a picture of it
dev/headless.sh stop
dev/reload.sh                       # or load your version in this session
```

`install.sh` links GNOME to this folder, so `git pull` updates it. The hidden shell has its
own settings, and does not touch your session.

## Code layout

| To change | Look in |
|---|---|
| windows and columns | `lib/tiling.js` |
| the sidebar | `lib/sidebar.js`, `lib/control.js`, `lib/today.js` |
| the launcher | `lib/launcher.js`, `lib/verbs.js`, `lib/answers.js` |
| the lock screen | `lib/lockscreen.js` |
| options | `lib/defaults.js`, `config.example.jsonc`, `prefs/options.js` |
| colours and sizes | `style/`, then `npm run css` |
| native modules | `native/`, then `dev/build-native.sh` |
| one version of GNOME | `lib/gnome46.js` to `lib/gnome50.js`, see `lib/compat.js` |
| reload and debug tools, which releases leave out | `kelpshell@aicheye/dev/` |
| tests | `test/` for functions, `dev/smoke*.sh` for the shell |

`lib/` and `prefs/` are in `kelpshell@aicheye/`.

Write the code for the newest GNOME. What an older version does not have goes in
the small file for that version, so that nothing else has to ask which one is running.

## Pull requests

1. Make a branch, with one change in it.
2. Add a test when you fix a bug or add a feature.
3. Run what CI runs:

   ```sh
   npm run lint
   npm test
   dev/smoke.sh
   dev/smoke-motion.sh
   dev/smoke-kept.sh
   dev/smoke-parity.sh
   dev/smoke-install.sh ubuntu:26.10 fedora:44   # in Docker
   shellcheck get.sh install.sh uninstall.sh dev/*.sh dev/fakes/ddcutil
   ```

   The smoke tests need Docker only for `dev/smoke-install.sh`. If you cannot run some of
   them, open the pull request anyway: CI runs them all.
4. Give it a title as in [Conventional Commits](https://www.conventionalcommits.org), such as
   `fix(launcher): keep the chosen row in view`. It becomes a line of the release notes.

Your code is then under the license of Kelpshell, [GPL-3.0-or-later](LICENSE).

## Releases

For maintainers: set the same version in `package.json`, `package-lock.json` and
`metadata.json` (`version-name`), then push a tag that matches it, such as `v0.1.0`.
GitHub runs every check, then publishes `get.sh`, what it installs, and a checksum.
A tag such as `v0.2.0-beta.1` makes a pre-release.
