# Kelpshell

Sidebar and scrolling WM for GNOME Shell

<a href="docs/showcase.avif?raw=true">
  <picture>
    <source type="image/avif" srcset="docs/showcase.avif">
    <img src="docs/showcase.webp" width="100%" alt="Windows snap into a strip that scrolls through the monitor, then the overview, Alt+Tab, the launcher and the sidebar">
  </picture>
</a>

## Install

Kelpshell runs on GNOME Shell 46 to 51 with Wayland.

| Distribution | GNOME | Extra packages | Checked for each change |
|---|---|---|---|
| Ubuntu 24.04 to 26.10 | 46 to 51 | installed with `apt` | every version, and the install on 26.10 |
| Debian 13 | 48 | installed with `apt` | the install |
| Fedora 44 and 45 | 50 and 51 | installed with `dnf` | the install on 44 |
| Arch | 51 | installed with `pacman` | the install |
| others with GNOME 46 to 51 | | [by hand](docs/guide.md#other-programs) | no |

1. Check your version of GNOME:

   ```sh
   gnome-shell --version
   ```

2. Install the latest release:

   ```sh
   curl -fsSL https://github.com/aicheye/kelpshell/releases/latest/download/get.sh | bash
   ```

   It checks the download against its SHA-256 checksum. It asks before it installs
   the [programs](docs/guide.md#other-programs) that some features need.

3. Log out and back in, then turn it on:

   ```sh
   gnome-extensions enable kelpshell@aicheye
   ```

Press `Super+/` for every key.

A notification tells you when a new release is out. Its button runs the same command
again, which also asks for the packages that the new release needs. Then log out and back in.

To uninstall:

```sh
~/.local/share/kelpshell/uninstall.sh
```

This puts GNOME's settings back too. Your Kelpshell settings and the packages stay.

## Tile windows

Windows open as columns on a strip that scrolls sideways, so none of them is
squeezed to make room. `Super+A` and `Super+D` move between columns, and `Super+R`
changes the width of one.

`Super+Space` zooms out to every workspace.

![The overview, with each workspace as a row of its windows](docs/screenshots/overview.png)

## Glance at the sidebar

The sidebar shows the time, your workspaces, media, notifications, downloads and
status. `Super+N` opens your day, and `Super+I` opens the system controls.

![The calendar, the events of the day and the notifications beside the sidebar](docs/screenshots/today.png)

## Launch anything

Tap `Super` to find apps, windows, files and settings. The launcher also answers
`5 km in miles` and does what you type, such as `quit firefox` or `dark mode`.

![The launcher with results for "cal"](docs/screenshots/launcher.png)

## Paste from your history

`Super+V` opens what you copied lately, and `Super+.` opens the emoji.

![The clipboard history over a text editor](docs/screenshots/clipboard.png)

## Drop down a terminal

<kbd>Super</kbd>+<kbd>`</kbd> brings a terminal down over any workspace, and sends it
up again.

![A terminal over the windows](docs/screenshots/dropdown.png)

## Use it light or dark

The whole shell follows the style you choose in GNOME's settings.

![The same desktop in the light style](docs/screenshots/desktop-light.png)

## Contributing

Report a bug or ask for a feature in an
[issue](https://github.com/aicheye/kelpshell/issues/new/choose). To change the code, see
[CONTRIBUTING.md](CONTRIBUTING.md).

## More

- [Guide](docs/guide.md): all features, keys and settings
- [Extras](extras/README.md): a matching Firefox theme and a Ghostty fix

## License

[GPL-3.0-or-later](LICENSE)
