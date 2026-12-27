# Privacy policy

Last changed: 26 December 2026

Kelpshell collects nothing about you. It has no telemetry, no ads, no accounts and no
server of its own. What it knows stays on your computer.

## What goes online

Kelpshell goes online by itself in three cases:

| When | To | Why |
|---|---|---|
| you type a conversion between currencies; the rates are then kept for a day | open.er-api.com | to get the exchange rates |
| a media player gives its cover as a web address | that address, such as Spotify's | to show the cover |
| once a day, unless you installed from a clone | github.com | to see whether there is a new release |

These requests give `kelpshell` as the name of the program, and never contain what you typed.
The address of a cover comes from the player, so its site can tell what you play. As with any
request, the site sees your IP address, and its own privacy policy applies.

Installing and updating download Kelpshell from GitHub, and packages from your distribution.
GitHub shows the developer totals, such as the number of downloads, and not who made them.

A web search or a `!bang` opens in your browser when you press Enter, and that site then gets
your search. `launcher.webSearch` changes the search engine or turns it off.

The launcher also passes what you type to the search providers that are on in GNOME's
settings, as GNOME does. These belong to other apps. `launcher.searchProviders` turns them off.

## What stays on your computer

| What | Where it is kept |
|---|---|
| clipboard history, without what a password manager marks as secret | in memory, until you log out or turn Kelpshell off |
| the pages Firefox ranks highest, for the launcher | in memory; `launcher.browserHistory` turns this off |
| the sound of your microphone, for its level while its slider is shown | nowhere |
| text you copy from the screen | read on this computer, then on your clipboard |
| what you choose in the launcher and what you typed for it, including names of sites | `~/.local/state/kelpshell` |
| your open apps and their places, for the next login | `~/.local/state/kelpshell` |
| recent emoji, window widths, and keys that recognise your AirPods | `~/.local/state/kelpshell` |
| exchange rates, covers and the blurred wallpaper | `~/.cache/kelpshell` |
| your settings | `~/.config/kelpshell` |

Other users of the computer cannot open the state and cache folders. The files in them are not
encrypted, so use full-disk encryption to protect them if the computer is stolen.

`clipboard.forgetAfter` forgets each clipboard entry after a number of minutes.

If GNOME Shell crashes, your system may save a copy of its memory, which can include the
clipboard history. `coredumpctl` lists these copies.

## Delete your data

`~/.local/share/kelpshell/uninstall.sh` deletes the state and cache folders. Your settings
stay, and you can delete `~/.config/kelpshell` yourself.

## Changes and questions

Changes to this policy are in the
[history of this file](https://github.com/aicheye/kelpshell/commits/main/PRIVACY.md).
Ask questions in an [issue](https://github.com/aicheye/kelpshell/issues), which is public.
