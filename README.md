# Kelpshell

**A scrolling-tiling GNOME desktop with a sidebar where the top bar used to be.**

Windows open as columns on an endless horizontal strip, in the style of [niri](https://github.com/YaLTeR/niri) and [PaperWM](https://github.com/paperwm/PaperWM). A glassy sidebar of cards holds the clock, workspaces, media, notifications and status. A launcher, clipboard history, emoji picker, window switcher and overview round it out, all in one look, light or dark. GNOME's apps, settings and session stay as they are.

![The Kelpshell desktop: a sidebar of cards on the left and three window columns, the middle one in focus](docs/screenshots/desktop.png)

[Watch the one-minute showcase video](docs/showcase.mp4)

## Highlights

- **Scrolling windows**: no more squeezed tiles. Every window gets a real width, and the view glides to whatever has focus.
- **A sidebar that earns its space**: a minimap of every workspace, media controls, notifications, a downloads pile and status, at a glance.
- **One field for everything**: apps, windows, files, settings, maths, units, currencies, time zones, commands and verbs like `wifi off` or `quit firefox`.
- **Touchpad first**: three- and four-finger swipes scroll the strip, switch workspaces and open the launcher, with the windows under your fingers.
- **Comes back as you left it**: after a login every app reopens on its workspace, in its column, at its width.
- **AirPods done properly**: battery, listening modes, case pop-up and automatic switching with your iPhone and Mac, via [EarPort](https://github.com/Anoryth/earport).
- **One coherent look**: every shell surface (cards, popups, menus, prompts, OSDs, the lock screen) shares the same material, with no stray GNOME grey.

Needs GNOME Shell 51 on Wayland.

## Features

### Scrolling windows

- New windows open to the right of the focused one; the view scrolls just enough to show it.
- Columns hold one window or a vertical stack. `Super+R` cycles 1/3, 1/2, 2/3 width; `Super+F` goes full width. Widths are remembered per app.
- Drag a window onto another to stack them, or onto an edge to place it beside. The other windows move to their new places as you drag.
- Dialogs, fixed-size and always-on-top windows float. `Super+T` floats or tiles anything.
- Workspaces stack vertically. A window sent to another workspace glides there while the workspaces slide behind it.
- Each monitor has its own strip; focus and move keys cross between them.

### Sidebar

Cards on the left edge of the primary monitor. `Super+B` collapses it to a strip of icons.

- **Clock**: time, date and week; click for the calendar and notifications.
- **Workspaces**: a live minimap, one row of window icons per workspace. Click to focus, drag to rearrange or move between workspaces, hover for a thumbnail.
- **Media**: cover and controls. Several players stack; scroll or click to flip between them.
- **Notifications**, **downloads** and an optional **system monitor**.
- **Privacy**: shows while the screen is recorded or shared or the mic or camera is in use; one click stops or mutes it.
- **Status**: network, Bluetooth, battery, volume, background apps and drives, with quick settings a click away.

<p>
  <img src="docs/screenshots/collapsed.png" width="49%" alt="The sidebar collapsed to icons, with two windows stacked in the first column">
  <img src="docs/screenshots/calendar.png" width="49%" alt="The calendar popup next to the clock card">
</p>

### Launcher

Tap `Super`, or just start typing on an empty workspace.

<img src="docs/screenshots/launcher.png" width="640" alt="The launcher with results for the query cal">

- Apps, open windows, Firefox history (`x` finds x.com), files, settings panels and GNOME search providers.
- Instant answers: `5 km in mi`, `100 usd to cad`, `3pm est in london`, `days until dec 25`. Enter copies.
- Verbs: `close window`, `move to workspace 2`, `quit firefox`, `dark mode`, `volume 40`, `timer 10m tea`.
- `!gh terms` site searches, `>` runs a command, `v ` searches the clipboard, `:` finds emoji.
- Learns what you pick for what you type.

### Window switcher and overview

`Alt+Tab` fans every window out like a hand of cards, most recent first. `Super+Space` zooms out to every workspace as a row of its columns: click to jump, drag to rearrange.

<img src="docs/screenshots/switcher.png" width="640" alt="The window switcher with four thumbnails">

### Clipboard, emoji and symbols

`Super+V` and `Super+.` open one picker at the text cursor, with pages for clipboard history, emoji, emoticons and symbols. Fuzzy search, Enter pastes, password-manager copies are skipped, and history never leaves memory.

<p>
  <img src="docs/screenshots/clipboard.png" width="49%" alt="The clipboard history at the text cursor">
  <img src="docs/screenshots/emoji.png" width="49%" alt="The emoji page of the picker">
</p>

### Downloads

Your newest downloads sit in a pile that spreads under the pointer. Click to open, drag straight into a window, or click the folder to fan them all out.

<p>
  <img src="docs/screenshots/downloads.png" width="38%" alt="The downloads pile spread out, with the name of the file under the pointer">
  <img src="docs/screenshots/downloads-grid.png" width="60%" alt="The grid of the newest downloads">
</p>

### Screen recording

Record a single window, even while it is covered or scrolled away. Recorded and shared monitors get a red or purple edge glow, and the area outside a recording is shaded, none of which appears in the recording.

### Lock screen, light and dark

The lock screen matches the desktop, and unlocking returns everything exactly where it was. The whole shell follows the style set in Settings > Appearance.

<p>
  <img src="docs/screenshots/lock.png" width="49%" alt="The lock screen with the clock and a media card">
  <img src="docs/screenshots/desktop-light.png" width="49%" alt="The desktop in the light style">
</p>

### Gestures

| Gesture | Action |
| --- | --- |
| Three fingers sideways | Scroll the strip |
| Three fingers up or down | Switch workspace |
| Four fingers up or down | Open or close the launcher |
| Three fingers sideways over a fullscreen window | Peek at the next window or the sidebar |

Two-finger scrolling is evened out, so GTK, Firefox, Chromium and VS Code all scroll the same distance.

## Keybindings

All configurable. `Super+/` shows the live sheet.

| Key | Action |
| --- | --- |
| `Super+A` / `D` or `Left` / `Right` | Focus column left or right |
| `Super+W` / `S` or `Up` / `Down` | Focus window above or below, then workspace |
| `Super+Ctrl+` direction | Move the column or window |
| `Super+[` / `]` | Stack into the neighbouring column, or unstack |
| `Super+R` | Cycle column width |
| `Super+-` / `=` | Narrow or widen the column |
| `Super+F` / `Super+Shift+F` | Full width / fullscreen |
| `Super+C` | Centre the column |
| `Super+T` | Float or tile |
| `Super+Q` | Close the window |
| `Super+Shift+T` | Reopen the last closed app |
| `Super+1`–`9` / `Super+Ctrl+1`–`9` | Go to / move to workspace |
| `Super+Space`, `Super+O` | Workspace overview |
| `Super` | Launcher |
| `Super+V` / `Super+.` | Clipboard / emoji |
| `Super+Return` / `Super+E` | Terminal / Files |
| `Super+B` | Collapse the sidebar |
| `Alt+Tab` | Window switcher |

Conflicting GNOME shortcuts are taken over while Kelpshell is enabled and restored when it is disabled.

## Installation

Requires GNOME Shell 51 on Wayland and Python 3. Optional: `gcc` and `glib2-devel` for the native modules, and GStreamer with the PipeWire source for window recording.

```bash
git clone https://github.com/aicheye/kelpshell.git
cd kelpshell
./install.sh
```

Log out and back in, disable any other tiling extension, then:

```bash
gnome-extensions enable kelpshell@aicheye
```

The extension is linked, so `git pull` updates it at the next login. Run `./install.sh` again after a GNOME upgrade to rebuild the native modules, which add Chromium-app title bars, drag-out from downloads, even scrolling, X11 rescaling and the recording glow. Everything else works without them.

To uninstall, run `./install.sh --uninstall`. GNOME's top bar, overview and settings come back; your config is kept.

## Configuration

Edit `~/.config/kelpshell/config.jsonc`; changes apply on save. A file that fails to parse is reported and the previous settings stay. [config.example.jsonc](config.example.jsonc) lists every option.

```jsonc
{
  "sidebar": { "width": 164, "collapsed": false, "downloads": true },
  "layout": {
    "gap": 8,
    "presetWidths": [0.33333, 0.5, 0.66667],
    "defaultWidth": 0.5,
    "float": ["pavucontrol"]
  },
  "keybindings": { "terminal": ["<Super>Return"] }
}
```

[extras/](extras/) has a matching Firefox theme and Ghostty stylesheet.

## Development

`dev/reload.sh` reloads `lib/` and the stylesheets in the running session. `dev/headless.sh` runs the extension in a separate headless GNOME Shell:

```bash
dev/headless.sh start
dev/headless.sh run gnome-text-editor
dev/headless.sh shot /tmp/kelpshell.png
dev/headless.sh stop
```

`npm run lint` checks the code and `npm run css` builds the stylesheets from `style/`. CI runs the linter, shellcheck and a native build on every push.

## Limitations

- GNOME Shell 51 on Wayland only; X11 and fractional scaling are untested.
- Not on extensions.gnome.org, because the native modules and lock-screen changes fall outside its rules.
- Top-bar-only items, such as other extensions' app indicators and the keyboard layout indicator, are hidden.
- No GIFs or skin tones in the emoji picker.
- Files dragged from downloads drop on Wayland windows only, not Xwayland ones.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
