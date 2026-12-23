# Kelpshell

Kelpshell turns GNOME into a scrolling, tiling desktop with a sidebar in place of the top bar. Windows open as columns on a strip that scrolls sideways, so none of them is ever squeezed to make room.

![The Kelpshell desktop: a sidebar of cards on the left and three window columns, the middle one in focus](docs/screenshots/desktop.png)

[Watch the one-minute showcase video](docs/showcase.mp4)

## Features

### Sidebar

The sidebar holds the clock, a live map of your workspaces, media, notifications, downloads and status. `Super+B` collapses it to a strip of icons.

<p>
  <img src="docs/screenshots/collapsed.png" width="49%" alt="The sidebar collapsed to a strip of icons">
  <img src="docs/screenshots/calendar.png" width="49%" alt="The calendar with the day's events and notifications next to the clock card">
</p>

### Launcher

Tap `Super` to search apps, windows, files and settings. The launcher also converts units, does arithmetic and runs commands such as `quit firefox` or `dark mode`.

<img src="docs/screenshots/launcher.png" width="640" alt="The launcher with results for the query cal">

### Window switcher and overview

`Alt+Tab` fans out every window like a hand of cards, and `Super+Space` zooms out to every workspace at once.

<p>
  <img src="docs/screenshots/switcher.png" width="49%" alt="The window switcher fanning out four windows like a hand of cards">
  <img src="docs/screenshots/overview.png" width="49%" alt="The workspace overview with each workspace as a row of its columns">
</p>

### Drop-down terminal

<kbd>Super</kbd>+<kbd>`</kbd> brings a terminal down over any workspace and sends it up again.

### Text and colours from the screen

`Super+Shift+X` copies the text in an area you select. `Super+Shift+C` opens a magnifier that copies the colour of a pixel: the arrow keys move it by one pixel, and the scroll wheel zooms. Reading text needs the `tesseract` package.

### Clipboard and emoji

`Super+V` and `Super+.` open the clipboard history and the emoji picker at the text cursor.

<p>
  <img src="docs/screenshots/clipboard.png" width="49%" alt="The clipboard history at the text cursor">
  <img src="docs/screenshots/emoji.png" width="49%" alt="The emoji page of the picker">
</p>

### Downloads

Your newest downloads sit in a pile at the bottom of the sidebar, ready to open or drag into a window.

<p>
  <img src="docs/screenshots/downloads.png" width="38%" alt="The downloads pile spread out, with the name of the file under the pointer">
  <img src="docs/screenshots/downloads-grid.png" width="60%" alt="The newest downloads fanned out of the folder">
</p>

### Lock screen, light and dark

The lock screen matches the desktop, and the whole shell follows your light or dark style.

<p>
  <img src="docs/screenshots/lock.png" width="49%" alt="The lock screen with the clock and a media card">
  <img src="docs/screenshots/desktop-light.png" width="49%" alt="The desktop in the light style">
</p>

## Keybindings

Every key can be changed in the config file, and `Super+/` shows them all.

| Key | Action |
| --- | --- |
| `Super+A` / `D` | Focus the column to the left or right |
| `Super+W` / `S` | Focus the window above or below |
| `Super+Ctrl` with a direction | Move the column or window |
| `Super+R` | Cycle the column width |
| `Super+F` | Toggle full width |
| `Super+T` | Float or tile the window |
| `Super+Q` | Close the window |
| `Super+1`–`9` | Go to a workspace |
| `Super+Space` | Workspace overview |
| `Super` | Launcher |
| `Alt+Tab` | Window switcher |

Three-finger swipes scroll the strip and switch workspaces.

## Installation

Kelpshell needs GNOME Shell 51 on Wayland.

```bash
git clone https://github.com/aicheye/kelpshell.git
cd kelpshell
./install.sh
gnome-extensions enable kelpshell@aicheye
```

Log out and back in after the install. `./install.sh --uninstall` removes it and restores GNOME's own settings.

## Configuration

Every option is in the settings window: open it from GNOME's Extensions app, or with `gnome-extensions prefs kelpshell@aicheye`. It writes to `~/.config/kelpshell/config.jsonc` and keeps your comments. You can also edit that file yourself, and it applies when you save it. [config.example.jsonc](config.example.jsonc) lists every option. `windows.rules` sets the workspace, the width or the floating state an app opens with.

## Development

`dev/reload.sh` reloads the code in the running session, and `dev/headless.sh` runs it in a separate headless shell. `npm run lint` checks the code and `npm run css` builds the stylesheets.

## License

Kelpshell is licensed under GPL-3.0-or-later.
